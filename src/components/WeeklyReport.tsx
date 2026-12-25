"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getWeekday, WEEKDAYS_JA } from "@/lib/date";
import type { PlanBlock } from "@/lib/free-window";
import { DEFAULT_END, DEFAULT_START, FOCUS_MINUTES, weeklyReport } from "@/lib/weekly-report";

type Props = {
  blocks: (PlanBlock & { label: string })[];
  today: string;
  nowMs: number;
  bufferMinutes: number;
};

const STORAGE_KEY = "share-time:weekly-report:hours:v1";
const TIMES = Array.from({ length: 49 }, (_, index) => index * 30);

function time(minute: number) {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function duration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes}分`;
  return `${hours}時間${minutes % 60 ? `${minutes % 60}分` : ""}`;
}

function dateLabel(date: string) {
  return `${date.slice(5).replace("-", "/")}（${WEEKDAYS_JA[getWeekday(date)]}）`;
}

export default function WeeklyReport({ blocks, today, nowMs, bufferMinutes }: Props) {
  const router = useRouter();
  const [now, setNow] = useState(nowMs);
  const [hours, setHours] = useState([DEFAULT_START, DEFAULT_END]);
  const [saved, setSaved] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [startMinute, endMinute] = hours;

  useEffect(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      if (Array.isArray(stored) && stored.length === 2 && stored.every(n => TIMES.includes(n)) && stored[0] < stored[1]) {
        setHours(stored);
      }
    } catch {
      setSaved(false);
    }
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  function changeHours(values: number[]) {
    setHours(values);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(values));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  }

  if (new Date(now + 9 * 3600_000).toISOString().slice(0, 10) !== today) {
    return <section className="surface flex flex-wrap items-center justify-between gap-3 p-4">
      <h2 className="section-title">7日間の自由時間</h2>
      <button type="button" className="button-secondary" onClick={() => router.refresh()}>今日からの予定を再取得</button>
    </section>;
  }

  const { days, longest, next, slots, totalMinutes } = weeklyReport({
    blocks, today, nowMs: now, bufferMinutes, startMinute, endMinute,
  });
  const chosen = days.find(day => day.date === (selected ?? next?.date)) ?? days[0];

  return (
    <section className="surface p-4 sm:p-5" aria-labelledby="weekly-report-title">
      <div className="flex flex-wrap items-center justify-between gap-1">
        <h2 id="weekly-report-title" className="section-title">7日間の自由時間</h2>
        <span className="text-xs text-slate-600">{today.slice(5).replace("-", "/")}〜{days[6].date.slice(5).replace("-", "/")}</span>
      </div>
      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 text-blue-950">
        <strong className="text-2xl tracking-tight">{duration(totalMinutes)}</strong>
        <span className="text-sm">{FOCUS_MINUTES}分の作業が最大 <b>{slots}回</b></span>
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm tabular-nums">
        <dt className="font-medium text-blue-800">次の{FOCUS_MINUTES}分</dt>
        <dd>{next ? <>{dateLabel(next.date)} <span className="whitespace-nowrap">{time(next.start)}〜{time(next.start + FOCUS_MINUTES)}</span></> : "空きなし"}</dd>
        <dt className="font-medium text-blue-800">最長</dt>
        <dd>{longest ? <>{dateLabel(longest.date)} <span className="whitespace-nowrap">{time(longest.start)}〜{time(longest.end)}</span> <span className="whitespace-nowrap">（{duration(longest.minutes)}）</span></> : "空きなし"}</dd>
      </dl>

      <div className="mt-4 grid grid-cols-7 gap-1" role="group" aria-label="日付を選んで空き時間を表示">
        {days.map(day => {
          const active = day === chosen;
          return (
            <button type="button" key={day.date} aria-pressed={active}
              aria-label={`${dateLabel(day.date)} ${day.closed ? "終日除外" : duration(day.minutes)}`}
              onClick={() => setSelected(day.date)}
              className={`flex min-w-0 flex-col items-center gap-1 rounded-lg py-2 text-xs ${active ? "bg-blue-100 font-semibold text-blue-900" : "text-slate-600 hover:bg-slate-50"}`}>
              <span>{Number(day.date.slice(8))}日</span>
              <span className="flex h-12 w-3/5 max-w-11 items-end overflow-hidden rounded bg-slate-100" aria-hidden="true">
                <span className={`w-full rounded ${active ? "bg-blue-700" : "bg-sky-500"}`}
                  style={{ height: day.minutes ? `${Math.max(4, 100 * day.minutes / (endMinute - startMinute))}%` : 0 }} />
              </span>
              <span>{WEEKDAYS_JA[getWeekday(day.date)]}</span>
            </button>
          );
        })}
      </div>
      <div className="mt-2 rounded-xl bg-blue-50 px-3 py-2 text-sm text-blue-950" aria-live="polite">
        <p className="font-semibold">{dateLabel(chosen.date)}　{chosen.closed ? "終日のため集計対象外" : duration(chosen.minutes)}</p>
        {chosen.gaps.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
            {chosen.gaps.map(gap => <span key={gap.start}>{time(gap.start)}〜{time(gap.end)}</span>)}
          </div>
        )}
      </div>

      <details className="mt-2 text-xs leading-relaxed text-slate-600">
        <summary className="min-h-11 py-3">
          集計 {time(startMinute)}〜{time(endMinute)}・移動は前後各{bufferMinutes}分
          <span className="ml-2 font-medium text-blue-700">調整</span>
        </summary>
        <div className="mb-2 grid grid-cols-2 gap-3">
          <label><span className="field-label">集計開始</span>
            <select className="field-input" value={startMinute} onChange={event => changeHours([Number(event.target.value), endMinute])}>
              {TIMES.filter(t => t < endMinute).map(t => <option key={t} value={t}>{time(t)}</option>)}
            </select>
          </label>
          <label><span className="field-label">集計終了</span>
            <select className="field-input" value={endMinute} onChange={event => changeHours([startMinute, Number(event.target.value)])}>
              {TIMES.filter(t => t > startMinute).map(t => <option key={t} value={t}>{time(t)}</option>)}
            </select>
          </label>
        </div>
        <p>{saved ? "集計時間はこの端末に保存します。" : "端末に保存できないため、この画面でのみ有効です。"}予約受付には影響しません。</p>
        <p>現在からの空き時間を集計し、終日停止・時刻未定の日は除いています。作業回数は、空き時間ごとに休憩なしで入る{FOCUS_MINUTES}分枠の合計です。</p>
      </details>
    </section>
  );
}
