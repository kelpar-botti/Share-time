const DAY_MS = 86400000;
const GUARDS = 'dayAvailability';
const BLOCKING = new Set(['pending', 'approved']);
export const DEFAULT_TRAVEL_BUFFER_MINUTES = 10;

function bufferRef(db) { return db.collection('bookingSettings').doc('travel'); }
function validBuffer(value) { return Number.isInteger(value) && value >= 0 && value <= 120; }
export async function getTravelBufferMinutes(db, transaction) {
  const ref = bufferRef(db);
  const snapshot = await (transaction ? transaction.get(ref) : ref.get());
  const value = snapshot.data()?.minutes;
  return validBuffer(value) ? value : DEFAULT_TRAVEL_BUFFER_MINUTES;
}

export class DayClosureError extends Error {
  constructor(code, message) { super(message); this.name = 'DayClosureError'; this.code = code; }
}
export class RangeUnavailableError extends DayClosureError {
  constructor(reason = 'closed') {
    super(reason, {
      closed: 'この日は新しい予約の受付を停止しています。',
      taken: 'この時間はすでに予定が入っています。',
      expired: '受付期間内の開始時刻を選択してください。',
      travel: '前後の予定との間に移動時間が必要です。',
    }[reason]);
  }
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 100) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === value;
}
function requireDate(value) {
  if (!validDate(value)) throw new DayClosureError('invalid_date', '有効な日付を選択してください。');
  return value;
}
function addDay(date, delta) { return new Date(Date.parse(`${date}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10); }
function minutes(value) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new DayClosureError('invalid_time', '時刻が正しくありません。');
  const [h, m] = value.split(':').map(Number); return h * 60 + m;
}
function absoluteRange(range) {
  requireDate(range.date);
  const day = Date.parse(`${range.date}T00:00:00Z`) / 60000;
  const start = minutes(range.startTime); let end = minutes(range.endTime);
  if (end <= start) end += 1440;
  return [day + start, day + end];
}

/** Actual occupied dates in [start,end). A midnight end does not occupy the next day. */
export function occupiedDates(range) {
  absoluteRange(range);
  return minutes(range.endTime) <= minutes(range.startTime) && minutes(range.endTime) > 0
    ? [range.date, addDay(range.date, 1)] : [range.date];
}

function publicDay(date, data) { return { date, closed: data?.closed === true }; }

function bookingsStartingInRange(db, startDate, endDate) {
  return db.collection('bookings').where('date', '>=', startDate).where('date', '<=', endDate);
}

export function isWholeDayOwnerEvent(booking) {
  return booking.source === 'owner' && BLOCKING.has(booking.status) && booking.blocksWholeDay === true;
}

export function isUntimedOwnerEvent(booking) {
  return booking.source === 'owner' && booking.timeUnspecified === true;
}

export async function getManualClosedDates(db, dates) {
  const days = await Promise.all(dates.map(async date => {
    const doc = await db.collection(GUARDS).doc(requireDate(date)).get();
    return publicDay(date, doc.data());
  }));
  return days.filter(day => day.closed).map(day => day.date);
}

/** Shared by the public time picker and the transaction. Intervals are half-open.
 * Pad only existing timed entries, never the proposed visit or a date-only closure. */
export function reservationCalendar(bookings, manualClosedDates, bufferMinutes, respectDayClosure = true) {
  const closedDates = new Set(manualClosedDates);
  const busy = [];
  for (const booking of bookings) {
    if (!BLOCKING.has(booking.status)) continue;
    if (respectDayClosure && isWholeDayOwnerEvent(booking)) {
      for (const date of occupiedDates(booking)) closedDates.add(date);
    }
    if (isUntimedOwnerEvent(booking)) continue;
    const [start, end] = absoluteRange(booking);
    busy.push({ start, end, reason: 'taken' });
    if (bufferMinutes) {
      busy.push({ start: start - bufferMinutes, end: start, reason: 'travel' });
      busy.push({ start: end, end: end + bufferMinutes, reason: 'travel' });
    }
  }
  for (const date of closedDates) {
    const start = Date.parse(`${date}T00:00:00Z`) / 60000;
    busy.push({ start, end: start + 1440, reason: 'closed' });
  }
  return {
    closedDates,
    conflict(range) {
      const [start, end] = absoluteRange(range);
      let reason = null;
      for (const block of busy) {
        if (start >= block.end || end <= block.start) continue;
        if (block.reason === 'closed') return 'closed';
        if (reason !== 'taken') reason = block.reason;
      }
      return reason;
    },
    freeMinutes(date, time) {
      const from = Date.parse(`${date}T00:00:00Z`) / 60000 + minutes(time);
      let until = from + 1440;
      for (const block of busy) {
        if (block.end > from) until = Math.min(until, block.start);
      }
      return Math.max(0, until - from);
    },
  };
}

export async function getDayAvailability(db, date) {
  const [availability] = await getDayAvailabilityRange(db, date, date);
  return availability;
}
export async function getDayAvailabilityRange(db, startDate, endDate) {
  requireDate(startDate); requireDate(endDate);
  const span = (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS;
  if (span < 0 || span > 370) throw new DayClosureError('invalid_range', '日付の範囲が正しくありません。');
  const [days, bookings] = await Promise.all([
    Promise.all(Array.from({ length: span + 1 }, async (_, i) => {
      const date = addDay(startDate, i);
      const snapshot = await db.collection(GUARDS).doc(date).get();
      return publicDay(date, snapshot.data());
    })),
    bookingsStartingInRange(db, addDay(startDate, -1), endDate).get(),
  ]);
  const eventDates = new Set(bookings.docs.map(doc => doc.data()).filter(isWholeDayOwnerEvent).flatMap(occupiedDates));
  return days.map(day => ({ date: day.date, closed: day.closed || eventDates.has(day.date) }));
}

export async function readDayGuards({ transaction, db, dates }) {
  return Promise.all(dates.map(async date => {
    const ref = db.collection(GUARDS).doc(date);
    const data = (await transaction.get(ref)).data();
    return { ref, date, data };
  }));
}

/** Read all guards and conflicts before any writes. */
export async function readVisitorRangeGuard({ transaction, db, range, excludeBookingId, respectDayClosure = true, applyTravelBuffer = false }) {
  const dates = occupiedDates(range);
  const buffer = applyTravelBuffer ? await getTravelBufferMinutes(db, transaction) : 0;
  const [start, end] = absoluteRange(range);
  const dateAt = minute => new Date(minute * 60000).toISOString().slice(0, 10);
  const first = dateAt(start - buffer);
  const last = dateAt(end + buffer - 1);
  // Also read adjacent guards when travel crosses midnight, so a concurrent
  // booking there retries this transaction. Only touch dates actually occupied.
  const guarded = [...new Set([first, ...dates, last])];
  const allGuards = await readDayGuards({ transaction, db, dates: guarded });
  const guards = allGuards.filter(guard => dates.includes(guard.date));
  if (respectDayClosure && guards.some(guard => guard.data?.closed === true)) {
    throw new RangeUnavailableError('closed');
  }
  const nearby = await transaction.get(bookingsStartingInRange(db, addDay(first, -1), last));
  const bookings = nearby.docs.filter(doc => doc.id !== excludeBookingId).map(doc => doc.data());
  const conflict = reservationCalendar(bookings, [], buffer, respectDayClosure).conflict(range);
  if (conflict) throw new RangeUnavailableError(conflict);
  return guards;
}

/** Writing the same guard docs makes booking/closure and competing booking transactions serialize. */
export function touchVisitorRangeGuard(transaction, guards, now) {
  for (const { ref, date, data } of guards) transaction.set(ref, {
    ...data, date, closed: data?.closed === true, revision: (data?.revision ?? 0) + 1, updatedAt: now,
  });
}

function normalizeDates(dates) {
  if (!Array.isArray(dates) || dates.length === 0 || dates.length > 31) throw new DayClosureError('invalid_dates', '受付状態を変更する日を選択してください。');
  return [...new Set(dates.map(requireDate))].sort();
}

/** Authentication stays in the caller. ownerEmail must come from the server's authorized admin session. */
export function createClosureService({ db, ownerEmail, clock = () => new Date() }) {
  if (typeof ownerEmail !== 'string' || !ownerEmail.includes('@')) throw new DayClosureError('owner_required', '管理者の認証が必要です。');
  const now = () => {
    const value = new Date(clock());
    if (Number.isNaN(+value)) throw new DayClosureError('invalid_clock', '時刻を確認できません。');
    return value.toISOString();
  };
  return {
    async setTravelBufferMinutes(minutes) {
      if (!validBuffer(minutes)) throw new DayClosureError('invalid_buffer', '移動時間は0〜120分の整数で指定してください。');
      const ref = bufferRef(db);
      const updatedAt = now();
      await db.runTransaction(async transaction => {
        if ((await transaction.get(ref)).data()?.minutes !== minutes) transaction.set(ref, { minutes, updatedAt });
      });
    },
    async setDatesClosed(selectedDates, closed) {
      const dates = normalizeDates(selectedDates);
      if (typeof closed !== 'boolean') throw new DayClosureError('invalid_input', '受付状態を選択してください。');
      const timestamp = now();
      const today = new Date(Date.parse(timestamp) + 9 * 3600000).toISOString().slice(0, 10);
      if (dates.some(date => date < today || (Date.parse(date) - Date.parse(today)) / DAY_MS > 365)) throw new DayClosureError('invalid_dates', '本日から365日以内の日付を選択してください。');
      return db.runTransaction(async transaction => {
        const guards = [];
        for (const date of dates) {
          const ref = db.collection(GUARDS).doc(date);
          guards.push({ ref, date, data: (await transaction.get(ref)).data() });
        }
        const bookings = await transaction.get(db.collection('bookings').where('date', '>=', addDay(dates[0], -1)).where('date', '<=', dates.at(-1)));
        const existingBookingCount = bookings.docs.filter(doc => {
          const booking = doc.data();
          return BLOCKING.has(booking.status) && occupiedDates(booking).some(date => dates.includes(date));
        }).length;
        const changed = guards.filter(guard => (guard.data?.closed === true) !== closed);
        for (const guard of changed) transaction.set(guard.ref, {
          date: guard.date, closed,
          revision: (guard.data?.revision ?? 0) + 1, updatedAt: timestamp,
        });
        return { dates, closed, changed: changed.length > 0, existingBookingCount };
      });
    },
    async listClosedDays(startDate, endDate) {
      requireDate(startDate); requireDate(endDate);
      const span = (Date.parse(endDate) - Date.parse(startDate)) / DAY_MS;
      if (span < 0 || span > 370) throw new DayClosureError('invalid_range', '日付の範囲が正しくありません。');
      const snapshot = await db.collection(GUARDS).where('closed', '==', true).get();
      return snapshot.docs.filter(doc => validDate(doc.id) && doc.id >= startDate && doc.id <= endDate)
        .map(doc => publicDay(doc.id, doc.data())).sort((a, b) => a.date.localeCompare(b.date));
    },
    getDayAvailability: date => getDayAvailability(db, date),
    getDayAvailabilityRange: (start, end) => getDayAvailabilityRange(db, start, end),
  };
}
