import "server-only";
import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { calendarOccupancy, getActiveBookingsForDateRange } from "./bookings";
import { addDays, formatTimeRange, isValidDateString, isValidTimeString, todayInJapan } from "./date";
import { getDb } from "./firebase-admin";
import type { Booking } from "./types";

type Range = { date: string; startTime: string; endTime: string };
type Snapshot = { from: string; through: string; shifts: Range[]; conflicts: Range[] };
type Status = "initialized" | "unchanged" | "busy" | "sent" | "failed";
export type ScheduleAlertResult = { ok: boolean; status: Status; changes: number; conflicts: number };

function onDay(booking: Booking, date: string) {
  const { startTime, endTime } = booking;
  if (booking.date < date) return { start: "00:00", end: endTime };
  return { start: startTime, end: endTime <= startTime ? "24:00" : endTime };
}

function validRange(range: Range) {
  return isValidDateString(range.date) && isValidTimeString(range.startTime) && isValidTimeString(range.endTime);
}

async function readSchedule(): Promise<Snapshot> {
  const from = todayInJapan();
  const through = addDays(from, 59);
  const active = await getActiveBookingsForDateRange(addDays(from, -1), through);
  if (active.some(b => !b.timeUnspecified && !validRange(b))) throw new Error("INVALID_SCHEDULE_TIME");

  const shifts = active.filter(b => b.date >= from && b.source === "owner" &&
    b.syncProvider === "jobcan" && b.status === "approved" && !b.timeUnspecified)
    .map(({ date, startTime, endTime }) => ({ date, startTime, endTime }));

  // Store only the actual overlap on each day. Multiple bookings can
  // describe the same collision, particularly across midnight.
  const conflicts: Range[] = [];
  for (const { date, first, second } of calendarOccupancy(active).conflicts) {
    if (date < from || date > through) continue;
    const a = onDay(first, date);
    const b = onDay(second, date);
    const startTime = a.start > b.start ? a.start : b.start;
    const endTime = a.end < b.end ? a.end : b.end;
    const last = conflicts.at(-1);
    if (last && last.date === date && last.endTime >= startTime) {
      if (endTime > last.endTime) last.endTime = endTime;
    } else {
      conflicts.push({ date, startTime, endTime });
    }
  }
  return { from, through, shifts, conflicts };
}

function compare(previous: Snapshot, current: Snapshot) {
  const changes: string[] = [];
  const times = (snapshot: Snapshot, day: string) => snapshot.shifts
    .filter(s => s.date === day && validRange(s))
    .map(s => formatTimeRange(s.startTime, s.endTime)).sort().join("、");
  // Ignore dates leaving or newly entering the rolling comparison window.
  const comparable = (date: string) => date >= previous.from && date <= previous.through;
  for (let date = current.from; date <= current.through; date = addDays(date, 1)) {
    if (!comparable(date)) continue;
    const before = times(previous, date);
    const after = times(current, date);
    if (before === after) continue;
    const change = !before ? `追加　${after}` : !after ? `取消　${before}` : `変更　${before} → ${after}`;
    changes.push(`${date}　${change}`);
  }
  // If a collision extends or joins two existing ones, report only the
  // portions the owner has not already been told about.
  const conflicts: string[] = [];
  for (const { date, startTime, endTime } of current.conflicts) {
    if (!comparable(date)) continue;
    let cursor = startTime;
    for (const old of previous.conflicts) {
      if (old.date !== date || old.endTime <= cursor || old.startTime >= endTime) continue;
      if (!isValidTimeString(old.startTime) || !(isValidTimeString(old.endTime) || old.endTime === "24:00")) continue;
      if (cursor < old.startTime) conflicts.push(`${date}　${cursor}〜${old.startTime}`);
      cursor = old.endTime;
      if (cursor >= endTime) break;
    }
    if (cursor < endTime) conflicts.push(`${date}　${cursor}〜${endTime}`);
  }
  return { changes, conflicts };
}

async function sendAlert(changes: string[], conflicts: string[]) {
  const { ADMIN_EMAIL: to, GMAIL_USER: user, GMAIL_APP_PASSWORD: pass, APP_URL } = process.env;
  if (!to || !/^[^\s@,;<>]+@[^\s@,;<>]+$/.test(to) || !user || !pass) throw new Error("ALERT_CONFIG");
  const base = new URL(APP_URL ?? "http://localhost:3000");
  if (!["https:", "http:"].includes(base.protocol)) throw new Error("ALERT_URL");
  const mail = nodemailer.createTransport({
    service: "gmail", auth: { user, pass }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000,
  });
  const result = await mail.sendMail({
    from: { name: "Share Time", address: user },
    to,
    subject: `【Share Time】${[changes.length && "確定シフトの変更", conflicts.length && "予定の重複"].filter(Boolean).join("・")}`,
    text: [
      ...(changes.length ? ["確定シフトの変更", ...changes, ""] : []),
      ...(conflicts.length ? ["新しく重なった時間帯", ...conflicts, ""] : []),
      "管理画面で予定をご確認ください。", `${base.origin}/admin`,
    ].join("\n"),
  });
  if (!result.accepted.length) throw new Error("ALERT_NOT_ACCEPTED");
}

/** A per-owner lease serializes readers and senders without sending from a
 * transaction callback, which Firestore can run more than once. */
export async function checkScheduleAlerts(options: { baseline?: boolean } = {}): Promise<ScheduleAlertResult> {
  let changes = 0;
  let conflicts = 0;
  const result = (status: Status) => ({ ok: status !== "failed", status, changes, conflicts });
  try {
    const db = getDb();
    const ref = db.collection("scheduleAlerts").doc("owner");
    const id = randomUUID();
    const lease = await db.runTransaction(async tx => {
      const data = (await tx.get(ref)).data();
      if (data?.lease?.expiresAt > Date.now()) return null;
      const expiresAt = Date.now() + 5 * 60_000;
      tx.set(ref, { lease: { id, expiresAt } }, { merge: true });
      return { expiresAt, previous: data?.snapshot as Snapshot | undefined };
    });
    if (!lease) return result("busy");

    let checkpoint: Snapshot | undefined;
    try {
      const current = await readSchedule();
      if (options.baseline || !lease.previous) {
        checkpoint = current;
        return result("initialized");
      }
      const diff = compare(lease.previous, current);
      changes = diff.changes.length;
      conflicts = diff.conflicts.length;
      if (changes || conflicts) {
        if (Date.now() + 60_000 >= lease.expiresAt) throw new Error("ALERT_LEASE_TOO_SHORT");
        await sendAlert(diff.changes, diff.conflicts);
      }
      checkpoint = current;
      return result(changes || conflicts ? "sent" : "unchanged");
    } finally {
      await db.runTransaction(async tx => {
        if ((await tx.get(ref)).data()?.lease?.id !== id) throw new Error("ALERT_LEASE_LOST");
        // A failed read or delivery leaves the last successful snapshot intact.
        if (checkpoint) tx.set(ref, { snapshot: checkpoint });
        else tx.set(ref, { lease: null }, { merge: true });
      });
    }
  } catch {
    // Never return provider errors, addresses, booking content or tokens.
    return result("failed");
  }
}
