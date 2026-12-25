import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const api = {};
const output = ts.transpileModule(readFileSync(new URL('../src/lib/free-window.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
vm.runInNewContext(output, { exports: api, Date });

const today = '2026-12-31';
const tomorrow = '2027-01-01';
const jst = (time, date = today) => Date.parse(`${date}T${time}+09:00`);
const block = (startTime, endTime, date = today) => ({ date, startTime, endTime });
const calculate = (plans, now, buffer = 0, horizon = today) =>
  ({ ...api.freeWindow(plans, now, buffer, horizon) });

test('uses the nearest event, original index, whole minutes and preparation buffer', () => {
  const plans = Object.freeze([block('21:00', '22:00'), block('09:00', '10:00'), block('05:00', '07:00')]);
  assert.deepEqual(calculate(plans, Date.parse('2026-12-30T23:19:15Z'), 15), {
    state: 'free', until: jst('09:00'), freeMinutes: 25, nextIndex: 1,
  });
  assert.equal(calculate(plans, jst('08:55'), 15).freeMinutes, 0);
  assert.equal(calculate(plans, jst('08:55'), -10).freeMinutes, 5);
});

test('a plan is active from the start until just before its end', () => {
  const plans = [block('09:00', '10:00')];
  assert.equal(calculate(plans, jst('08:59:59')).state, 'free');
  assert.deepEqual(calculate(plans, jst('09:00')), {
    state: 'busy', until: jst('10:00'), freeMinutes: 0, nextIndex: 0,
  });
  assert.equal(calculate(plans, jst('10:00')).state, 'free');
});

test('overlapping, nested and adjacent plans merge up to the first gap', () => {
  const plans = [
    block('12:00', '13:00'), block('10:00', '12:00'), block('10:30', '11:00'),
    block('08:00', '10:15'), block('13:01', '15:00'),
  ];
  assert.deepEqual(calculate(plans, jst('09:00')), {
    state: 'busy', until: jst('13:00'), freeMinutes: 0, nextIndex: 0,
  });
});

test('previous-night carryover merges across New Year but an end at midnight releases the day', () => {
  const overnight = block('23:30', '01:00');
  const plans = [overnight, block('01:00', '02:30', tomorrow)];
  assert.deepEqual(calculate(plans, jst('00:10', tomorrow), 20, tomorrow), {
    state: 'busy', until: jst('02:30', tomorrow), freeMinutes: 0, nextIndex: 1,
  });
  assert.equal(calculate([overnight], jst('23:50')).until, jst('01:00', tomorrow));
  assert.equal(calculate([block('23:00', '00:00')], jst('00:00', tomorrow), 0, tomorrow).state, 'free');
  assert.equal(calculate([block('00:00', '00:00')], jst('15:00')).state, 'busy');
});

test('untimed plans prevent assuming free time even if another plan is in progress', () => {
  const untimed = { ...block('', '', tomorrow), timeUnspecified: true };
  const plans = [block('11:00', '12:00', tomorrow), untimed];
  assert.deepEqual(calculate(plans, jst('23:30'), 10, tomorrow), {
    state: 'free', until: jst('00:00', tomorrow), freeMinutes: 20, nextIndex: 1,
  });
  assert.deepEqual(calculate(plans, jst('11:30', tomorrow), 10, tomorrow), {
    state: 'unspecified', until: jst('00:00', '2027-01-02'), freeMinutes: 0, nextIndex: 1,
  });
});

test('free time is capped at local midnight after the last fetched day and expires there', () => {
  const limit = jst('00:00', tomorrow);
  for (const plans of [[], [block('01:00', '02:00', tomorrow)]]) {
    assert.deepEqual(calculate(plans, jst('23:20'), 5), {
      state: 'free', until: limit, freeMinutes: 35, nextIndex: null,
    });
  }
  assert.deepEqual(calculate([], limit), {
    state: 'unspecified', until: limit, freeMinutes: 0, nextIndex: null,
  });
});
