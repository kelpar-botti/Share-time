import { drivingJson, drivingRequestAuthorized, readDrivingJson } from "./driving-integration-http.mjs";

const COLLECTION = "drivingApprovals";
const FIELDS = ["id", "date", "period", "start", "end", "pickup", "dropoff", "arrives", "departs", "expiresAt", "busy"];
const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function isDrivingApprovalId(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function minute(clock) {
  const [hour, min] = clock.split(":").map(Number);
  return hour * 60 + min;
}

function normalizeCandidate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).length !== FIELDS.length || !FIELDS.every(key => Object.hasOwn(input, key))) return null;

  const { id, date, period, start, end, pickup, dropoff, arrives, departs, expiresAt, busy } = input;
  if (!isDrivingApprovalId(id) || typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isInteger(period) || period < 1 || period > 16
    || ![start, end, arrives, departs].every(value => typeof value === "string" && CLOCK.test(value))
    || ![pickup, dropoff].every(value => value === null || typeof value === "string" && CLOCK.test(value))
    || typeof expiresAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+09:00)$/.test(expiresAt)
    || !Array.isArray(busy) || busy.length === 0) return null;

  const midnight = Date.parse(`${date}T00:00:00Z`);
  const cutoff = Date.parse(expiresAt);
  if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date
    || !Number.isFinite(cutoff) || cutoff > Date.parse(`${date}T${start}:00+09:00`)
    || minute(end) - minute(start) !== 50 || minute(arrives) > minute(start) - 15 || minute(departs) < minute(end)
    || (pickup !== null && minute(pickup) >= minute(arrives))
    || (dropoff !== null && minute(dropoff) <= minute(departs))) return null;

  const intervals = [];
  for (const interval of busy) {
    if (!Array.isArray(interval) || interval.length !== 2 || !interval.every(Number.isInteger)
      || interval[0] < 0 || interval[1] > 1440 || interval[0] >= interval[1]) return null;
    // Firestore does not support a nested array field.
    intervals.push({ start: interval[0], end: interval[1] });
  }
  intervals.sort((a, b) => a.start - b.start || a.end - b.end);
  return { id, date, period, start, end, pickup, dropoff, arrives, departs, expiresAt: new Date(cutoff).toISOString(), busy: intervals };
}

function currentStatus(proposal, now) {
  if (proposal.status === "rejected") return "rejected";
  return +now >= Date.parse(proposal.expiresAt) ? "expired" : proposal.status;
}

function sameCandidate(previous, candidate) {
  return FIELDS.filter(key => key !== "expiresAt" && key !== "busy").every(key => previous[key] === candidate[key])
    && previous.busy.length === candidate.busy.length
    && previous.busy.every((range, index) => range.start === candidate.busy[index].start && range.end === candidate.busy[index].end);
}

export async function readDrivingApproval(db, id, now = new Date()) {
  if (!isDrivingApprovalId(id)) return null;
  const proposal = (await db.collection(COLLECTION).doc(id).get()).data();
  return proposal ? { ...proposal, status: currentStatus(proposal, now) } : null;
}

export async function decideDrivingApproval(db, id, decision, now = new Date()) {
  if (!isDrivingApprovalId(id) || !["approved", "rejected"].includes(decision)) return null;
  const ref = db.collection(COLLECTION).doc(id);
  return db.runTransaction(async transaction => {
    const proposal = (await transaction.get(ref)).data();
    if (!proposal) return null;
    const status = currentStatus(proposal, now);
    if (status !== "pending") return status;
    transaction.update(ref, { status: decision, decidedAt: now.toISOString() });
    return decision;
  });
}

export function createDrivingApprovalHandler({ getDb, env = () => process.env, clock = () => new Date() }) {
  return async request => {
    if (!drivingRequestAuthorized(request, env().DRIVING_LESSON_SYNC_TOKEN)) {
      return drivingJson({ ok: false, error: "unauthorized" }, 401);
    }
    const now = new Date(clock());
    try {
      if (request.method === "GET") {
        const id = new URL(request.url).searchParams.get("id");
        if (!isDrivingApprovalId(id)) return drivingJson({ ok: false, error: "invalid_id" }, 400);
        const proposal = await readDrivingApproval(getDb(), id, now);
        return proposal ? drivingJson({ ok: true, id, status: proposal.status }) : drivingJson({ ok: false, error: "not_found" }, 404);
      }
      if (request.method !== "POST") return drivingJson({ ok: false, error: "method_not_allowed" }, 405);
      const candidate = normalizeCandidate(await readDrivingJson(request, 4096));
      if (!candidate) return drivingJson({ ok: false, error: "invalid_proposal" }, 400);

      const db = getDb();
      const ref = db.collection(COLLECTION).doc(candidate.id);
      const result = await db.runTransaction(async transaction => {
        const previous = (await transaction.get(ref)).data();
        if (previous) {
          return sameCandidate(previous, candidate) ? { status: currentStatus(previous, now) } : { conflict: true };
        }
        if (+now >= Date.parse(candidate.expiresAt)) return { status: "expired" };
        transaction.set(ref, { ...candidate, status: "pending", createdAt: now.toISOString() });
        return { status: "pending", created: true };
      });
      if (result.conflict) return drivingJson({ ok: false, error: "identity_conflict" }, 409);
      return drivingJson({ ok: true, id: candidate.id, status: result.status }, result.created ? 201 : 200);
    } catch {
      console.error("Share Time driving approval failed");
      return drivingJson({ ok: false, error: "approval_unavailable" }, 500);
    }
  };
}
