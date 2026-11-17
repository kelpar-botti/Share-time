import assert from "node:assert/strict";
import { test } from "node:test";
import { createDrivingLessonSyncHandler } from "../src/lib/driving-lesson-sync.mjs";

const token = "test_driving_lesson_token__0123456789";
const lesson = { date: "2026-11-24", startTime: "10:10", endTime: "11:00", period: 2, course: "mt_yard" };

function setup(initial = [], env = { DRIVING_LESSON_SYNC_TOKEN: token, ADMIN_EMAIL: "owner@example.test" }) {
  const records = new Map(initial);
  const writes = [];
  let reads = 0;
  function query(collection, filters = []) {
    return {
      doc: id => ({ key: `${collection}/${id}`, load: () => ({ data: () => records.get(`${collection}/${id}`) }) }),
      where: (key, operator, value) => query(collection, [...filters, [key, operator, value]]),
      load: () => ({ docs: [...records].filter(([id, data]) => id.startsWith(`${collection}/`) && filters.every(
        ([key, operator, value]) => operator === ">=" ? data[key] >= value : data[key] <= value,
      )).map(([id, data]) => ({ id: id.split("/")[1], data: () => data })) }),
    };
  }
  const db = {
    collection: query,
    async runTransaction(callback) {
      const staged = [];
      const result = await callback({ get: async ref => ref.load(), set: (ref, data) => staged.push([ref.key, data]) });
      for (const [key, data] of staged) {
        records.set(key, data);
        writes.push(key);
      }
      return result;
    },
  };
  const handler = createDrivingLessonSyncHandler({
    getDb: () => { reads++; return db; }, env: () => env, clock: () => "2026-11-17T12:00:00+09:00",
  });
  return {
    records, writes, get reads() { return reads; },
    async request(body, auth = token) {
      const response = await handler(new Request("https://share-time.example.test/api/integrations/driving-lesson", {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${auth}` },
        body: JSON.stringify(body),
      }));
      return { status: response.status, ...await response.json() };
    },
  };
}

test("a verified exact-minute lesson is private, and an identical retry does not write again", async () => {
  const context = setup();
  const result = await context.request({ lesson });
  assert.equal(result.status, 201);
  assert.equal(result.state, "created");
  const name = `bookings/${result.id}`;
  const stored = context.records.get(name);
  assert.equal(stored.startTime, "10:10");
  assert.equal(stored.endTime, "11:00");
  assert.equal(stored.source, "owner");
  assert.equal(stored.status, "approved");
  assert.equal(stored.titlePublicAllowed, false);
  assert.equal(stored.titlePublic, false);
  assert.deepEqual(context.writes, [`dayAvailability/${lesson.date}`, name]);
  assert.deepEqual(await context.request({ lesson }), { status: 200, ok: true, id: result.id, state: "unchanged" });
  assert.equal(context.writes.length, 2);
});

test("dry run reads the real guards and produces no writes even for an available slot", async () => {
  const context = setup();
  const result = await context.request({ lesson, dryRun: true });
  assert.equal(result.status, 200);
  assert.equal(result.state, "would_create");
  assert.equal(context.reads, 1);
  assert.equal(context.records.size, 0);
  assert.deepEqual(context.writes, []);
  assert.equal((await context.request({ lesson })).id, result.id);
});

test("pending visitor, Jobcan and manual owner overlaps are preserved; closed dates reject", async () => {
  const options = [
    ["bookings/visitor", { source: "visitor", status: "pending" }, "taken"],
    ["bookings/jobcan", { source: "owner", status: "approved", syncProvider: "jobcan" }, "taken"],
    ["bookings/manual", { source: "owner", status: "approved" }, "taken"],
    [`dayAvailability/${lesson.date}`, { closed: true }, "closed"],
  ];
  for (const [key, details, error] of options) {
    const original = { ...lesson, startTime: "10:00", ...details };
    const context = setup([[key, original]]);
    assert.deepEqual(await context.request({ lesson }), { status: 409, ok: false, error });
    assert.deepEqual(context.writes, []);
    assert.deepEqual([...context.records], [[key, original]]);
  }
});

test("foreign deterministic IDs and manually cancelled lessons cannot be overwritten", async () => {
  const context = setup();
  const { id } = await context.request({ lesson });
  const key = `bookings/${id}`;
  const original = context.records.get(key);
  for (const replacement of [{ ...original, syncProvider: "jobcan" }, { ...original, status: "cancelled" }]) {
    context.records.set(key, replacement);
    assert.deepEqual(await context.request({ lesson }), { status: 409, ok: false, error: "identity_conflict" });
    assert.deepEqual(context.records.get(key), replacement);
  }
  assert.equal(context.writes.length, 2);
});

test("unconfigured or wrong tokens and invalid lessons reach no database", async () => {
  const disabled = setup([], { SHIFT_SYNC_TOKEN: token });
  assert.equal((await disabled.request({ lesson })).status, 401);
  assert.equal(disabled.reads, 0);
  const context = setup();
  assert.equal((await context.request({ lesson }, "x".repeat(32))).status, 401);
  const invalid = [
    { lesson, dryRun: "true" }, { lesson, admin: true }, { lesson: { ...lesson, titlePublic: true } },
    { lesson: { ...lesson, date: "2026-11-31" } }, { lesson: { ...lesson, date: "2026-11-16" } },
    { lesson: { ...lesson, endTime: "11:01" } }, { lesson: { ...lesson, course: "jobcan" } },
    { lesson: { ...lesson, period: "2" } },
  ];
  for (const value of invalid) assert.equal((await context.request(value)).status, 400);
  assert.equal(context.reads, 0);
});
