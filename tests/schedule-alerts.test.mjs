import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// The module resolver is an explicit allowlist. Neither SMTP nor an actual
// Firestore connection, environment or credential is available to these tests.
function setup() {
  let now = Date.parse('2026-12-31T09:00:00+09:00');
  class Clock extends Date { static now() { return now; } }
  const env = {
    ADMIN_EMAIL: 'owner@example.test', GMAIL_USER: 'sender@example.test', GMAIL_APP_PASSWORD: 'SECRET',
    APP_URL: 'https://example.test/other?token=SECRET',
  };
  const h = { state: undefined, records: [], sent: [], env, nextDay: () => { now += 86400000; } };
  const ref = {};
  const query = (filters = []) => ({
    where: (field, op, value) => query([...filters, [field, op, value]]),
    async get() {
      if (h.readError) throw new Error('SECRET');
      const records = h.records.filter(row => filters.every(([field, op, value]) =>
        op === '>=' ? row[field] >= value : row[field] <= value));
      return { docs: records.map((data, i) => ({ id: 'SECRET-' + i, data: () => data })) };
    },
  });
  let queue = Promise.resolve();
  const db = {
    collection(name) {
      if (name === 'bookings') return query();
      assert.equal(name, 'scheduleAlerts');
      return { doc(id) { assert.equal(id, 'owner'); return ref; } };
    },
    runTransaction(callback) {
      const task = queue.then(async () => {
        let state = structuredClone(h.state);
        const result = await callback({
          get: async doc => { assert.equal(doc, ref); return { data: () => state }; },
          set(doc, value, options) {
            assert.equal(doc, ref);
            state = options?.merge ? { ...state, ...structuredClone(value) } : structuredClone(value);
          },
        });
        h.state = state;
        return result;
      });
      queue = task.catch(() => {});
      return task;
    },
  };
  let sequence = 0;
  const mocks = {
    'server-only': {}, crypto: {}, 'node:crypto': { randomUUID: () => String(++sequence) },
    './firebase-admin': { getDb: () => db },
    './day-availability/closure.mjs': {
      isWholeDayOwnerEvent: () => false, isUntimedOwnerEvent: data => data.timeUnspecified,
    },
    nodemailer: { createTransport: () => ({
      async sendMail(mail) {
        if (h.fail) throw new Error('SECRET');
        if (h.reject) return { accepted: [] };
        h.sent.push(structuredClone(mail));
        return { accepted: [env.ADMIN_EMAIL] };
      },
    }) },
  };
  for (const name of ['date', 'bookings', 'schedule-alerts']) {
    const path = new URL(`../src/lib/${name}.ts`, import.meta.url);
    const code = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    }).outputText;
    mocks['./' + name] = {};
    vm.runInNewContext(code, {
      exports: mocks['./' + name], Date: Clock, URL, process: { env },
      require(id) { assert.ok(Object.hasOwn(mocks, id), id); return mocks[id]; },
    });
  }
  h.check = mocks['./schedule-alerts'].checkScheduleAlerts;
  return h;
}

const shift = (date, startTime = '09:00', endTime = '18:00') => ({
  date, startTime, endTime, source: 'owner', status: 'approved', syncProvider: 'jobcan',
  name: 'SECRET', title: 'SECRET', email: 'SECRET', message: 'SECRET', approveToken: 'SECRET',
});
const visit = (date, start, end) => ({
  ...shift(date, start, end), source: 'visitor', status: 'pending', syncProvider: undefined,
});
const day = '2027-01-01';

test('initial and explicit baselines are silent and retain only dates and time ranges', async () => {
  const h = setup();
  h.records = [shift(day), visit(day, '11:00', '12:00')];
  assert.equal((await h.check()).status, 'initialized');
  assert.equal((await h.check()).status, 'unchanged');
  h.records[0].endTime = '17:00';
  assert.equal((await h.check({ baseline: true })).status, 'initialized');
  assert.equal((await h.check()).status, 'unchanged');
  assert.equal(h.sent.length, 0);
  assert.doesNotMatch(JSON.stringify(h.state), /SECRET|jobcan|owner|email|token|title/i);
  assert.deepEqual(h.state.snapshot.conflicts, [{ date: day, startTime: '11:00', endTime: '12:00' }]);
});

test('one private digest combines approved shift edits, additions, cancellations and new conflicts', async () => {
  const h = setup();
  h.records = [shift(day), shift('2027-01-02')];
  await h.check();
  h.records = [
    shift(day, '10:00', '19:00'), { ...shift('2027-01-02'), status: 'cancelled' }, shift('2027-01-03'),
    visit(day, '09:45', '11:15'), { ...shift('2027-01-04'), syncProvider: 'driving' },
    { ...shift('2027-01-05'), status: 'pending' }, { ...visit(day, '12:00', '13:00'), status: 'rejected' },
  ];
  assert.deepEqual({ ...await h.check() }, { ok: true, status: 'sent', changes: 3, conflicts: 1 });
  assert.equal((await h.check()).status, 'unchanged');
  assert.equal(h.sent.length, 1);
  const mail = h.sent[0];
  assert.equal(mail.to, h.env.ADMIN_EMAIL);
  assert.match(mail.text, /2027-01-01　変更　09:00〜18:00 → 10:00〜19:00/);
  assert.match(mail.text, /2027-01-02　取消/);
  assert.match(mail.text, /2027-01-03　追加/);
  assert.match(mail.text, /10:00〜11:15/);
  assert.match(mail.text, /https:\/\/example\.test\/admin$/);
  assert.doesNotMatch(JSON.stringify(mail), /SECRET|token|replyTo|bcc|cc|2027-01-0[45]/);
});

test('only newly overlapping time is announced, including a previous-night carryover', async () => {
  const h = setup();
  const visit1 = visit('2026-12-31', '00:00', '02:00');
  h.records = [visit1, shift('2026-12-30', '22:00', '00:00')];
  await h.check();
  h.records[1].endTime = '01:30';
  h.records.push(visit('2026-12-31', '01:00', '01:15'));
  assert.deepEqual({ ...await h.check() }, { ok: true, status: 'sent', changes: 0, conflicts: 1 });
  assert.match(h.sent[0].text, /2026-12-31　00:00〜01:30/);
  visit1.startTime = '00:15';
  assert.equal((await h.check()).status, 'unchanged');
  h.records = [];
  assert.equal((await h.check()).status, 'unchanged');
  h.records = [visit1, shift('2026-12-30', '22:00', '01:00')];
  assert.equal((await h.check()).conflicts, 1);
});

test('window edges rolling at JST midnight neither cancel old shifts nor add already-existing ones', async () => {
  const h = setup();
  h.records = [shift('2026-12-31'), shift('2027-03-01'), visit('2027-03-01', '10:00', '11:00')];
  await h.check();
  assert.equal(h.state.snapshot.through, '2027-02-28');
  h.nextDay();
  assert.equal((await h.check()).status, 'unchanged');
  assert.equal(h.state.snapshot.shifts[0].date, '2027-03-01');
  assert.equal(h.sent.length, 0);
});

test('extending a known collision reports just the previously clear portion', async () => {
  const h = setup();
  h.records = [shift(day), visit(day, '10:00', '11:00'), visit(day, '11:30', '12:00')];
  await h.check();
  h.records.push(visit(day, '10:30', '11:45'));
  assert.equal((await h.check()).conflicts, 1);
  assert.match(h.sent[0].text, /11:00〜11:30/);
  assert.doesNotMatch(h.sent[0].text, /10:00|12:00/);
});

test('failed reads, delivery errors, recipient misconfiguration or rejection preserve a retryable snapshot', async () => {
  const h = setup();
  await h.check();
  h.records = [shift(day)];
  for (const flag of ['readError', 'reject', 'fail']) {
    h[flag] = true;
    assert.equal((await h.check()).status, 'failed');
    assert.equal(h.state.snapshot.shifts.length, 0);
    h[flag] = false;
  }
  h.env.ADMIN_EMAIL = 'owner@example.test,other@example.test';
  assert.equal((await h.check()).ok, false);
  assert.equal(h.sent.length, 0);
  h.env.ADMIN_EMAIL = 'owner@example.test';
  assert.equal((await h.check()).status, 'sent');
  assert.equal((await h.check()).status, 'unchanged');
  assert.equal(h.sent.length, 1);
});

test('parallel checks produce one delivery and stale leases can be recovered', async () => {
  const h = setup();
  await h.check();
  h.state.lease = { id: 'abandoned', expiresAt: 1 };
  h.records = [shift(day)];
  const results = await Promise.all([h.check(), h.check(), h.check()]);
  assert.equal(results.filter(r => r.status === 'sent').length, 1);
  assert.ok(results.some(r => r.status === 'busy'));
  assert.equal(h.sent.length, 1);
  assert.equal(h.state.lease, undefined);
});
