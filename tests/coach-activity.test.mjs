import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";
import ts from "typescript";
import reader from "../integrations/real-rpg/read-activities.cjs";

function setup() {
  const data = new Map();
  let allowed = true, reads = 0;
  const user = "owner@example.test";
  const db = {
    collection: name => {
      assert.equal(name, "coachActivity");
      reads++;
      return { doc: owner => ({
        collection(path) {
          assert.equal(path, "days");
          if (!data.has(owner)) data.set(owner, new Map());
          const docs = data.get(owner);
          return {
            doc: day => ({
              async set(fields, options) {
                assert.equal(options.merge, true);
                docs.set(day, { ...docs.get(day), ...fields });
              }
            }),
            orderBy: () => ({ startAt: since => ({ select: (...keys) => {
              assert.equal(keys.length, 12);
              assert.ok(keys.every(key => /^(music|maimai|video)_(5|10|25|45)$/.test(key)));
              return { get: async () => ({
                docs: [...docs].filter(([k]) => k >= since).map(([id, d]) => ({ id, data: () => d })),
              }) };
            } }) }),
          };
        },
      }) };
    }
  };
  const require = createRequire(import.meta.url);
  const mocks = {
    "./admin": { requireAdmin: async () => {
      if (!allowed) throw Error("not signed in");
      return { user: { email: user.toUpperCase() } };
    } },
    "./firebase-admin": { getDb: () => db },
    "./date": { todayInJapan: () => "2027-01-01", addDays: () => "2026-12-31" },
  };
  const output = ts.transpileModule(readFileSync(new URL("../src/lib/coach-activity.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(output, { exports, require: id => mocks[id] || require(id) });
  return {
    records: data, db, user, save: exports.completeCoachTask, signOut: () => { allowed = false; },
    reads: () => reads,
  };
}

test("only explicit admin completions of a known task today or yesterday reach storage", async () => {
  const env = setup();
  for (const [day, key] of [
    ["2027-01-02", "music_5"], ["2026-12-30", "video_25"], ["2027-01-01", "music_50"],
    ["2027-01-01", "music_5/arbitrary"], ["2027-01-01", ["maimai_10"]], ["2027-01-01", "maimai_10\n"],
  ]) assert.equal((await env.save(day, key)).saved, false);
  env.signOut();
  await assert.rejects(env.save("2027-01-01", "maimai_10"), /not signed in/);
  assert.equal(env.reads(), 0);
});

test("PC reader receives only flags for this owner and day, preserving parallel completions and retries", async () => {
  const env = setup();
  for (const key of ["music_5", "music_5", "maimai_45", "video_25"]) {
    assert.equal((await env.save("2027-01-01", key)).saved, true);
  }
  await env.save("2026-12-31", "music_25");
  const docs = [...env.records.values()][0];
  assert.deepEqual(docs.get("2027-01-01"), { music_5: true, maimai_45: true, video_25: true });
  docs.get("2027-01-01").unknown = true;
  docs.get("2027-01-01").video_10 = "private";
  const fetch = (user, since) => reader.readActivities(env.db, user, since);
  assert.deepEqual(await fetch(env.user, "2027-01-01"), [
    ["2027-01-01", "music_5"], ["2027-01-01", "maimai_45"], ["2027-01-01", "video_25"],
  ]);
  assert.equal((await fetch(env.user, "2026-12-31")).length, 4);
  assert.deepEqual(await fetch("another@example.test", "2026-12-31"), []);
});
