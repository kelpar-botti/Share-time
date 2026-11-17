import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { RangeUnavailableError, readVisitorRangeGuard, touchVisitorRangeGuard } from "./day-availability/closure.mjs";

const PROVIDER = "takasaki-motor-school";
const LABEL = "技能教習";
const COURSES = new Set(["mt_trainer", "mt_yard", "mt_road", "at_yard", "at_road"]);
const MAX_BODY_BYTES = 1024;
const DAY_MS = 86_400_000;

function reply(value, status = 200) {
  return Response.json(value, {
    status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

function hash(value) {
  return createHash("sha256").update(value).digest();
}

function authorized(request, token) {
  const authorization = request.headers.get("authorization") ?? "";
  return typeof token === "string" && /^[A-Za-z0-9_-]{32,256}$/.test(token)
    && /^Bearer [A-Za-z0-9_-]{32,256}$/.test(authorization)
    && timingSafeEqual(hash(token), hash(authorization.slice(7)));
}

async function readBody(request) {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim() !== "application/json"
    || Number(request.headers.get("content-length")) > MAX_BODY_BYTES || !request.body) return null;

  const reader = request.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

function validLesson(input, now) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).length !== 5) return false;
  const { date, startTime, endTime, period, course } = input;
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || ![startTime, endTime].every(value => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))
    || !Number.isInteger(period) || period < 1 || period > 16 || !COURSES.has(course)) return false;

  const midnight = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) return false;
  const starts = Date.parse(`${date}T${startTime}:00+09:00`);
  const ends = Date.parse(`${date}T${endTime}:00+09:00`);
  return ends - starts === 50 * 60_000 && ends > +now && starts <= +now + 365 * DAY_MS;
}

/** The authenticated uploader supplies a lesson independently verified in the school's reservation list. */
export function createDrivingLessonSyncHandler({ getDb, env = () => process.env, clock = () => new Date() }) {
  return async request => {
    if (request.method !== "POST") return reply({ ok: false, error: "method_not_allowed" }, 405);
    const settings = env();
    if (!authorized(request, settings.DRIVING_LESSON_SYNC_TOKEN)) return reply({ ok: false, error: "unauthorized" }, 401);
    if (!settings.ADMIN_EMAIL) return reply({ ok: false, error: "not_configured" }, 503);

    const input = await readBody(request);
    const now = new Date(clock());
    if (!input || typeof input !== "object" || Array.isArray(input)
      || Object.keys(input).some(key => key !== "lesson" && key !== "dryRun")
      || (input.dryRun !== undefined && typeof input.dryRun !== "boolean")
      || !validLesson(input.lesson, now)) return reply({ ok: false, error: "invalid_lesson" }, 400);

    const lesson = input.lesson;
    const id = `driving_${hash([PROVIDER, lesson.date, lesson.startTime, lesson.endTime, lesson.course].join("|")).toString("hex")}`;
    const timestamp = now.toISOString();
    try {
      const db = getDb();
      const ref = db.collection("bookings").doc(id);
      const state = await db.runTransaction(async transaction => {
        const current = (await transaction.get(ref)).data();
        if (current) {
          const sameLesson = current.source === "owner" && current.syncProvider === PROVIDER
            && Object.keys(lesson).every(key => current[key] === lesson[key]);
          return sameLesson && current.status === "approved" ? "unchanged" : "identity_conflict";
        }

        const guards = await readVisitorRangeGuard({ transaction, db, range: lesson });
        if (input.dryRun === true) return "would_create";
        touchVisitorRangeGuard(transaction, guards, timestamp);
        transaction.set(ref, {
          ...lesson, source: "owner", status: "approved", syncProvider: PROVIDER,
          name: LABEL, title: LABEL, titlePublicAllowed: false, titlePublic: false,
          email: settings.ADMIN_EMAIL, message: "", approveToken: randomBytes(24).toString("hex"),
          rejectToken: randomBytes(24).toString("hex"), titleToken: "", createdAt: timestamp, updatedAt: timestamp,
        });
        return "created";
      });
      if (state === "identity_conflict") return reply({ ok: false, error: state }, 409);
      return reply({ ok: true, id, state }, state === "created" ? 201 : 200);
    } catch (error) {
      if (error instanceof RangeUnavailableError) return reply({ ok: false, error: error.code }, 409);
      console.error("Share Time driving lesson sync failed");
      return reply({ ok: false, error: "sync_failed" }, 500);
    }
  };
}
