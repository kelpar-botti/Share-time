// Japan has no daylight saving time, so a fixed UTC+9 offset is always
// correct for "what day/time is it in Japan right now" — no timezone
// database or library needed, and it works the same whether this runs on
// a UTC server (Vercel) or a developer's local machine.
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

export const MAX_DAYS_AHEAD = 365;

export function todayInJapan(): string {
  const jst = new Date(Date.now() + JST_OFFSET_MS);
  return jst.toISOString().slice(0, 10);
}

export function isValidDateString(value: string | undefined | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  // Date.UTC treats 0..99 specially as 1900..1999. Those ancient years are
  // outside this calendar and must not silently point to another date.
  if (year < 100 || month < 1 || month > 12 || day < 1) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

export function isValidTimeString(value: string | undefined | null): value is string {
  return !!value && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const base = Date.UTC(y, m - 1, d);
  const next = new Date(base + days * 24 * 60 * 60 * 1000);
  return next.toISOString().slice(0, 10);
}

/** Number of whole days from `today` in Japan to `dateStr` (negative if in the past). */
export function daysFromToday(dateStr: string): number {
  const today = todayInJapan();
  const [ty, tm, td] = today.split("-").map(Number);
  const [y, m, d] = dateStr.split("-").map(Number);
  const diffMs = Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td);
  return Math.round(diffMs / (24 * 60 * 60 * 1000));
}

export const WEEKDAYS_JA = ["日", "月", "火", "水", "木", "金", "土"];

/** 0 (Sunday) through 6 (Saturday), matching WEEKDAYS_JA indices. */
export function getWeekday(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function formatJapaneseDate(dateStr: string): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const weekday = WEEKDAYS_JA[date.getUTCDay()];
  return `${y}年${m}月${d}日（${weekday}）`;
}

/** All date strings from `start` to `end`, inclusive. */
export function enumerateDates(start: string, end: string): string[] {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  const dates: string[] = [];
  for (let t = startMs; t <= endMs; t += 24 * 60 * 60 * 1000) {
    dates.push(new Date(t).toISOString().slice(0, 10));
  }
  return dates;
}

// Owner-created schedule blocks (e.g. a part-time job shift) represent the
// admin's real calendar, not a visitor request, so they're allowed a much
// longer horizon than MAX_DAYS_AHEAD.
export const OWNER_MAX_DAYS_AHEAD = 180;
export const MAX_SCHEDULE_RANGE_DAYS = 180;

export function currentMonthInJapan(): string {
  return todayInJapan().slice(0, 7); // "YYYY-MM"
}

export function isValidMonthString(value: string | undefined | null): value is string {
  if (!value || !/^\d{4}-\d{2}$/.test(value)) return false;
  const [year, month] = value.split("-").map(Number);
  return year >= 100 && month >= 1 && month <= 12;
}

export function addMonths(monthStr: string, months: number): string {
  const [y, m] = monthStr.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return `${ny}-${String(nm).padStart(2, "0")}`;
}

export function formatJapaneseMonth(monthStr: string): string {
  const [y, m] = monthStr.split("-").map(Number);
  return `${y}年${m}月`;
}

export function getDaysInMonth(monthStr: string): number {
  const [y, m] = monthStr.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** "YYYY-MM-DD" for the first and last calendar day of a "YYYY-MM" month. */
export function getMonthDateRange(monthStr: string): [string, string] {
  return [`${monthStr}-01`, `${monthStr}-${String(getDaysInMonth(monthStr)).padStart(2, "0")}`];
}

/**
 * Calendar grid for a "YYYY-MM" month: weeks of 7 cells each (Sun-first),
 * padded with null outside the month so it renders as a normal calendar.
 */
export function buildMonthGrid(monthStr: string): (string | null)[][] {
  const [y, m] = monthStr.split("-").map(Number);
  const firstWeekday = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const daysInMonth = getDaysInMonth(monthStr);

  const cells: (string | null)[] = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }
  while (cells.length % 7 !== 0) cells.push(null);

  const weeks: (string | null)[][] = [];
  for (let i = 0; i < cells.length; i += 7) {
    weeks.push(cells.slice(i, i + 7));
  }
  return weeks;
}

// Full 24-hour reception window by default. Kept as a named constant (rather
// than hardcoding 24h everywhere) in case someone wants to restrict it later.
export const BUSINESS_HOURS = {
  startHour: 0,
  endHour: 24,
};

export const TIME_STEP_MINUTES = 30;

export function timeToMinutes(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Selectable start/end times at TIME_STEP_MINUTES intervals. For a full
 * 24-hour window this yields 00:00..23:30 (no redundant 24:00/00:00
 * duplicate) — a booking that "ends" at 00:00 is understood to end at
 * midnight of the following day, see `crossesMidnight`.
 */
export function generateTimeOptions(): string[] {
  const times: string[] = [];
  const start = BUSINESS_HOURS.startHour * 60;
  const span = (BUSINESS_HOURS.endHour - BUSINESS_HOURS.startHour) * 60;
  const isFullDay = span >= 24 * 60;
  const end = start + span;
  for (let m = start; isFullDay ? m < end : m <= end; m += TIME_STEP_MINUTES) {
    const wrapped = m % (24 * 60);
    const h = Math.floor(wrapped / 60);
    const mm = wrapped % 60;
    times.push(`${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`);
  }
  return times;
}

/** True when an end time at/before the start time means "ends the next day". */
export function crossesMidnight(startTime: string, endTime: string): boolean {
  return timeToMinutes(endTime) <= timeToMinutes(startTime);
}

export function formatTimeRange(start: string, end: string): string {
  return `${start}〜${crossesMidnight(start, end) ? "翌日 " : ""}${end}`;
}

export function durationMinutes(start: string, end: string): number {
  return (timeToMinutes(end) - timeToMinutes(start) + 1440) % 1440;
}

export function formatDuration(start: string, end: string): string {
  const total = durationMinutes(start, end);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${hours ? `${hours}時間` : ""}${minutes || !hours ? `${minutes}分` : ""}`;
}

/** Visitor requests use the start date in Japan, independently of the browser's zone. */
export function visitorStartTimes(date: string, now = Date.now()): string[] {
  const local = new Date(now + JST_OFFSET_MS).toISOString();
  const today = local.slice(0, 10);
  if (!isValidDateString(date) || date < today || date > addDays(today, MAX_DAYS_AHEAD)) return [];
  const times = generateTimeOptions();
  return date === today ? times.filter(time => time >= local.slice(11, 16)) : times;
}

/** An in-progress visit may retain its original start, even after midnight. */
export function visitorChangeOptions(
  booking: { date: string; startTime: string; endTime: string },
  now = Date.now()
) {
  const { date, startTime, endTime } = booking;
  const currentMinute = Math.floor((now + JST_OFFSET_MS) / 60000);
  const endMinute = (end: string) =>
    toAbsoluteMinutes(date, end) + (crossesMidnight(startTime, end) ? 1440 : 0);
  if (endMinute(endTime) <= currentMinute) return { starts: [], ongoingEnds: [] };
  const starts = visitorStartTimes(date, now);
  if (toAbsoluteMinutes(date, startTime) >= currentMinute) return { starts, ongoingEnds: [] };
  const ongoingEnds = generateTimeOptions().filter(end => end !== startTime && endMinute(end) > currentMinute);
  return { starts: [startTime, ...starts], ongoingEnds };
}

function dayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / (24 * 60 * 60 * 1000));
}

/** Minutes since a fixed epoch — lets two (date, time) points be compared with plain arithmetic across day boundaries. */
export function toAbsoluteMinutes(date: string, time: string): number {
  return dayIndex(date) * 24 * 60 + timeToMinutes(time);
}
