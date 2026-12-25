export type PlanBlock = {
  date: string;
  startTime: string;
  endTime: string;
  timeUnspecified?: boolean;
};

type FreeWindow = {
  state: "busy" | "free" | "unspecified";
  until: number;
  freeMinutes: number;
  nextIndex: number | null;
};

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

function inJapan(date: string, time: string): number {
  return Date.parse(`${date}T${time}:00+09:00`);
}

function interval(block: PlanBlock, index: number) {
  const start = inJapan(block.date, block.startTime);
  const end = inJapan(block.date, block.endTime);
  if (block.timeUnspecified || !Number.isFinite(start) || !Number.isFinite(end)) {
    const midnight = inJapan(block.date, "00:00");
    return { index, start: midnight, end: midnight + DAY_MS, unspecified: true };
  }
  return { index, start, end: end <= start ? end + DAY_MS : end, unspecified: false };
}

/**
 * Use active plans including yesterday's carryovers. horizonDate is the last
 * complete JST date fetched. nextIndex always refers to the original array.
 */
export function freeWindow(
  blocks: PlanBlock[],
  nowMs: number,
  bufferMinutes: number,
  horizonDate: string,
): FreeWindow {
  const limit = inJapan(horizonDate, "00:00") + DAY_MS;
  if (!Number.isFinite(limit) || nowMs >= limit) {
    return { state: "unspecified", until: nowMs, freeMinutes: 0, nextIndex: null };
  }

  const ranges = blocks.map(interval)
    .filter(({ start, end }) => end > nowMs && start < limit)
    .sort((a, b) => a.start - b.start);
  const first = ranges[0];
  if (!first || first.start > nowMs) {
    const until = first?.start ?? limit;
    const reserve = Number.isFinite(bufferMinutes) ? Math.max(0, bufferMinutes) : Infinity;
    const freeMinutes = Math.max(0, Math.floor((until - nowMs) / MINUTE_MS - reserve));
    return { state: "free", until, freeMinutes, nextIndex: first?.index ?? null };
  }

  // Adjacent and overlapping events leave no usable gap. Keep the event
  // setting the final end time, even when a later event ends earlier.
  let last = first;
  let unspecified = false;
  for (const range of ranges) {
    if (range.start > last.end) break;
    if (range.unspecified && range.start <= nowMs) unspecified = true;
    if (range.end > last.end) last = range;
  }
  return { state: unspecified ? "unspecified" : "busy", until: last.end, freeMinutes: 0, nextIndex: last.index };
}
