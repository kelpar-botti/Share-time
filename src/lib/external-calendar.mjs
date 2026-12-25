import { createHash, randomBytes } from 'node:crypto';
import { readDayGuards, touchVisitorRangeGuard } from './day-availability/closure.mjs';

export const SCHOOL = 'takasaki-motor-school';
export const GOOGLE = 'google-freebusy';
const minute = 60000;
const day = 1440 * minute;
const offset = 540 * minute;
const local = ms => new Date(ms + offset).toISOString();
const dateOf = ms => local(ms).slice(0, 10);
const digest = raw => createHash('sha256').update(raw).digest('hex');
const midnight = date => Date.parse(date + 'T00:00:00+09:00');
const clock = ms => local(ms).slice(11,16);
const validate = (test) => { if (!test) throw new Error('Invalid calendar snapshot'); };

export function calendarBounds(now) {
  const start = midnight(dateOf(now));
  return { start, end: start + 61 * day };
}

// Google returns only occupied intervals. Split multi-day blocks at Japan midnight.
export function googleBlocks(data, now) {
  const response = data?.calendars?.primary;
  const { start, end } = calendarBounds(now);
  validate(!response?.errors?.length && Array.isArray(response?.busy) &&
    Date.parse(data.timeMin) === start && Date.parse(data.timeMax) === end);
  const blocks = [];
  for (const item of response.busy) {
    const from = Date.parse(item.start), to = Date.parse(item.end);
    validate(Number.isFinite(from) && Number.isFinite(to) && to > from);
    let position = Math.max(start, Math.floor(from / minute) * minute);
    const stop = Math.min(end, Math.ceil(to / minute) * minute);
    while (position < stop) {
      const next = Math.min(stop, midnight(dateOf(position)) + day);
      blocks.push({ date: dateOf(position), startTime: clock(position), endTime: clock(next) });
      position = next;
    }
  }
  validate(blocks.length <= 350);
  return blocks;
}

const skills = new Set(['mt_trainer','mt_yard','mt_road','at_yard','at_road']);
export function schoolBlocks(input, now) {
  validate(input?.source === 'confirmed-list' && Array.isArray(input.lessons) && input.lessons.length <= 80 &&
    input.count === input.lessons.length && (input.count > 0 || input.emptyConfirmed === true) &&
    Number.isFinite(Date.parse(input.observedAt)) && Math.abs(Date.parse(input.observedAt)-now) < 600000);
  const unique = new Set();
  return input.lessons.map(({ date, startTime, endTime, period, course }) => {
    const start = Date.parse(date + 'T' + startTime + ':00+09:00');
    const end = Date.parse(date + 'T' + endTime + ':00+09:00');
    validate(/^\d{4}-\d{2}-\d{2}$/.test(date) && dateOf(start) === date && clock(start) === startTime &&
      clock(end) === endTime && end - start === 50 * minute && date >= dateOf(now) && start <= now + 365 * day &&
      Number.isInteger(period) && period >= 1 && period <= 16 && typeof course === 'string' &&
      (skills.has(course) || /^theory_(?:[1-9]|[1-9]\d)$/.test(course)) && !unique.has(start));
    unique.add(start);
    return { date, startTime, endTime, period, course };
  });
}

function record(provider, block) {
  const { date, startTime, endTime, course } = block;
  const school = provider === SCHOOL;
  const title = !school ? 'Google カレンダー' : course.startsWith('theory_') ? '学科教習' :
    '技能教習（' + ({mt_road:'MT路上',mt_yard:'MT場内',at_road:'AT路上',at_yard:'AT場内',mt_trainer:'トレーナー'})[course] + '）';
  const key = [provider, date, startTime, endTime, ...(school ? [course] : [])].join('|');
  return { id: (school ? 'driving_' : 'gcal_') + digest(key), title, block };
}

// Only this provider's own deterministic records may change. Recheck a disappearing
// school reservation on a separate read before withdrawing it from Share Time.
export async function importCalendar({ db, provider, blocks, owner, observedAt, dryRun = false, disconnect = false }) {
  validate([SCHOOL, GOOGLE].includes(provider) && owner && Number.isFinite(observedAt) && !(disconnect && provider !== GOOGLE));
  const status = db.collection('calendarImports').doc(provider);
  const bookings = db.collection('bookings');
  const today = dateOf(observedAt);
  const until = dateOf(calendarBounds(observedAt).end);
  const at = new Date(observedAt).toISOString();
  const wanted = new Map(blocks.map(block => {
    const row = record(provider, block);
    return [row.id, row];
  }));
  return db.runTransaction(async tx => {
    const previous = (await tx.get(status)).data();
    if (previous?.checkedAt > at) throw new Error('Stale snapshot');
    const existing = await tx.get(bookings.where('syncProvider', '==', provider));
    const active = new Map();
    for (const doc of existing.docs) {
      const b = doc.data();
      if (b.source !== 'owner' || b.email !== owner || b.date < today ||
          (provider === GOOGLE && !disconnect && b.date >= until)) continue;
      validate(record(provider,b).id === doc.id);
      active.set(doc.id,b);
    }
    const changed = new Set(), writes = [];
    let added = 0, removed = 0, pending = 0;
    const missing = {};
    for (const [id, { title, block }] of wanted) {
      const old = active.get(id);
      if (old?.status === 'approved') continue;
      const ref = bookings.doc(id);
      const data = { ...block, name:title, title, titlePublic:false, titlePublicAllowed:false,
        email:owner, source:'owner', status:'approved', syncProvider:provider, updatedAt:at };
      changed.add(block.date);
      if (old) writes.push(() => tx.update(ref, data));
      else writes.push(() => tx.create(ref, { ...data, createdAt:at, message:'', titleToken:'',
        approveToken:randomBytes(24).toString('hex'), rejectToken:randomBytes(24).toString('hex') }));
      added++;
    }
    for (const [id, b] of active) {
      if (b.status !== 'approved' || wanted.has(id)) continue;
      if (provider === SCHOOL) {
        const end = Date.parse(b.date+'T'+b.endTime+':00+09:00');
        if (end <= observedAt) continue;
        const since = previous?.missing?.[id] ?? observedAt;
        if (observedAt - since < 60000) { missing[id] = since; pending++; continue; }
      }
      writes.push(() => tx.update(bookings.doc(id), { status:'cancelled', updatedAt:at }));
      changed.add(b.date);
      removed++;
    }
    const report = { checkedAt:at, count:wanted.size, added, removed, pending, ok:true };
    if (!dryRun) {
      const guards = await readDayGuards({ transaction:tx, db, dates:[...changed] });
      touchVisitorRangeGuard(tx, guards, at);
      for (const write of writes) write();
      tx.set(status, { ...report, missing, disconnected:disconnect });
    }
    return report;
  });
}
