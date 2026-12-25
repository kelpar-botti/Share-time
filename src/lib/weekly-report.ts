import { addDays, isValidTimeString, timeToMinutes } from "./date";
import type { PlanBlock } from "./free-window";

const DAY = 1440;
const MINUTE_MS = 60_000;
export const FOCUS_MINUTES = 25;
export const DEFAULT_START = 9 * 60;
export const DEFAULT_END = 23 * 60;

type ReportOptions = {
  blocks: PlanBlock[];
  today: string;
  nowMs: number;
  bufferMinutes: number;
  startMinute?: number;
  endMinute?: number;
};

type Gap = { date: string; start: number; end: number; minutes: number };

function midnight(date: string) {
  return Date.parse(`${date}T00:00:00+09:00`) / MINUTE_MS;
}

/** Times inside a gap are minutes from local midnight, ending at most at 24:00. */
export function weeklyReport({
  blocks, today, nowMs, bufferMinutes, startMinute = DEFAULT_START, endMinute = DEFAULT_END,
}: ReportOptions) {
  if (!Number.isInteger(startMinute) || !Number.isInteger(endMinute) ||
      startMinute < 0 || startMinute >= endMinute || endMinute > DAY) {
    throw new RangeError("集計時間は同じ日の中で指定してください。");
  }
  const now = Math.ceil(nowMs / MINUTE_MS);
  const buffer = Math.max(0, Math.ceil(bufferMinutes));
  const closed = new Set<string>();
  const busy: { start: number; end: number }[] = [];
  for (const block of blocks) {
    if (block.timeUnspecified || !isValidTimeString(block.startTime) || !isValidTimeString(block.endTime)) {
      // A date-only closure says nothing about travel on neighbouring dates.
      closed.add(block.date);
      continue;
    }
    const base = midnight(block.date);
    const start = base + timeToMinutes(block.startTime);
    const end = base + timeToMinutes(block.endTime);
    busy.push({ start: start - buffer, end: end + (end <= start ? DAY : 0) + buffer });
  }
  busy.sort((a, b) => a.start - b.start);

  const days = Array.from({ length: 7 }, (_, index) => {
    const date = addDays(today, index);
    const base = midnight(date);
    const stop = base + endMinute;
    let cursor = Math.max(now, base + startMinute);
    const gaps: Gap[] = [];
    function recordGap(until: number) {
      if (cursor < until) gaps.push({ date, start: cursor - base, end: until - base, minutes: until - cursor });
    }
    if (!closed.has(date)) {
      // Advance past the union of occupied intervals to count overlaps just once.
      for (const range of busy) {
        if (cursor >= stop || range.start >= stop) break;
        recordGap(range.start);
        cursor = Math.max(cursor, range.end);
      }
      recordGap(stop);
    }
    return {
      date, closed: closed.has(date), gaps,
      minutes: gaps.reduce((sum, gap) => sum + gap.minutes, 0),
      slots: gaps.reduce((sum, gap) => sum + Math.floor(gap.minutes / FOCUS_MINUTES), 0),
    };
  });
  const gaps = days.flatMap(day => day.gaps);
  return {
    days,
    totalMinutes: days.reduce((sum, day) => sum + day.minutes, 0),
    slots: days.reduce((sum, day) => sum + day.slots, 0),
    longest: gaps.reduce<Gap | null>((longest, gap) =>
      !longest || gap.minutes > longest.minutes ? gap : longest, null),
    next: gaps.find(gap => gap.minutes >= FOCUS_MINUTES) ?? null,
  };
}
