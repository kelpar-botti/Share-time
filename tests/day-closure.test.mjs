import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as closure from '../src/lib/day-availability/closure.mjs';

function setup() {
  const records = new Map();
  let now = Date.parse('2026-10-15T00:00:00Z');
  class TestDate extends Date {
    static now() { return now; }
  }
  const clone = value => value === undefined ? undefined : structuredClone(value);
  let sequence = 0; let queue = Promise.resolve(); let attempts = 0;
  const snapshot = ref => ({ id: ref.id, exists: records.has(ref.path), data: () => clone(records.get(ref.path)) });
  function query(name, filters = []) {
    const queryRef = {
      kind: 'query', name, filters,
      doc: (id = `booking-${++sequence}`) => {
        const ref = { kind: 'doc', id, path: `${name}/${id}`, get: async () => snapshot(ref), set: async data => records.set(ref.path, clone(data)), update: async data => records.set(ref.path, { ...records.get(ref.path), ...clone(data) }) };
        return ref;
      },
      where: (field, operator, expected) => query(name, [...filters, [field, operator, expected]]),
      get: async () => read(queryRef),
    };
    return queryRef;
  }
  function read(ref) {
    if (ref.kind === 'doc') return snapshot(ref);
    return { docs: [...records].filter(([key, data]) => key.startsWith(`${ref.name}/`) && ref.filters.every(([field, operator, expected]) => operator === '==' ? data[field] === expected : operator === '>=' ? data[field] >= expected : data[field] <= expected)).map(([key]) => snapshot(query(ref.name).doc(key.slice(ref.name.length + 1)))) };
  }
  const signature = ref => {
    const snap = read(ref);
    return JSON.stringify(ref.kind === 'doc' ? [snap.exists, snap.data()] : snap.docs.map(doc => [doc.id, doc.data()]));
  };
  const db = {
    beforeCommit: null,
    collection: name => query(name),
    async runTransaction(callback) {
      const previous = queue; let unlock;
      queue = new Promise(resolve => { unlock = resolve; });
      await previous;
      try {
        for (let retry = 0; retry < 4; retry++) {
          attempts++;
          const reads = []; const writes = [];
          const transaction = {
            async get(ref) { assert.equal(writes.length, 0, 'all transaction reads precede writes'); reads.push([ref, signature(ref)]); return read(ref); },
            set: (ref, data) => writes.push({ ref, data: clone(data), merge: false }),
            update: (ref, data) => writes.push({ ref, data: clone(data), merge: true }),
          };
          const result = await callback(transaction);
          if (db.beforeCommit) await db.beforeCommit(writes);
          if (reads.some(([ref, old]) => signature(ref) !== old)) continue;
          for (const { ref, data, merge } of writes) records.set(ref.path, merge ? { ...records.get(ref.path), ...data } : data);
          return result;
        }
        throw new Error('transaction retries exhausted');
      } finally { unlock(); }
    },
  };
  const root = fileURLToPath(new URL('../', import.meta.url));
  const cache = new Map(); const nativeRequire = createRequire(import.meta.url);
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    if (filename.endsWith('firebase-admin.ts')) return { getDb: () => db };
    const loadedModule = { exports: {} }; cache.set(filename, loadedModule);
    const output = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true }, fileName: filename }).outputText;
    const imports = id => {
      if (id === 'server-only') return {};
      if (id.endsWith('/day-availability/closure.mjs')) return closure;
      if (id.startsWith('.')) return load(path.resolve(path.dirname(filename), id) + '.ts');
      return nativeRequire(id);
    };
    vm.runInNewContext(`(function(require,module,exports) { ${output}\n})`, { Date: TestDate, console, process: { env: { ADMIN_EMAIL: 'owner@example.test' } } }, { filename })(imports, loadedModule, loadedModule.exports);
    return loadedModule.exports;
  }
  return {
    records, db, get attempts() { return attempts; },
    setTime: value => { now = Date.parse(value); },
    service: closure.createClosureService({ db, ownerEmail: 'owner@example.test', clock: () => new Date(now) }),
    bookings: load(path.join(root, 'src/lib/bookings.ts')),
  };
}
const request = (overrides = {}) => ({ date: '2026-10-20', startTime: '13:00', endTime: '14:00', name: 'Visitor', email: '', message: 'meeting', title: '', titlePublicAllowed: false, ...overrides });
const bookingRecords = env => [...env.records].filter(([key]) => key.startsWith('bookings/'));

test('manual close and reopen preserve bookings and retries do not change state', async () => {
  const env = setup(); await env.bookings.createBookingRequest(request());
  const before = structuredClone(bookingRecords(env));
  const result = await env.service.setDatesClosed(['2026-10-22', '2026-10-20', '2026-10-20'], true);
  assert.deepEqual(result.dates, ['2026-10-20', '2026-10-22']);
  assert.equal(result.changed, true); assert.equal(result.existingBookingCount, 1);
  assert.equal((await env.service.getDayAvailability('2026-10-20')).closed, true);
  assert.equal((await env.service.getDayAvailability('2026-10-21')).closed, false);
  assert.deepEqual(bookingRecords(env), before);
  const closedState = structuredClone([...env.records]);
  assert.equal((await env.service.setDatesClosed(['2026-10-20', '2026-10-22'], true)).changed, false);
  assert.deepEqual([...env.records], closedState);
  assert.equal((await env.service.setDatesClosed(['2026-10-20'], false)).changed, true);
  assert.equal((await env.service.getDayAvailability('2026-10-20')).closed, false);
  assert.equal((await env.service.getDayAvailability('2026-10-22')).closed, true);
  assert.deepEqual(bookingRecords(env), before);
  const reopenedState = structuredClone([...env.records]);
  assert.equal((await env.service.setDatesClosed(['2026-10-20'], false)).changed, false);
  assert.deepEqual([...env.records], reopenedState);
  await env.bookings.createBookingRequest(request({ startTime: '15:00', endTime: '16:00' }));
});

test('existing closed days still block visitors and can be reopened manually', async () => {
  const env = setup();
  env.records.set('dayAvailability/2026-10-20', { date: '2026-10-20', closed: true, revision: 7, privateAudit: 'historical detail' });
  await assert.rejects(env.bookings.createBookingRequest(request()), { code: 'closed' });
  await env.service.setDatesClosed(['2026-10-20'], false);
  await env.bookings.createBookingRequest(request());
});

test('direct visitor creation is refused on a closed date without a form precheck', async () => {
  const env = setup(); await env.service.setDatesClosed(['2026-10-20'], true);
  await assert.rejects(env.bookings.createBookingRequest(request()), { code: 'closed' });
  assert.equal(bookingRecords(env).length, 0);
  await env.bookings.createBookingRequest(request({ date: '2026-10-21' }));
  assert.equal(await env.bookings.isRangeAvailable('2026-10-20', '01:00', '02:00'), false);
});

test('occupied dates include overnight time but exclude a midnight end', async () => {
  assert.deepEqual(closure.occupiedDates(request({ startTime: '23:30', endTime: '00:30' })), ['2026-10-20', '2026-10-21']);
  assert.deepEqual(closure.occupiedDates(request({ startTime: '23:30', endTime: '00:00' })), ['2026-10-20']);
  const env = setup(); await env.service.setDatesClosed(['2026-10-21'], true);
  await assert.rejects(env.bookings.createBookingRequest(request({ startTime: '23:30', endTime: '00:30' })), { code: 'closed' });
  await env.bookings.createBookingRequest(request({ startTime: '23:30', endTime: '00:00' }));
});

test('existing pending reservations remain approvable; new time changes cannot bypass closure', async () => {
  const env = setup(); const booking = await env.bookings.createBookingRequest(request());
  assert.equal((await env.service.setDatesClosed(['2026-10-20'], true)).existingBookingCount, 1);
  assert.equal(env.records.get(`bookings/${booking.id}`).status, 'pending');
  assert.equal((await env.bookings.respondToBookingByToken(booking.id, booking.approveToken, 'approve')).ok, true);
  assert.equal(env.records.get(`bookings/${booking.id}`).status, 'approved');
  const result = await env.bookings.updateBookingTimeByToken(booking.id, booking.titleToken, '13:00', '15:00');
  assert.equal(result.ok, false); assert.equal(result.reason, 'closed');
  assert.equal(env.records.get(`bookings/${booking.id}`).endTime, '14:00');
  await env.bookings.setBookingStatus(booking.id, 'cancelled');
  await assert.rejects(env.bookings.setBookingStatus(booking.id, 'approved'), { code: 'closed' });
});

test('closed next date refuses overnight resize but permits midnight end', async () => {
  const env = setup(); const booking = await env.bookings.createBookingRequest(request({ startTime: '22:00', endTime: '23:00' }));
  await env.bookings.setBookingStatus(booking.id, 'approved');
  await env.service.setDatesClosed(['2026-10-21'], true);
  assert.equal((await env.bookings.updateBookingTimeByToken(booking.id, booking.titleToken, '22:00', '00:30')).reason, 'closed');
  assert.equal((await env.bookings.updateBookingTimeByToken(booking.id, booking.titleToken, '22:00', '00:00')).ok, true);
});

test('new visitor starts reject old dates, elapsed times and starts beyond 365 days at write time', async () => {
  const env = setup();
  env.setTime('2026-10-20T13:01:00+09:00');
  for (const date of ['2026-10-19', '2026-10-20', '2027-10-21']) {
    await assert.rejects(env.bookings.createBookingRequest(request({ date })), { code: 'expired' });
  }
  assert.equal(bookingRecords(env).length, 0);
  await env.bookings.createBookingRequest(request({ startTime: '13:30' }));
  await env.bookings.createBookingRequest(request({ date: '2027-10-20' }));
  assert.equal(bookingRecords(env).length, 2);
});

test('overnight extensions keep the original start and cannot revive finished visits', async () => {
  const env = setup();
  const booking = await env.bookings.createBookingRequest(request({ startTime: '23:00', endTime: '01:00' }));
  const change = (start, end) => env.bookings.updateBookingTimeByToken(booking.id, booking.titleToken, start, end);
  await env.bookings.setBookingStatus(booking.id, 'approved');
  env.setTime('2026-10-21T00:15:00+09:00');
  assert.equal((await change('22:30', '01:30')).reason, 'expired');
  assert.equal((await change('23:00', '00:00')).reason, 'expired');
  assert.equal((await change('23:00', '01:30')).ok, true);
  await env.bookings.setBookingStatus(booking.id, 'approved');
  env.setTime('2026-10-21T01:30:00+09:00');
  assert.equal((await change('23:00', '02:00')).reason, 'expired');
  assert.equal((await env.bookings.getBooking(booking.id)).status, 'approved');
});

test('time changes distinguish an occupied slot from a full-day closure', async () => {
  const env = setup();
  const booking = await env.bookings.createBookingRequest(request());
  await env.bookings.setBookingStatus(booking.id, 'approved');
  await env.bookings.createBookingRequest(request({ startTime: '14:30', endTime: '15:00' }));
  const buffered = await env.bookings.updateBookingTimeByToken(booking.id, booking.titleToken, '13:00', '14:30');
  assert.equal(buffered.reason, 'travel');
  const result = await env.bookings.updateBookingTimeByToken(booking.id, booking.titleToken, '13:00', '15:00');
  assert.equal(result.reason, 'taken');
  assert.equal((await env.bookings.getBooking(booking.id)).status, 'approved');
});

test('booking transaction retries and refuses when date closes between guard read and write', async () => {
  const env = setup(); let injected = false;
  env.db.beforeCommit = writes => {
    if (!injected && writes.some(write => write.ref.path.startsWith('bookings/'))) {
      injected = true; env.records.set('dayAvailability/2026-10-20', { date: '2026-10-20', closed: true, revision: 1 });
    }
  };
  await assert.rejects(env.bookings.createBookingRequest(request()), { code: 'closed' });
  assert.equal(env.attempts, 2); assert.equal(bookingRecords(env).length, 0);
});

test('manual closure retries around visitor write and counts the preserved booking', async () => {
  const env = setup(); let injected = false;
  env.db.beforeCommit = writes => {
    if (!injected && writes.some(write => write.ref.path === 'dayAvailability/2026-10-20')) {
      injected = true;
      env.records.set('dayAvailability/2026-10-20', { date: '2026-10-20', closed: false, revision: 1 });
      env.records.set('bookings/racing_booking', { ...request(), status: 'pending', source: 'visitor' });
    }
  };
  const result = await env.service.setDatesClosed(['2026-10-20'], true);
  assert.equal(env.attempts, 2); assert.equal(result.existingBookingCount, 1);
  assert.equal(env.records.get('bookings/racing_booking').status, 'pending');
  assert.equal(env.records.get('dayAvailability/2026-10-20').closed, true);
});

test('two concurrent visitor requests cannot claim overlapping ranges', async () => {
  const env = setup(); const results = await Promise.allSettled([env.bookings.createBookingRequest(request()), env.bookings.createBookingRequest(request())]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.find(result => result.status === 'rejected').reason.code, 'taken');
});

test('invalid dates or state reject the entire manual operation without writes', async () => {
  const env = setup();
  for (const dates of [['2026-10-20', '2026-02-30'], ['2026-13-01'], ['../bad']]) await assert.rejects(env.service.setDatesClosed(dates, true), { code: 'invalid_date' });
  for (const dates of [[], ['2026-10-14'], ['2027-10-16'], Array(32).fill('2026-10-20')]) await assert.rejects(env.service.setDatesClosed(dates, true), { code: 'invalid_dates' });
  for (const state of ['true', 1, null, undefined]) await assert.rejects(env.service.setDatesClosed(['2026-10-20'], state));
  assert.deepEqual([...env.records], []);
});

test('manual date boundary uses Japan time and permits the final supported day', async () => {
  const env = setup();
  const atMidnight = closure.createClosureService({ db: env.db, ownerEmail: 'owner@example.test', clock: () => '2026-10-15T15:00:00Z' });
  await assert.rejects(atMidnight.setDatesClosed(['2026-10-15'], true), { code: 'invalid_dates' });
  await atMidnight.setDatesClosed(['2026-10-16', '2027-10-16'], true);
  assert.equal((await atMidnight.getDayAvailability('2027-10-16')).closed, true);
});

test('closure counts active overnight bookings and changes no bookings', async () => {
  const env = setup();
  env.records.set('bookings/overnight', { ...request({ date: '2026-10-19', startTime: '23:30', endTime: '00:30' }), status: 'approved' });
  env.records.set('bookings/midnight', { ...request({ date: '2026-10-19', startTime: '22:00', endTime: '00:00' }), status: 'pending' });
  env.records.set('bookings/cancelled', { ...request(), status: 'cancelled' });
  const before = structuredClone(bookingRecords(env));
  assert.equal((await env.service.setDatesClosed(['2026-10-20'], true)).existingBookingCount, 1);
  assert.deepEqual(bookingRecords(env), before);
});

test('public availability exposes only date and closed status; closed list respects range', async () => {
  const env = setup();
  env.records.set('dayAvailability/2026-10-20', { date: '2026-10-20', closed: true, privateAudit: 'owner detail', revision: 3 });
  env.records.set('dayAvailability/2026-10-22', { date: '2026-10-22', closed: true });
  assert.deepEqual(await closure.getDayAvailabilityRange(env.db, '2026-10-19', '2026-10-21'), [
    { date: '2026-10-19', closed: false }, { date: '2026-10-20', closed: true }, { date: '2026-10-21', closed: false },
  ]);
  assert.deepEqual(await env.service.listClosedDays('2026-10-19', '2026-10-21'), [{ date: '2026-10-20', closed: true }]);
});

test('multiple whole-day events and manual closure keep their independent effects', async () => {
  const env = setup();
  const date = '2026-10-20';
  const visitor = await env.bookings.createBookingRequest(request());
  const event = await env.bookings.createOwnerBlock({ date, startTime: '10:00', endTime: '11:00', label: 'A', blocksWholeDay: true });
  const other = await env.bookings.createOwnerBlock({ date, startTime: '15:00', endTime: '16:00', label: 'B', blocksWholeDay: true });
  await assert.rejects(env.bookings.createBookingRequest(request({ startTime: '18:00', endTime: '19:00' })), { code: 'closed' });

  assert.equal((await env.bookings.respondToBookingByToken(visitor.id, visitor.approveToken, 'approve')).ok, true);
  assert.equal((await env.bookings.updateBookingTimeByToken(visitor.id, visitor.titleToken, '13:00', '15:00')).ok, false);
  await env.service.setDatesClosed([date], true);
  await env.bookings.setOwnerWholeDayBlock(event.id, false);
  await env.service.setDatesClosed([date], false);
  assert.equal((await env.service.getDayAvailability(date)).closed, true);

  await env.bookings.setBookingStatus(other.id, 'cancelled');
  assert.equal((await env.service.getDayAvailability(date)).closed, false);
  assert.equal(env.records.get(`bookings/${visitor.id}`).status, 'approved');
  await assert.rejects(env.bookings.setOwnerWholeDayBlock(visitor.id, true));
  await env.bookings.createBookingRequest(request({ startTime: '18:00', endTime: '19:00' }));
});

test('a whole-day event closes days it occupies including overnight carryover', async () => {
  const env = setup();
  await env.bookings.createOwnerBlock({ date: '2026-10-19', startTime: '22:00', endTime: '02:00', label: 'Overnight', blocksWholeDay: true });
  await env.bookings.createOwnerBlock({ date: '2026-10-21', startTime: '22:00', endTime: '00:00', label: 'Midnight', blocksWholeDay: true });
  assert.deepEqual(await env.service.getDayAvailabilityRange('2026-10-19', '2026-10-22'), [
    { date: '2026-10-19', closed: true },
    { date: '2026-10-20', closed: true },
    { date: '2026-10-21', closed: true },
    { date: '2026-10-22', closed: false },
  ]);
  await assert.rejects(env.bookings.createBookingRequest(request({ startTime: '09:00', endTime: '10:00' })), { code: 'closed' });
  await env.bookings.createBookingRequest(request({ date: '2026-10-22', startTime: '09:00', endTime: '10:00' }));
});

test('travel buffer defaults to 10, persists integer minutes from 0 through 120, and never edits bookings', async () => {
  const env = setup();
  assert.equal(await closure.getTravelBufferMinutes(env.db), 10);
  const booking = await env.bookings.createBookingRequest(request());
  const before = structuredClone(bookingRecords(env));
  for (const invalid of [-1, 121, 0.5, NaN, Infinity, '10', null, true]) {
    await assert.rejects(env.service.setTravelBufferMinutes(invalid), { code: 'invalid_buffer' });
  }
  for (const minutes of [120, 7, 0]) {
    await env.service.setTravelBufferMinutes(minutes);
    assert.equal(await closure.getTravelBufferMinutes(env.db), minutes);
    assert.deepEqual(bookingRecords(env), before);
  }
  await env.bookings.createBookingRequest(request({ startTime: '14:00', endTime: '14:30' }));
  await env.service.setTravelBufferMinutes(120);
  assert.equal((await env.bookings.respondToBookingByToken(booking.id, booking.approveToken, 'approve')).ok, true);
});

test('a single buffer applies to both sides of owner, synced and pending plans, with exact equality allowed', async () => {
  for (const source of [
    { source: 'visitor', status: 'pending' },
    { source: 'owner', status: 'approved' },
    { source: 'owner', status: 'approved', syncProvider: 'google' },
    { source: 'owner', status: 'approved', syncProvider: 'jobcan' },
  ]) {
    const env = setup();
    const date = '2026-10-20';
    env.records.set('bookings/other', { ...source, date, startTime: '12:10', endTime: '12:50' });
    const available = (start, end) => env.bookings.isRangeAvailable(date, start, end);
    assert.equal(await available('11:00', '12:00'), true);
    assert.equal(await available('13:00', '14:00'), true);
    await env.service.setTravelBufferMinutes(11);
    assert.equal(await available('11:00', '12:00'), false);
    assert.equal(await available('13:00', '14:00'), false);
    await assert.rejects(env.bookings.createBookingRequest(request({ startTime: '11:00', endTime: '12:00' })), { code: 'travel' });
    await assert.rejects(env.bookings.createBookingRequest(request()), { code: 'travel' });
    await env.service.setTravelBufferMinutes(10);
    await env.bookings.createBookingRequest(request({ startTime: '11:00', endTime: '12:00' }));
    await env.bookings.createBookingRequest(request());
  }
});

test('travel checks include distant overnight carryover and a shift just beyond the following midnight', async () => {
  const env = setup();
  const date = '2026-10-20';
  await env.service.setTravelBufferMinutes(120);
  await env.bookings.createOwnerBlock({ date: '2026-10-18', startTime: '23:30', endTime: '23:00', label: 'late' });
  await env.bookings.createOwnerBlock({ date: '2026-10-22', startTime: '00:30', endTime: '01:00', label: 'early' });
  const plan = await env.bookings.getVisitorDayPlan(date);
  assert.equal(plan.starts[0], '01:00');
  assert.equal(plan.maxMinutes['23:30'], 23 * 60);
  await assert.rejects(env.bookings.createBookingRequest(request({ startTime: '00:30', endTime: '01:00' })), { code: 'travel' });
  await assert.rejects(env.bookings.createBookingRequest(request({ startTime: '23:30', endTime: '23:00' })), { code: 'travel' });
  await env.bookings.createBookingRequest(request({ startTime: '01:00', endTime: '01:30' }));
  await env.bookings.createBookingRequest(request({ startTime: '23:30', endTime: '22:30' }));
});

test('midnight buffers account for adjacent visits without extending untimed or manual closures', async () => {
  const env = setup();
  const date = '2026-10-20';
  await env.bookings.createOwnerBlock({ date: '2026-10-19', startTime: '', endTime: '', blocksWholeDay: true, label: 'untimed' });
  await env.service.setDatesClosed(['2026-10-21'], true);
  await env.bookings.createBookingRequest(request({ startTime: '00:00', endTime: '01:00' }));
  const plan = await env.bookings.getVisitorDayPlan(date);
  assert.equal(plan.maxMinutes['23:30'], 30);
  await env.bookings.createBookingRequest(request({ startTime: '23:30', endTime: '00:00' }));
  assert.equal(env.records.get('dayAvailability/2026-10-21').closed, true);
  await env.service.setDatesClosed(['2026-10-21'], false);
  const tomorrow = await env.bookings.getVisitorDayPlan('2026-10-21');
  assert.equal(tomorrow.starts[0], '00:30');
  assert.equal(tomorrow.visible.length, 0);
  await assert.rejects(env.bookings.createBookingRequest(request({ date: '2026-10-21', startTime: '00:00', endTime: '00:30' })), { code: 'travel' });
});

test('only visitor requests and changes use the buffer; owner entries and cancelled visits do not reserve travel', async () => {
  const env = setup();
  const date = '2026-10-20';
  const visit = await env.bookings.createBookingRequest(request());
  await env.bookings.createOwnerBlock({ date, startTime: '14:00', endTime: '15:00', label: 'owner' });
  await env.bookings.setBookingStatus(visit.id, 'cancelled');
  const plan = await env.bookings.getVisitorDayPlan(date);
  assert.ok(plan.starts.includes('13:00'));
  assert.equal(plan.maxMinutes['13:00'], 30);
  assert.equal(plan.starts.includes('13:30'), false);
  assert.equal(plan.starts.includes('15:00'), false);
  await env.bookings.createBookingRequest(request({ endTime: '13:30' }));
});

test('a changed buffer during reservation creation forces a retry before any booking is committed', async () => {
  const env = setup();
  await env.service.setTravelBufferMinutes(0);
  await env.bookings.createOwnerBlock({ date: '2026-10-20', startTime: '14:00', endTime: '15:00', label: 'owner' });
  const before = structuredClone(bookingRecords(env));
  const attempts = env.attempts;
  env.db.beforeCommit = writes => {
    if (!writes.some(write => write.ref.path.startsWith('bookings/'))) return;
    env.db.beforeCommit = null;
    env.records.set('bookingSettings/travel', { minutes: 10 });
  };
  await assert.rejects(env.bookings.createBookingRequest(request()), { code: 'travel' });
  assert.equal(env.attempts, attempts + 2);
  assert.deepEqual(bookingRecords(env), before);
});
