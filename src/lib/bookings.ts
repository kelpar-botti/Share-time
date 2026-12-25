import "server-only";
import { randomBytes } from "crypto";
import type { DocumentSnapshot, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { getDb } from "./firebase-admin";
import { addDays, crossesMidnight, durationMinutes, TIME_STEP_MINUTES, timeToMinutes, visitorChangeOptions, visitorStartTimes } from "./date";
import type { Booking, BookingSource, BookingStatus } from "./types";
import {
  getManualClosedDates,
  getTravelBufferMinutes,
  reservationCalendar,
  isUntimedOwnerEvent,
  isWholeDayOwnerEvent,
  occupiedDates,
  RangeUnavailableError,
  readDayGuards,
  readVisitorRangeGuard,
  touchVisitorRangeGuard,
} from "./day-availability/closure.mjs";

const COLLECTION = "bookings";

// Statuses that hold a range as unavailable to other visitors.
const BLOCKING_STATUSES: BookingStatus[] = ["pending", "approved"];

function generateToken(): string {
  return randomBytes(24).toString("hex");
}

function docToBooking(
  doc: QueryDocumentSnapshot | DocumentSnapshot
): Booking {
  const data = doc.data()!;
  return {
    id: doc.id,
    date: data.date,
    startTime: data.startTime,
    endTime: data.endTime,
    name: data.name,
    email: data.email,
    message: data.message ?? "",
    title: data.title ?? "",
    titlePublicAllowed: data.titlePublicAllowed ?? false,
    titlePublic: data.titlePublicAllowed ? (data.titlePublic ?? false) : false,
    status: data.status,
    source: data.source ?? "visitor",
    syncProvider: data.syncProvider,
    blocksWholeDay: isWholeDayOwnerEvent(data),
    timeUnspecified: isUntimedOwnerEvent(data),
    approveToken: data.approveToken,
    rejectToken: data.rejectToken,
    titleToken: data.titleToken ?? "",
    createdAt: data.createdAt,
    updatedAt: data.updatedAt,
  };
}

type TimeRangeLike = { date: string; startTime: string; endTime: string };

/** Splits a booking's duration across the calendar date(s) it actually occupies (two if it crosses midnight). */
export function splitBookingMinutesByDate(b: TimeRangeLike & { timeUnspecified?: boolean }): { date: string; minutes: number }[] {
  if (b.timeUnspecified) return [];
  if (!crossesMidnight(b.startTime, b.endTime)) {
    return [{ date: b.date, minutes: timeToMinutes(b.endTime) - timeToMinutes(b.startTime) }];
  }
  return [
    { date: b.date, minutes: 24 * 60 - timeToMinutes(b.startTime) },
    { date: addDays(b.date, 1), minutes: timeToMinutes(b.endTime) },
  ];
}

/** A commitment imported from another calendar can overlap existing plans.
 * Measure the union per day and flag the actual collisions for the owner. */
export function calendarOccupancy(active: Booking[]) {
  const minutesByDate = new Map<string, number>();
  const conflicts: { date: string; first: Booking; second: Booking }[] = [];
  const segments = active.flatMap(booking => splitBookingMinutesByDate(booking)
    .filter(part => part.minutes > 0)
    .map(({ date, minutes }) => {
      const start = date === booking.date ? timeToMinutes(booking.startTime) : 0;
      return { date, start, end: start + minutes, booking };
    })).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  let last: typeof segments[number] | undefined;
  for (const segment of segments) {
    const { date, start, end } = segment;
    if (last && last.date !== date) last = undefined;
    if (last && last.end > start) conflicts.push({ date, first: last.booking, second: segment.booking });
    const extra = Math.max(0, end - Math.max(start, last?.end ?? 0));
    minutesByDate.set(date, (minutesByDate.get(date) ?? 0) + extra);
    if (!last || end > last.end) last = segment;
  }
  return { minutesByDate, conflicts };
}

/**
 * Bookings for one date, filtered client-side (in this process, not Firestore)
 * rather than with a compound Firestore query, so no composite index needs to
 * be created in the Firebase console for this app to work.
 */
export async function getActiveBookingsForDate(date: string): Promise<Booking[]> {
  const snap = await getDb().collection(COLLECTION).where("date", "==", date).get();
  return snap.docs.map(docToBooking).filter((b) => BLOCKING_STATUSES.includes(b.status));
}

/**
 * Bookings across a date range (inclusive), for the month-overview heatmap.
 * Both filters are on the same field ("date"), which Firestore covers with
 * its automatic single-field index — no composite index to set up.
 */
export async function getActiveBookingsForDateRange(
  startDate: string,
  endDate: string
): Promise<Booking[]> {
  const snap = await getDb()
    .collection(COLLECTION)
    .where("date", ">=", startDate)
    .where("date", "<=", endDate)
    .get();
  return snap.docs.map(docToBooking).filter((b) => BLOCKING_STATUSES.includes(b.status));
}

/** One date-range read covers the picker, visible entries and date-only blocks.
 * A shift starting two days earlier can end late yesterday; a new overnight
 * visit may end just before an early shift starting two days from now. */
async function loadVisitorCalendar(date: string, excludeId?: string, respectDayClosure = true) {
  const db = getDb();
  const [nearby, manual, bufferMinutes] = await Promise.all([
    getActiveBookingsForDateRange(addDays(date, -2), addDays(date, 2)),
    respectDayClosure ? getManualClosedDates(db, [date, addDays(date, 1)]) : [],
    respectDayClosure ? getTravelBufferMinutes(db) : 0,
  ]);
  const active = nearby.filter(booking => booking.id !== excludeId);
  return { calendar: reservationCalendar(active, manual, bufferMinutes, respectDayClosure), active, bufferMinutes };
}

export async function isRangeAvailable(
  date: string,
  startTime: string,
  endTime: string,
  excludeId?: string,
  respectDayClosure = true
): Promise<boolean> {
  const { calendar } = await loadVisitorCalendar(date, excludeId, respectDayClosure);
  return calendar.conflict({ date, startTime, endTime }) === null;
}

/** Send only start choices and free durations to the client, never private bookings. */
export async function getVisitorDayPlan(date: string, editing?: Booking) {
  const { calendar, active, bufferMinutes } = await loadVisitorCalendar(date, editing?.id);
  const choices = editing ? visitorChangeOptions(editing) : { starts: visitorStartTimes(date), ongoingEnds: [] };
  const maxMinutes: Record<string, number> = {};
  const starts = choices.starts.filter(start => {
    const free = calendar.freeMinutes(date, start);
    if (free < TIME_STEP_MINUTES) return false;
    if (start === editing?.startTime && choices.ongoingEnds.length &&
        !choices.ongoingEnds.some(end => durationMinutes(start, end) <= free)) return false;
    maxMinutes[start] = Math.floor(free / TIME_STEP_MINUTES) * TIME_STEP_MINUTES;
    return true;
  });
  return {
    visible: visibleOnDate(date, active),
    closed: calendar.closedDates.has(date),
    inWindow: choices.starts.length > 0,
    starts, maxMinutes, bufferMinutes, ongoingEnds: choices.ongoingEnds,
  };
}

export interface VisibleBooking extends Booking {
  /** Started the previous day and spills into this date's early hours. */
  carriesFromPreviousDay: boolean;
  /** Starts this date but doesn't end until after midnight. */
  spillsIntoNextDay: boolean;
}

/** Bookings a visitor viewing `date` needs to see, including overnight carryover from the day before. */
export async function getBookingsVisibleOnDate(date: string): Promise<VisibleBooking[]> {
  const bookings = await getActiveBookingsForDateRange(addDays(date, -1), date);
  return visibleOnDate(date, bookings);
}

function visibleOnDate(date: string, bookings: Booking[]): VisibleBooking[] {
  const yesterday = addDays(date, -1);
  const todays = bookings.filter(booking => booking.date === date);
  const prevs = bookings.filter(booking => booking.date === yesterday);

  const carryovers: VisibleBooking[] = prevs
    .filter((b) => occupiedDates(b).includes(date))
    .map((b) => ({ ...b, carriesFromPreviousDay: true, spillsIntoNextDay: false }));

  const current: VisibleBooking[] = todays.filter(b => !b.timeUnspecified || b.blocksWholeDay).map((b) => ({
    ...b,
    carriesFromPreviousDay: false,
    spillsIntoNextDay: !b.timeUnspecified && crossesMidnight(b.startTime, b.endTime),
  }));

  const displayStart = (b: VisibleBooking) => (b.carriesFromPreviousDay ? 0 : timeToMinutes(b.startTime));
  return [...carryovers, ...current].sort((a, b) => displayStart(a) - displayStart(b));
}

export async function createBookingRequest(input: {
  date: string;
  startTime: string;
  endTime: string;
  name: string;
  email: string;
  message: string;
  title: string;
  titlePublicAllowed: boolean;
}): Promise<Booking> {
  const now = new Date().toISOString();
  const ref = getDb().collection(COLLECTION).doc();
  const data = {
    date: input.date,
    startTime: input.startTime,
    endTime: input.endTime,
    name: input.name,
    email: input.email,
    message: input.message,
    title: input.title,
    titlePublicAllowed: input.titlePublicAllowed,
    // Starts matching the requester's consent; the admin can only ever
    // toggle this while titlePublicAllowed stays true (see setTitleVisibility).
    titlePublic: input.titlePublicAllowed,
    status: "pending" as BookingStatus,
    source: "visitor" as BookingSource,
    approveToken: generateToken(),
    rejectToken: generateToken(),
    titleToken: generateToken(),
    createdAt: now,
    updatedAt: now,
  };
  await getDb().runTransaction(async (transaction) => {
    if (!visitorStartTimes(input.date).includes(input.startTime)) throw new RangeUnavailableError("expired");
    const guards = await readVisitorRangeGuard({ transaction, db: getDb(), range: input, applyTravelBuffer: true });
    touchVisitorRangeGuard(transaction, guards, now);
    transaction.set(ref, data);
  });
  return { id: ref.id, ...data };
}

/** An owner schedule is approved immediately and does not send visitor email. */
export async function createOwnerBlock(input: {
  date: string;
  startTime: string;
  endTime: string;
  label: string;
  titlePublic?: boolean;
  blocksWholeDay?: boolean;
}): Promise<Booking> {
  const db = getDb();
  const now = new Date().toISOString();
  const ref = db.collection(COLLECTION).doc();
  const timeUnspecified = input.blocksWholeDay === true && input.startTime === "" && input.endTime === "";
  const data = {
    date: input.date,
    // Midnight bounds keep the stored date span compatible with existing reservation guards.
    startTime: timeUnspecified ? "00:00" : input.startTime,
    endTime: timeUnspecified ? "00:00" : input.endTime,
    name: input.label,
    email: process.env.ADMIN_EMAIL ?? "",
    message: "",
    title: input.label,
    titlePublicAllowed: input.titlePublic === true,
    titlePublic: input.titlePublic === true,
    status: "approved" as BookingStatus,
    source: "owner" as BookingSource,
    blocksWholeDay: input.blocksWholeDay === true,
    timeUnspecified,
    approveToken: generateToken(),
    rejectToken: generateToken(),
    titleToken: "",
    createdAt: now,
    updatedAt: now,
  };
  await db.runTransaction(async (transaction) => {
    const guards = timeUnspecified
      ? await readDayGuards({ transaction, db, dates: occupiedDates(data) })
      : await readVisitorRangeGuard({ transaction, db, range: data, respectDayClosure: false });
    touchVisitorRangeGuard(transaction, guards, now);
    transaction.set(ref, data);
  });
  return { id: ref.id, ...data };
}

export async function setOwnerWholeDayBlock(id: string, blocksWholeDay: boolean): Promise<void> {
  const db = getDb();
  const ref = db.collection(COLLECTION).doc(id);
  await db.runTransaction(async (transaction) => {
    const booking = (await transaction.get(ref)).data();
    if (!booking || booking.source !== "owner" || !BLOCKING_STATUSES.includes(booking.status)) {
      throw new Error("変更できる管理者の予定が見つかりません。");
    }
    if ((booking.blocksWholeDay === true) === blocksWholeDay) return;
    const guards = await readDayGuards({ transaction, db, dates: occupiedDates(booking as TimeRangeLike) });
    const updatedAt = new Date().toISOString();
    touchVisitorRangeGuard(transaction, guards, updatedAt);
    transaction.update(ref, { blocksWholeDay, updatedAt });
  });
}

export async function getBooking(id: string): Promise<Booking | null> {
  const doc = await getDb().collection(COLLECTION).doc(id).get();
  if (!doc.exists) return null;
  return docToBooking(doc);
}

/** Owner consent can only be changed for the owner's own schedule, never a visitor request. */
export async function setOwnerTitleVisibility(id: string, visible: boolean): Promise<void> {
  const ref = getDb().collection(COLLECTION).doc(id);
  await getDb().runTransaction(async (transaction) => {
    const doc = await transaction.get(ref);
    const data = doc.data();
    if (!data || data.source !== "owner" || data.status === "cancelled") {
      throw new Error("変更できる管理者の予定が見つかりません。");
    }
    // Older owner records stored their private label only in `name`.
    const title = data.title || data.name || "予定あり";
    transaction.update(ref, {
      title,
      titlePublicAllowed: visible,
      titlePublic: visible,
      updatedAt: new Date().toISOString(),
    });
  });
}

type RespondResult =
  | { ok: true; status: BookingStatus }
  | { ok: false; reason: "not_found" | "invalid_token" }
  | { ok: false; reason: "already_handled"; status: BookingStatus };

export async function respondToBookingByToken(
  id: string,
  token: string,
  action: "approve" | "reject"
): Promise<RespondResult> {
  const ref = getDb().collection(COLLECTION).doc(id);
  return getDb().runTransaction(async (transaction): Promise<RespondResult> => {
    const doc = await transaction.get(ref);
    if (!doc.exists) return { ok: false, reason: "not_found" };

    const data = doc.data()!;
    const expectedToken = action === "approve" ? data.approveToken : data.rejectToken;
    if (!expectedToken || expectedToken !== token) {
      return { ok: false, reason: "invalid_token" };
    }
    if (data.status !== "pending") {
      return { ok: false, reason: "already_handled", status: data.status };
    }

    // Pending entries already held this time before closure. Approving them
    // preserves that reservation; closure only refuses new booking/time writes.
    const status: BookingStatus = action === "approve" ? "approved" : "rejected";
    transaction.update(ref, { status, updatedAt: new Date().toISOString() });
    return { ok: true, status };
  });
}

export async function setBookingStatus(id: string, status: BookingStatus): Promise<void> {
  const db = getDb();
  const ref = db.collection(COLLECTION).doc(id);
  await db.runTransaction(async (transaction) => {
    const doc = await transaction.get(ref);
    const data = doc.data();
    if (!data) throw new Error("予約が見つかりません。");
    const now = new Date().toISOString();
    // Restoring a cancelled/rejected visitor entry introduces a new occupied
    // range. It must pass the same closure check as a fresh visitor request.
    if ((data.source ?? "visitor") === "visitor" && BLOCKING_STATUSES.includes(status) && !BLOCKING_STATUSES.includes(data.status)) {
      const guards = await readVisitorRangeGuard({ transaction, db, range: data as TimeRangeLike, excludeBookingId: id });
      touchVisitorRangeGuard(transaction, guards, now);
    }
    if (isWholeDayOwnerEvent(data) !== isWholeDayOwnerEvent({ ...data, status })) {
      const guards = await readDayGuards({ transaction, db, dates: occupiedDates(data as TimeRangeLike) });
      touchVisitorRangeGuard(transaction, guards, now);
    }
    transaction.update(ref, { status, updatedAt: now });
  });
}

type SetTitleVisibilityResult = { ok: true } | { ok: false; reason: "not_found" | "not_allowed" };

/**
 * Admin-facing toggle for whether a booking's title is currently shown to
 * other visitors. Enforced here, not just hidden in the UI: if the
 * requester hasn't granted titlePublicAllowed, this refuses to turn it on —
 * the admin can only work within whatever permission the requester has
 * currently granted, never override it. Only the requester can change the
 * grant itself, via setTitlePublicAllowedByToken below.
 */
export async function setTitleVisibility(id: string, visible: boolean): Promise<SetTitleVisibilityResult> {
  const ref = getDb().collection(COLLECTION).doc(id);
  const doc = await ref.get();
  if (!doc.exists) return { ok: false, reason: "not_found" };

  const data = doc.data()!;
  if (visible && !data.titlePublicAllowed) {
    return { ok: false, reason: "not_allowed" };
  }

  await ref.update({ titlePublic: visible, updatedAt: new Date().toISOString() });
  return { ok: true };
}

/** Looks up a booking for its own requester, gated by the private titleToken (never shared with the admin). */
export async function getBookingByTitleToken(id: string, token: string): Promise<Booking | null> {
  const booking = await getBooking(id);
  if (!booking || !booking.titleToken || booking.titleToken !== token) return null;
  return booking;
}

type SetTitlePublicAllowedResult = { ok: true } | { ok: false; reason: "not_found" | "invalid_token" };

/**
 * The requester revisiting their own booking to grant or revoke permission
 * to show the title publicly — the one control the admin does not have.
 * Changing the grant also resets titlePublic to match it, so "revoke" takes
 * effect immediately and "grant" doesn't require a separate admin step.
 */
export async function setTitlePublicAllowedByToken(
  id: string,
  token: string,
  allowed: boolean
): Promise<SetTitlePublicAllowedResult> {
  const ref = getDb().collection(COLLECTION).doc(id);
  const doc = await ref.get();
  if (!doc.exists) return { ok: false, reason: "not_found" };

  const data = doc.data()!;
  if (!data.titleToken || data.titleToken !== token) {
    return { ok: false, reason: "invalid_token" };
  }

  await ref.update({
    titlePublicAllowed: allowed,
    titlePublic: allowed,
    updatedAt: new Date().toISOString(),
  });
  return { ok: true };
}

type UpdateBookingTimeResult =
  | { ok: true; booking: Booking }
  | { ok: false; reason: "not_found" | "invalid_token" | "not_approved" | "same_time" | RangeUnavailableError["code"] };

/**
 * The requester extending or shortening their own already-approved booking
 * (same date, new start/end time). Resets status back to "pending" so the
 * admin re-approves the change — the existing approve/reject tokens keep
 * working once status is pending again, so the re-approval email can reuse
 * the same one-click links without minting new ones.
 */
export async function updateBookingTimeByToken(
  id: string,
  token: string,
  startTime: string,
  endTime: string
): Promise<UpdateBookingTimeResult> {
  const db = getDb();
  const ref = db.collection(COLLECTION).doc(id);
  return db.runTransaction(async (transaction): Promise<UpdateBookingTimeResult> => {
    const doc = await transaction.get(ref);
    if (!doc.exists) return { ok: false, reason: "not_found" };

    const data = doc.data()!;
    if (!data.titleToken || data.titleToken !== token) {
      return { ok: false, reason: "invalid_token" };
    }
    if (data.status !== "approved") {
      return { ok: false, reason: "not_approved" };
    }
    if (startTime === endTime || (startTime === data.startTime && endTime === data.endTime)) {
      return { ok: false, reason: "same_time" };
    }
    const { starts, ongoingEnds } = visitorChangeOptions(data as TimeRangeLike);
    if (!starts.includes(startTime) || (ongoingEnds.length && startTime === data.startTime && !ongoingEnds.includes(endTime))) {
      return { ok: false, reason: "expired" };
    }

    let guards;
    try {
      guards = await readVisitorRangeGuard({ transaction, db, range: { date: data.date, startTime, endTime }, excludeBookingId: id, applyTravelBuffer: true });
    } catch (error) {
      if (error instanceof RangeUnavailableError) return { ok: false, reason: error.code };
      throw error;
    }

    const updatedAt = new Date().toISOString();
    touchVisitorRangeGuard(transaction, guards, updatedAt);
    transaction.update(ref, { startTime, endTime, status: "pending" as BookingStatus, updatedAt });

    return { ok: true, booking: { ...docToBooking(doc), startTime, endTime, status: "pending", updatedAt } };
  });
}

/** All bookings, sorted by date/time; grouping into pending/history is left to the caller. */
export async function listBookings(opts?: { source?: BookingSource }): Promise<Booking[]> {
  const snap = await getDb().collection(COLLECTION).get();
  let bookings = snap.docs.map(docToBooking);
  if (opts?.source) {
    bookings = bookings.filter((b) => b.source === opts.source);
  }
  bookings.sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime));
  return bookings;
}
