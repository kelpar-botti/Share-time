import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const loadedModule = { exports: {} };
const output = ts.transpileModule(readFileSync(new URL('../src/lib/date.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
vm.runInNewContext(`(function(module,exports) { ${output}\n})`, { Date })(loadedModule, loadedModule.exports);
const { isValidDateString, isValidMonthString, isValidTimeString, visitorStartTimes, formatTimeRange, formatDuration } = loadedModule.exports;

test('calendar date validator rejects impossible days and accepts actual leap years', () => {
  for (const value of [undefined, null, '', '2026-2-01', '2026-02-30', '2026-02-29', '2100-02-29', '2026-04-31', '2026-00-01', '2026-13-01', '2026-10-00', '0001-01-01']) assert.equal(isValidDateString(value), false, String(value));
  for (const value of ['2026-10-15', '2026-04-30', '2028-02-29', '2000-02-29', '1999-12-31']) assert.equal(isValidDateString(value), true, value);
});

test('month validator rejects malformed and out of range month URL values', () => {
  for (const value of [undefined, null, '', '2026-1', '2026-00', '2026-13', '2026-10-15', '0001-01']) assert.equal(isValidMonthString(value), false, String(value));
  for (const value of ['2026-01', '2026-12', '1999-12']) assert.equal(isValidMonthString(value), true, value);
});

test('visitor start times cross the year boundary at Japan midnight', () => {
  const before = Date.parse('2026-12-31T14:59:00Z');
  const midnight = Date.parse('2026-12-31T15:00:00Z');
  assert.equal(visitorStartTimes('2026-12-31', before).length, 0);
  assert.equal(visitorStartTimes('2027-01-01', midnight)[0], '00:00');
  assert.equal(visitorStartTimes('2027-01-01', midnight + 60000)[0], '00:30');
  assert.equal(visitorStartTimes('2027-01-01', midnight + 30 * 60000)[0], '00:30');
});

test('visitor times show midnight as next day and durations in hours and minutes', () => {
  assert.equal(isValidTimeString('24:00'), false);
  assert.equal(isValidTimeString('12:60'), false);
  assert.equal(isValidTimeString('23:59'), true);
  assert.equal(formatTimeRange('23:30', '00:00'), '23:30〜翌日 00:00');
  assert.equal(formatDuration('23:30', '00:00'), '30分');
  assert.equal(formatDuration('23:30', '01:00'), '1時間30分');
  assert.equal(formatTimeRange('09:30', '10:30'), '09:30〜10:30');
  assert.equal(formatDuration('09:30', '10:30'), '1時間');
});

test('request, change and decision messages label overnight ranges without sending mail', async () => {
  const mail = { exports: {} };
  const messages = [];
  const imports = id => {
    if (id === 'server-only') return {};
    if (id === './date') return loadedModule.exports;
    if (id === 'nodemailer') return { createTransport: () => ({ sendMail: async message => messages.push(message) }) };
    throw new Error('Unexpected import ' + id);
  };
  const js = ts.transpileModule(readFileSync(new URL('../src/lib/mailer.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(`(function(require,module,exports) { ${js}\n})`, {
    process: { env: { ADMIN_EMAIL: 'admin@example.test', GMAIL_USER: 'sender@example.test', GMAIL_APP_PASSWORD: 'fake' } },
  })(imports, mail, mail.exports);
  const booking = { id: 'test', date: '2026-12-31', startTime: '23:00', endTime: '00:30', email: 'guest@example.test', name: 'Guest', message: 'test' };
  await mail.exports.sendBookingRequestEmail(booking);
  await mail.exports.sendBookingChangeRequestEmail(booking, formatTimeRange('23:00', '00:00'));
  await mail.exports.sendBookingDecisionEmail(booking, 'approved');
  assert.equal(messages.length, 3);
  for (const message of messages) {
    assert.match(message.text, /2026-12-31 23:00〜翌日 00:30/);
    if (message.html) assert.match(message.html, /2026-12-31 23:00〜翌日 00:30/);
  }
  assert.match(messages[1].text, /変更前: 2026-12-31 23:00〜翌日 00:00/);
});
