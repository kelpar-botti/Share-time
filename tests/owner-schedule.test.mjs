import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as closure from "../src/lib/day-availability/closure.mjs";

// Run the actual data functions, server actions and public pages against an
// isolated in-memory Firestore substitute. Never connect to the real database.
function setup() {
  class TestDate extends Date {
    static now() { return Date.parse("2026-10-01T09:05:00+09:00"); }
  }
  const records = new Map();
  const cache = new Map();
  const revalidated = [];
  let signedIn = true;
  let sequence = 0;
  const auxiliaryRecords = new Map();
  const table = collection => collection === "bookings" ? records : auxiliaryRecords;
  const key = (collection, id) => collection === "bookings" ? id : `${collection}/${id}`;
  const snapshot = (collection, id) => ({ id, exists: table(collection).has(key(collection, id)), data: () => table(collection).get(key(collection, id)) });
  const doc = (collection, id = `test-${++sequence}`) => ({
    id,
    get: async () => snapshot(collection, id),
    set: async value => table(collection).set(key(collection, id), { ...value }),
    update: async value => table(collection).set(key(collection, id), { ...table(collection).get(key(collection, id)), ...value }),
  });
  const query = (collection, filters = []) => ({
    doc: id => doc(collection, id),
    where: (field, operator, value) => query(collection, [...filters, [field, operator, value]]),
    get: async () => ({ docs: [...table(collection).keys()].filter(recordKey => collection === "bookings" || recordKey.startsWith(`${collection}/`)).map(recordKey => collection === "bookings" ? recordKey : recordKey.slice(collection.length + 1)).filter(id => filters.every(([field, operator, value]) => {
      const actual = table(collection).get(key(collection, id))[field];
      return operator === "==" ? actual === value : operator === ">=" ? actual >= value : actual <= value;
    })).map(id => snapshot(collection, id)) }),
  });
  const db = {
    getAll: (...refs) => Promise.all(refs.map(ref => ref.get())),
    collection: name => query(name),
    runTransaction: async callback => {
      const changes = [];
      const result = await callback({ get: ref => ref.get(), update: (ref, value) => changes.push([ref, value, "update"]), set: (ref, value) => changes.push([ref, value, "set"]) });
      for (const [ref, value, method] of changes) await ref[method](value);
      return result;
    },
  };
  const stubs = {
    "server-only": {},
    "@/auth": { auth: async () => signedIn ? { user: { email: "admin@example.test" } } : null },
    "next/navigation": { redirect: url => { throw new Error(`REDIRECT:${url}`); }, useRouter: () => ({ refresh() {} }) },
    "next/cache": { revalidatePath: value => revalidated.push(value) },
    "next/link": ({ children, ...props }) => React.createElement("a", props, children),
  };
  const nodeRequire = createRequire(import.meta.url);
  const root = fileURLToPath(new URL("../", import.meta.url));
  function load(filename) {
    if (cache.has(filename)) return cache.get(filename).exports;
    if (filename.endsWith("firebase-admin.ts")) return { getDb: () => db };
    if (filename.endsWith("mailer.ts")) throw new Error("Owner schedules must not send email");
    const loadedModule = { exports: {} };
    cache.set(filename, loadedModule);
    const output = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      fileName: filename,
    }).outputText;
    const imports = id => {
      if (id in stubs) return stubs[id];
      if (id.endsWith("/day-availability/closure.mjs")) return closure;
      if (id.endsWith("/mailer") || id === "./mailer") return new Proxy({}, { get: () => async () => { throw new Error("Unexpected email"); } });
      if (id.startsWith(".") || id.startsWith("@/")) {
        const base = id.startsWith("@/") ? path.join(root, "src", id.slice(2)) : path.resolve(path.dirname(filename), id);
        if (id.endsWith("/availability/actions")) return load(base + ".ts");
        return load(base + (base.includes(`${path.sep}app${path.sep}`) || base.includes(`${path.sep}components${path.sep}`) ? ".tsx" : ".ts"));
      }
      return nodeRequire(id);
    };
    vm.runInNewContext(`(function(require, module, exports) { ${output}\n})`, {
      Date: TestDate, FormData, console, process: { env: { ADMIN_EMAIL: "admin@example.test" } },
    }, { filename })(imports, loadedModule, loadedModule.exports);
    return loadedModule.exports;
  }
  return {
    records, revalidated,
    bookings: load(path.join(root, "src/lib/bookings.ts")),
    actions: load(path.join(root, "src/lib/actions.ts")),
    availabilityActions: load(path.join(root, "src/app/admin/(protected)/availability/actions.ts")),
    renderAvailability: async () => renderToStaticMarkup(await load(path.join(root, "src/app/admin/(protected)/availability/page.tsx")).default()),
    date: load(path.join(root, "src/lib/date.ts")),
    renderDashboard: async () => renderToStaticMarkup(await load(path.join(root, "src/app/admin/(protected)/page.tsx")).default()),
    renderDay: async date => renderToStaticMarkup(await load(path.join(root, "src/app/day/page.tsx")).default({ searchParams: Promise.resolve({ date }) })),
    renderBook: async (date, options) => renderToStaticMarkup(await load(path.join(root, "src/app/book/page.tsx")).default({ searchParams: Promise.resolve({ date, ...options }) })),
    renderDone: async options => renderToStaticMarkup(await load(path.join(root, "src/app/book/done/page.tsx")).default({ searchParams: Promise.resolve(options) })),
    renderManage: async (id, token, timeError) => renderToStaticMarkup(await load(path.join(root, "src/app/title/[id]/page.tsx")).default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({ token, timeError }) })),
    renderMonth: async (month, limitToBookingWindow = true) => renderToStaticMarkup(await load(path.join(root, "src/components/MonthDensityCalendar.tsx")).default({ month, limitToBookingWindow })),
    renderSchedule: async () => renderToStaticMarkup(await load(path.join(root, "src/app/admin/(protected)/schedule/page.tsx")).default({ searchParams: Promise.resolve({}) })),
    signOut: () => { signedIn = false; },
  };
}

test("the private dashboard displays the usable gap and collisions without double-counting public hours", async () => {
  const env = setup();
  function add(id, date, startTime, endTime) {
    env.records.set(id, { date, startTime, endTime, source: 'owner', status: 'approved', title: 'private-' + id, approveToken: 'do-not-show' });
  }
  add('work', '2026-10-01', '09:50', '18:50');
  add('practice', '2026-10-01', '12:10', '13:00');
  add('lesson', '2026-10-01', '14:00', '14:50');
  add('next', '2026-10-01', '18:50', '19:20');
  const html = await env.renderDashboard();
  assert.match(html, /今から何ができる/);
  assert.match(html, /Cubase · 25分/);
  assert.match(html, /09:35/);
  assert.match(html, /予定が重なっています（2件）/);
  assert.match(html, /private-practice/);
  assert.doesNotMatch(html, /do-not-show/);
  const month = await env.renderMonth('2026-10');
  assert.match(month, /予定あり（約9.5時間）/);
  assert.doesNotMatch(month, /private-|今から何ができる|do-not-show/);
  env.signOut();
  await assert.rejects(env.renderDashboard(), /REDIRECT:\/admin\/login/);
});

test("day occupancy merges overlapping carryovers and ignores an exact midnight end", () => {
  const env = setup();
  const { minutesByDate, conflicts } = env.bookings.calendarOccupancy([
    { date: "2026-09-30", startTime: "23:30", endTime: "01:00" },
    { date: "2026-10-01", startTime: "00:10", endTime: "00:50" },
    { date: "2026-10-01", startTime: "00:30", endTime: "02:00" },
    { date: "2026-10-01", startTime: "23:00", endTime: "00:00" },
  ]);
  assert.equal(minutesByDate.get("2026-09-30"), 30);
  assert.equal(minutesByDate.get("2026-10-01"), 180);
  assert.equal(minutesByDate.has("2026-10-02"), false);
  assert.equal(conflicts.length, 2);
});

test("owner titles default to private; publishing and hiding control both public pages", async () => {
  const env = setup();
  const booking = await env.bookings.createOwnerBlock({ date: "2026-10-01", startTime: "10:00", endTime: "11:00", label: "PRIVATE_OWNER_TITLE" });
  assert.equal(booking.titlePublic, false);
  assert.doesNotMatch(await env.renderDay(booking.date), /PRIVATE_OWNER_TITLE/);
  assert.doesNotMatch(await env.renderBook(booking.date), /PRIVATE_OWNER_TITLE/);
  await env.actions.updateOwnerTitleVisibility(booking.id, true);
  assert.match(await env.renderDay(booking.date), /PRIVATE_OWNER_TITLE/);
  assert.match(await env.renderBook(booking.date), /PRIVATE_OWNER_TITLE/);
  await env.actions.updateOwnerTitleVisibility(booking.id, false);
  assert.doesNotMatch(await env.renderDay(booking.date), /PRIVATE_OWNER_TITLE/);
  assert.ok(env.revalidated.includes("/day"));
});

test("legacy labels stay private until the owner explicitly publishes them", async () => {
  const env = setup();
  env.records.set("legacy", { source: "owner", status: "approved", date: "2026-10-01", startTime: "10:00", endTime: "11:00", name: "LEGACY_PRIVATE", title: "" });
  assert.doesNotMatch(await env.renderDay("2026-10-01"), /LEGACY_PRIVATE/);
  await env.actions.updateOwnerTitleVisibility("legacy", true);
  assert.match(await env.renderDay("2026-10-01"), /LEGACY_PRIVATE/);
});

test("owner publication cannot change visitor consent, cancelled or missing schedules", async () => {
  const env = setup();
  for (const [id, data] of [["visitor", { source: "visitor", status: "approved" }], ["old-visitor", { status: "approved" }], ["cancelled", { source: "owner", status: "cancelled" }]]) {
    env.records.set(id, { ...data, title: "PRIVATE", titlePublicAllowed: false, titlePublic: false });
    await assert.rejects(env.actions.updateOwnerTitleVisibility(id, true));
    assert.equal(env.records.get(id).titlePublicAllowed, false);
  }
  await assert.rejects(env.actions.updateOwnerTitleVisibility("missing", true));
});

test("signed-out requests cannot publish an owner title", async () => {
  const env = setup();
  const booking = await env.bookings.createOwnerBlock({ date: "2026-10-01", startTime: "10:00", endTime: "11:00", label: "PRIVATE" });
  env.signOut();
  await assert.rejects(env.actions.updateOwnerTitleVisibility(booking.id, true), /管理者/);
  assert.equal(env.records.get(booking.id).titlePublic, false);
});

test("bulk registration carries publication choice to every selected date", async () => {
  for (const visible of [false, true]) {
    const env = setup();
    const date = env.date.addDays(env.date.todayInJapan(), 1);
    const form = new FormData();
    for (const [key, value] of Object.entries({ month: date.slice(0, 7), startTime: "22:00", endTime: "02:00", label: "OWNER_EVENT" })) form.set(key, value);
    if (visible) form.set("titlePublic", "on");
    form.append("dates", date);
    form.append("dates", env.date.addDays(date, 2));
    await assert.rejects(env.actions.createOwnerScheduleBlocks(form), /REDIRECT:.*created=2/);
    assert.equal(env.records.size, 2);
    for (const record of env.records.values()) assert.equal(record.titlePublic, visible);
    const nextDay = await env.renderDay(env.date.addDays(date, 1));
    assert.equal(nextDay.includes("OWNER_EVENT"), visible);
  }
});

test("public titles require a name and enforce the server-side length limit", async () => {
  for (const label of ["", " ", "x".repeat(101)]) {
    const env = setup();
    const form = new FormData();
    form.set("titlePublic", "on");
    form.set("label", label);
    await assert.rejects(env.actions.createOwnerScheduleBlocks(form), /error=title/);
    assert.equal(env.records.size, 0);
  }
});

test("an important owner event closes the public calendar and booking form, and can be unmarked", async () => {
  const env = setup();
  const date = env.date.addDays(env.date.todayInJapan(), 1);
  const form = new FormData();
  for (const [key, value] of Object.entries({
    month: date.slice(0, 7), startTime: "10:00", endTime: "11:00",
    label: "PRIVATE_IMPORTANT_EVENT", blocksWholeDay: "on", dates: date,
  })) form.set(key, value);

  await assert.rejects(env.actions.createOwnerScheduleBlocks(form), /REDIRECT:.*created=1/);
  const [id] = env.records.keys();
  assert.equal(env.records.get(id).blocksWholeDay, true);
  assert.match(await env.renderMonth(date.slice(0, 7)), new RegExp('href="/day\\?date=' + date + '"[^>]*aria-label="[^"]*終日受付停止'));
  const day = await env.renderDay(date);
  const book = await env.renderBook(date);
  assert.match(day, /終日受付停止/);
  assert.match(day, /10:00〜11:00/);
  assert.doesNotMatch(day, /PRIVATE_IMPORTANT_EVENT|この日の予約を申請する/);
  assert.match(book, /終日受付停止/);
  assert.doesNotMatch(book, /PRIVATE_IMPORTANT_EVENT|name="startTime"/);

  await env.actions.updateOwnerWholeDayBlock(id, false);
  assert.match(await env.renderBook(date), /name="startTime"/);
  await env.actions.updateOwnerWholeDayBlock(id, true);
  assert.match(await env.renderDay(date), /終日受付停止/);
  env.signOut();
  await assert.rejects(env.actions.updateOwnerWholeDayBlock(id, false), /管理者/);
  assert.equal(env.records.get(id).blocksWholeDay, true);
});

test("all-day owner events can omit both times and retain existing visits and timed schedules", async () => {
  const env = setup();
  const date = env.date.addDays(env.date.todayInJapan(), 1);
  const visitor = await env.bookings.createBookingRequest({
    date, startTime: "13:00", endTime: "14:00", name: "Guest", email: "",
    message: "meeting", title: "", titlePublicAllowed: false,
  });
  const form = new FormData();
  for (const [key, value] of Object.entries({ month: date.slice(0, 7), label: "UNTIMED_PRIVATE", blocksWholeDay: "on", dates: date })) {
    form.set(key, value);
  }

  await assert.rejects(env.actions.createOwnerScheduleBlocks(form), /REDIRECT:.*created=1/);
  const [untimed] = (await env.bookings.listBookings({ source: "owner" }));
  assert.equal(untimed.timeUnspecified, true);
  assert.equal(untimed.blocksWholeDay, true);
  assert.equal(env.records.get(visitor.id).status, "pending");
  await env.bookings.createOwnerBlock({ date, startTime: "16:00", endTime: "17:00", label: "TIMED_PRIVATE" });

  const admin = await env.renderSchedule();
  assert.match(admin, /UNTIMED_PRIVATE[\s\S]*?時刻未設定/);
  assert.match(admin, /TIMED_PRIVATE[\s\S]*?16:00〜17:00/);
  assert.doesNotMatch(admin, /00:00〜翌日 00:00/);
  const publicDay = await env.renderDay(date);
  assert.match(publicDay, /終日受付停止/);
  assert.doesNotMatch(publicDay, /UNTIMED_PRIVATE|00:00〜翌日 00:00/);
  const nextDay = await env.renderDay(env.date.addDays(date, 1));
  assert.doesNotMatch(nextDay, /終日受付停止/);

  await assert.rejects(env.bookings.createBookingRequest({
    date, startTime: "10:00", endTime: "11:00", name: "Other guest", email: "",
    message: "meeting", title: "", titlePublicAllowed: false,
  }), { code: "closed" });
  await env.actions.updateOwnerWholeDayBlock(untimed.id, false);
  const book = await env.renderBook(date);
  assert.match(book, /name="startTime"/);
  assert.doesNotMatch(book, /00:00〜00:00/);
  await env.bookings.createBookingRequest({
    date, startTime: "10:00", endTime: "11:00", name: "Other guest", email: "",
    message: "meeting", title: "", titlePublicAllowed: false,
  });
});

test("a partially specified time or a blank standard schedule is rejected", async () => {
  const env = setup();
  const date = env.date.addDays(env.date.todayInJapan(), 1);
  const form = new FormData();
  form.set("dates", date);
  await assert.rejects(env.actions.createOwnerScheduleBlocks(form), /error=time/);
  form.set("blocksWholeDay", "on");
  form.set("startTime", "10:00");
  await assert.rejects(env.actions.createOwnerScheduleBlocks(form), /error=time/);
  assert.equal(env.records.size, 0);
});

test("only dates and start times inside the visitor window are offered", async () => {
  const env = setup();
  const date = env.date.todayInJapan();
  for (const day of ["2026-09-30", "2027-10-02"]) {
    assert.doesNotMatch(await env.renderMonth(day.slice(0, 7)), new RegExp("date=" + day));
    assert.match(await env.renderMonth(day.slice(0, 7), false), new RegExp("date=" + day));
    assert.doesNotMatch(await env.renderDay(day), /この日の予約を申請する/);
    assert.doesNotMatch(await env.renderBook(day), /name="startTime"/);
  }
  const starts = (await env.renderBook(date)).match(/name="startTime"[^>]*>(.*?)<\/select>/)?.[1];
  assert.doesNotMatch(starts, /09:00/);
  assert.match(starts, /09:30/);
  const form = new FormData();
  for (const [key, value] of Object.entries({ date, startTime: "09:00", endTime: "09:30", name: "Guest", message: "meeting" })) form.set(key, value);
  await assert.rejects(env.actions.submitBookingRequest(form), /REDIRECT:.*error=expired/);
  assert.equal(env.records.size, 0);
});

test("overnight preview, day view, receipt and status page agree; no email is required to check status", async () => {
  const env = setup();
  const date = env.date.todayInJapan();
  const range = { date, start: "23:00", end: "00:30" };
  assert.match(await env.renderBook(date, range), /23:00〜翌日 00:30（1時間30分）/);
  const booking = await env.bookings.createBookingRequest({
    date, startTime: range.start, endTime: range.end, name: "Guest", email: "",
    message: "meeting", title: "", titlePublicAllowed: false,
  });
  const { id, titleToken } = booking;
  assert.match(await env.renderDay(date), /予約済み<\/span><span[^>]*><span[^>]*>23:00〜翌日 00:30<\/span>/);
  assert.match(await env.renderDay(env.date.addDays(date, 1)), /00:00〜00:30<\/span><span[^>]*>前日から/);
  const done = await env.renderDone({ ...range, id, titleToken });
  assert.match(done, /23:00〜翌日 00:30/);
  assert.match(done, /メールアドレスを入力された方/);
  assert.match(done, /申請状況を確認する/);
  assert.match(await env.renderManage(id, titleToken), /申請状況　承認待ち/);
  await env.bookings.setBookingStatus(id, "approved");
  const manage = await env.renderManage(id, titleToken);
  assert.match(manage, /申請状況　予約確定/);
  assert.match(manage, /23:00〜翌日 00:30（1時間30分）/);
  await env.bookings.createOwnerBlock({ date: env.date.addDays(date, 1), startTime: "", endTime: "", label: "CLOSED", blocksWholeDay: true });
  const form = new FormData();
  for (const [key, value] of Object.entries({ token: titleToken, newStartTime: "23:00", newEndTime: "01:00" })) form.set(key, value);
  await assert.rejects(env.actions.requestTimeChange(id, form), /REDIRECT:.*timeError=closed/);
  assert.match(await env.renderManage(id, titleToken, "closed"), /終日受付停止/);
});

test("administrator can save or disable travel time and visitors cannot post settings", async () => {
  const env = setup();
  const save = minutes => {
    const form = new FormData();
    form.set("minutes", minutes);
    return env.availabilityActions.setTravelBuffer({}, form);
  };
  assert.match(await env.renderAvailability(), /name="minutes"[^>]*value="10"|value="10"[^>]*name="minutes"/);
  for (const value of ["", "-1", "1e2", "3.5", "121"]) assert.equal((await save(value)).error, true);
  assert.match((await save("21")).message, /21分/);
  assert.match(await env.renderAvailability(), /value="21"/);
  assert.match(await env.renderDay("2026-10-02"), /前後各21分/);
  assert.ok(env.revalidated.includes("/day"));
  assert.match((await save("0")).message, /オフ/);
  assert.doesNotMatch(await env.renderDay("2026-10-02"), /移動時間/);
  env.signOut();
  await assert.rejects(save("60"), /管理者/);
  assert.doesNotMatch(await env.renderDay("2026-10-02"), /前後各60分/);
});

test("day timeline links and time picker offer the same starts and omit ends blocked by travel", async () => {
  const env = setup();
  const date = "2026-10-02";
  env.records.set("google", { date, source: "owner", status: "approved", startTime: "10:00", endTime: "11:00", title: "GooglePrivate", syncProvider: "google" });
  env.records.set("next", { date: "2026-10-03", source: "owner", status: "approved", startTime: "00:00", endTime: "06:00", title: "OtherPrivate" });
  const html = await env.renderDay(date);
  assert.match(html, /予約できる時間帯/);
  assert.match(html, /00:00〜09:30/);
  assert.match(html, /11:30〜23:30/);
  assert.match(html, /href="\/book\?date=2026-10-02&amp;start=11:30"/);
  assert.doesNotMatch(html, /GooglePrivate|OtherPrivate/);
  const form = await env.renderBook(date, { start: "11:30" });
  const startOptions = form.match(/name="startTime"[^>]*>(.*?)<\/select>/)?.[1];
  const endOptions = form.match(/name="endTime"[^>]*>(.*?)<\/select>/)?.[1];
  assert.match(startOptions, /value="11:30" selected/);
  assert.doesNotMatch(startOptions, /09:30|10:00|11:00|23:30/);
  assert.match(endOptions, /23:30/);
  assert.doesNotMatch(endOptions, /翌日|00:00|11:30/);
  assert.doesNotMatch(form, /GooglePrivate|OtherPrivate/);
  const request = new FormData();
  for (const [key, value] of Object.entries({ date, startTime: "11:00", endTime: "11:30", name: "Guest", message: "visit" })) request.set(key, value);
  await assert.rejects(env.actions.submitBookingRequest(request), /REDIRECT:.*error=travel/);
  assert.match(await env.renderBook(date, { error: "travel" }), /前後の予定との間に移動時間/);
});

test("no timeline or booking link is offered on a closed day, and no form is shown on a fully occupied day", async () => {
  const env = setup();
  const date = "2026-10-02";
  const event = await env.bookings.createOwnerBlock({ date, startTime: "00:00", endTime: "23:59", label: "private" });
  const day = await env.renderDay(date);
  assert.match(day, /予約できる空きがありません/);
  assert.doesNotMatch(day, /href="\/book\?/);
  assert.doesNotMatch(await env.renderBook(date), /name="startTime"/);
  await env.actions.updateOwnerWholeDayBlock(event.id, true);
  const closed = await env.renderDay(date);
  assert.match(closed, /終日受付停止<\/p>/);
  assert.doesNotMatch(closed, /予約できる時間帯|href="\/book\?/);
});

test("ongoing overnight changes can keep their start and extend only up to the next travel boundary", async () => {
  const env = setup();
  env.records.set("ongoing", {
    date: "2026-09-30", startTime: "23:00", endTime: "09:30", status: "approved",
    source: "visitor", titleToken: "change-test",
  });
  env.records.set("lesson", { date: "2026-10-01", startTime: "10:10", endTime: "11:00", status: "approved", source: "owner" });
  const html = await env.renderManage("ongoing", "change-test");
  assert.match(html, /value="23:00" selected/);
  const ends = html.match(/name="newEndTime"[^>]*>(.*?)<\/select>/)?.[1];
  assert.match(ends, /翌日 09:30/);
  assert.match(ends, /翌日 10:00/);
  assert.doesNotMatch(ends, /翌日 09:00|翌日 10:30/);
  const form = new FormData();
  form.set("minutes", "11");
  await env.availabilityActions.setTravelBuffer({}, form);
  const change = new FormData();
  for (const [key, value] of Object.entries({ token: "change-test", newStartTime: "23:00", newEndTime: "10:00" })) change.set(key, value);
  await assert.rejects(env.actions.requestTimeChange("ongoing", change), /timeError=travel/);
  assert.equal(env.records.get("ongoing").status, "approved");
  assert.match(await env.renderManage("ongoing", "change-test", "travel"), /前後の予定との間に移動時間/);
});
