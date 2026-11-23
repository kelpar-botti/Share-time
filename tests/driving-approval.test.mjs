import assert from "node:assert/strict";
import { test } from "node:test";
import { createDrivingApprovalHandler, decideDrivingApproval } from "../src/lib/driving-approval.mjs";

const token = "test_driving_lesson_token__0123456789";
const proposal = {
  id: "a".repeat(64), date: "2026-11-24", period: 2, start: "10:10", end: "11:00",
  pickup: "09:15", arrives: "09:45", departs: "11:15", dropoff: "11:45",
  expiresAt: "2026-11-24T09:00:00+09:00", busy: [[15 * 60, 16 * 60]],
};

function setup() {
  let now = new Date("2026-11-23T15:00:00+09:00");
  const records = new Map();
  const writes = [];
  const db = {
    collection(name) {
      assert.equal(name, "drivingApprovals");
      return { doc: id => ({ id, async get() { return { data: () => records.get(id) }; } }) };
    },
    async runTransaction(callback) {
      return callback({
        get: ref => ref.get(),
        set(ref, data) { records.set(ref.id, data); writes.push(ref.id); },
        update(ref, data) { records.set(ref.id, { ...records.get(ref.id), ...data }); writes.push(ref.id); },
      });
    },
  };
  const handle = createDrivingApprovalHandler({ getDb: () => db, env: () => ({ DRIVING_LESSON_SYNC_TOKEN: token }), clock: () => now });
  return {
    records, writes,
    setNow(date) { now = new Date(date); },
    decide: decision => decideDrivingApproval(db, proposal.id, decision, now),
    async request(body = undefined, bearer = token) {
      const url = new URL("https://share-time.test/api/integrations/driving-approval");
      if (!body) url.searchParams.set("id", proposal.id);
      const response = await handle(new Request(url, body ? {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` }, body: JSON.stringify(body),
      } : { headers: { Authorization: `Bearer ${bearer}` } }));
      assert.equal(response.headers.get("cache-control"), "private, no-store");
      return { httpStatus: response.status, ...await response.json() };
    },
  };
}

test("authorized retries preserve the candidate and its original deadline, while GET shares only status", async () => {
  const context = setup();
  assert.equal((await context.request(undefined, "wrong")).httpStatus, 401);
  assert.equal((await context.request()).httpStatus, 404);
  assert.deepEqual(await context.request(proposal), { httpStatus: 201, ok: true, id: proposal.id, status: "pending" });
  assert.deepEqual(await context.request({ ...proposal, expiresAt: "2026-11-24T09:15:00+09:00" }), {
    httpStatus: 200, ok: true, id: proposal.id, status: "pending",
  });
  assert.equal((await context.request({ ...proposal, busy: [[890, 950]] })).httpStatus, 409);
  assert.deepEqual(context.records.get(proposal.id).busy, [{ start: 900, end: 960 }]);
  assert.equal(context.records.get(proposal.id).expiresAt, "2026-11-24T00:00:00.000Z");
  assert.deepEqual(context.writes, [proposal.id]);
  assert.deepEqual(await context.request(), { httpStatus: 200, ok: true, id: proposal.id, status: "pending" });
});

test("an owner decision cannot be overwritten, and approval expires at its original deadline", async () => {
  const context = setup();
  await context.request(proposal);
  assert.equal(await context.decide("approved"), "approved");
  assert.equal(await context.decide("rejected"), "approved");
  assert.equal((await context.request(proposal)).status, "approved");
  context.setNow("2026-11-24T09:00:00+09:00");
  assert.equal((await context.request()).status, "expired");
  assert.equal(await context.decide("approved"), "expired");
  assert.deepEqual(context.writes, [proposal.id, proposal.id]);
});

test("invalid or unauthenticated proposals produce no writes", async () => {
  const context = setup();
  assert.equal((await context.request(proposal, "wrong")).httpStatus, 401);
  for (const invalid of [
    { ...proposal, title: "private" }, { ...proposal, status: "approved" }, { ...proposal, busy: [] },
    { ...proposal, id: "../unsafe" }, { ...proposal, arrives: "10:00" }, { ...proposal, departs: "10:59" },
    { ...proposal, pickup: "10:00" }, { ...proposal, busy: [[1000, 1441]] },
    { ...proposal, date: "2026-11-31" }, { ...proposal, expiresAt: "2026-11-24T10:11:00+09:00" },
  ]) assert.equal((await context.request(invalid)).httpStatus, 400);
  assert.deepEqual(context.writes, []);
});
