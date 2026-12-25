import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function load(name, imports = {}) {
  const api = {};
  const source = readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  vm.runInNewContext(outputText, { exports: api, Date, require: path => imports[path] });
  return api;
}
const { weeklyReport } = load('weekly-report', { './date': load('date') });
const today = '2026-12-31';
const tomorrow = '2027-01-01';
const block = (startTime, endTime, date = today) => ({ date, startTime, endTime });
const report = (blocks, options = {}) => weeklyReport({
  today, blocks, nowMs: Date.parse('2026-12-31T00:00:00+09:00'), bufferMinutes: 10, ...options,
});
const gaps = day => Array.from(day.gaps, g => [g.start, g.end]);

test('seven JST days exclude sleep and elapsed minutes, crossing the year boundary', () => {
  const result = report([], { nowMs: Date.parse('2026-12-31T03:10:01Z') });
  assert.equal(result.days.length, 7);
  assert.equal(result.days[6].date, '2027-01-06');
  assert.deepEqual(gaps(result.days[0]), [[731, 1380]]);
  assert.equal(result.totalMinutes, 649 + 6 * 840);
  assert.equal(result.slots, 25 + 6 * 33);
  assert.equal(result.next.start, 731);
  assert.equal(result.longest.date, tomorrow);
  assert.equal(result.longest.minutes, 840);
});

test('unsorted, nested and overlapping bookings and travel count only once', () => {
  const plans = Object.freeze([
    block('11:15', '12:00'), block('10:15', '10:30'), block('10:00', '11:00'), block('12:00', '12:30'),
  ]);
  const day = report(plans).days[0];
  assert.deepEqual(gaps(day), [[540, 590], [760, 1380]]);
  assert.equal(day.minutes, 670);
  assert.equal(day.slots, 26);
  assert.deepEqual(gaps(report(plans, { bufferMinutes: 0 }).days[0]), [[540, 600], [660, 675], [750, 1380]]);
});

test('overnight carryovers, midnight ends and the following week affect the correct edge only', () => {
  const result = report([
    block('23:30', '00:30', '2026-12-30'),
    block('22:00', '00:00'),
    block('00:05', '02:00', '2027-01-07'),
  ], { startMinute: 0, endMinute: 1440 });
  assert.deepEqual(gaps(result.days[0]), [[40, 1310]]);
  assert.deepEqual(gaps(result.days[1]), [[10, 1440]]);
  assert.deepEqual(gaps(result.days[6]), [[0, 1435]]);
});

test('date-only closures apply for their day only without inventing travel on adjoining days', () => {
  const result = report([{ ...block('', '', tomorrow), timeUnspecified: true }], { startMinute: 0, endMinute: 1440 });
  assert.equal(result.days[1].closed, true);
  assert.equal(result.days[1].slots, 0);
  assert.deepEqual(gaps(result.days[1]), []);
  assert.deepEqual(gaps(result.days[0]), [[0, 1440]]);
  assert.deepEqual(gaps(result.days[2]), [[0, 1440]]);
  assert.equal(result.totalMinutes, 6 * 1440);
});

test('short gaps never combine into a focus slot, and the next slot skips them', () => {
  const result = report([block('09:20', '09:40')], { startMinute: 540, endMinute: 600, bufferMinutes: 0 });
  assert.equal(result.days[0].minutes, 40);
  assert.equal(result.days[0].slots, 0);
  assert.equal(result.slots, 12);
  assert.equal(result.next.date, tomorrow);
  assert.equal(result.longest.minutes, 60);
});

test('an expired reporting period or a fully occupied week has no suggested slot', () => {
  const plans = Array.from({ length: 7 }, (_, n) => block('00:00', '00:00', n ? `2027-01-0${n}` : today));
  for (const result of [report(plans), report([], { nowMs: Date.parse('2027-01-07T00:00:00+09:00') })]) {
    assert.equal(result.next, null);
    assert.equal(result.longest, null);
    assert.equal(result.totalMinutes, 0);
  }
  assert.throws(() => report([], { startMinute: 1200, endMinute: 900 }), /集計時間/);
});
