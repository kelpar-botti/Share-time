"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addDays } from "@/lib/date";
import { freeWindow, type PlanBlock } from "@/lib/free-window";
import { completeCoachTask } from "@/lib/coach-activity";

type Props = {
  blocks: (PlanBlock & { label: string })[];
  nowMs: number;
  horizonDate: string;
};

const STORAGE_KEY = "share-time:free-time:minutes:v1";
const BUFFERS = ["準備", "片付け", "移動"];
const DEFAULTS = [5, 5, 10];
const OPTIONS = Array.from({ length: 37 }, (_, i) => i * 5);
const MINUTE = 60_000;
const TOPICS = ["Cubase", "maimai", "動画編集"];
const COACHES = ["music", "maimai", "video"];
const SELECTED_KEY = "share-time:free-time:chosen:v1";
type Selection = { topic: number; minutes: number; day: string };
const TASKS = [
  { minutes: 45, ideas: [
    "制作中の8小節を複製し、ドラムだけ変えた2案を聴き比べて残す方を決めましょう。",
    "同じ曲のプレイ動画を2回分見比べ、繰り返し崩れる配置を3か所だけメモしましょう。",
    "配信から見せ場を1つ選び、前後の流れが伝わる30秒の仮編集にまとめましょう。",
  ] },
  { minutes: 25, ideas: [
    "好きな4小節で音の強さを変え、変更前と聴き比べて良かった点を1つ残しましょう。",
    "直近のリザルトを見て、次の1クレの曲順と各曲で意識する点を1つずつ決めましょう。",
    "配信の見せ場を1つ選び、最初の15秒をカット編集して通して見ましょう。",
  ] },
  { minutes: 10, ideas: [
    "制作中の曲を一度聴き、直したい箇所にマーカーを1つ置きましょう。",
    "プレイ動画でミスの手前をスロー再生し、次にどちらの手で取るか決めましょう。",
    "素材を1本だけ確認し、使いたい場面の開始と終了に印を付けましょう。",
  ] },
  { minutes: 5, ideas: [
    "前回の書き出しを聴き、次に変えたい音を1つメモしましょう。",
    "直近のスコアから次の1クレで再挑戦したい曲を1つ選びましょう。",
    "次に切り抜きたい場面の時刻を1つメモしましょう。",
  ] },
];

function jst(ms: number) {
  return new Date(ms + 9 * 60 * MINUTE).toISOString();
}

function clock(ms: number) {
  return jst(ms).slice(11, 16);
}

function dayLabel(date: string, today: string) {
  if (date === today) return "今日";
  if (date === addDays(today, 1)) return "明日";
  return date.slice(5).replace("-", "/");
}

export default function FreeTimeCard({ blocks, nowMs, horizonDate }: Props) {
  const router = useRouter();
  const [refreshing, refresh] = useTransition();
  const [now, setNow] = useState(nowMs);
  const [buffers, setBuffers] = useState(DEFAULTS);
  const [canSave, setCanSave] = useState(true);
  const [topic, setTopic] = useState(0);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      if (Array.isArray(saved) && saved.length === BUFFERS.length && saved.every(n => OPTIONS.includes(n))) {
        setBuffers(saved);
      }
      const prior = JSON.parse(localStorage.getItem(SELECTED_KEY) ?? "null");
      if (prior && Number.isInteger(prior.topic) && TOPICS[prior.topic] &&
        TASKS.some(t => t.minutes === prior.minutes) && typeof prior.day === "string") {
        setSelection(prior);
      }
    } catch {
      setCanSave(false);
    }
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 15_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  function changeBuffer(index: number, value: number) {
    const changed = buffers.map((n, i) => i === index ? value : n);
    setBuffers(changed);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(changed));
      setCanSave(true);
    } catch {
      setCanSave(false);
    }
  }

  const today = jst(now).slice(0, 10);
  const chosen = selection && (selection.day === today || selection.day === addDays(today, -1)) ? selection : null;
  const chosenTask = chosen && TASKS.find(item => item.minutes === chosen.minutes);
  function choose(value: Selection | null) {
    setSelection(value);
    setNotice("");
    try {
      if (value) localStorage.setItem(SELECTED_KEY, JSON.stringify(value));
      else localStorage.removeItem(SELECTED_KEY);
    } catch { setCanSave(false); }
  }
  async function complete() {
    if (!chosen || saving) return;
    setSaving(true);
    try {
      const result = await completeCoachTask(chosen.day, COACHES[chosen.topic] + "_" + chosen.minutes);
      if (!result.saved) {
        setNotice("選択日を確認し、課題を選び直してください。");
        return;
      }
      choose(null);
      setNotice(TOPICS[chosen.topic] + "の完了を保存しました。星の旅人を開くと取り込まれます。同日の同じ課題は1件として扱います。");
    } catch {
      setNotice("保存を確認できませんでした。ログインと通信を確認して再度お試しください。");
    } finally {
      setSaving(false);
    }
  }
  const midnight = Date.parse(`${today}T00:00:00+09:00`) + 24 * 60 * MINUTE;
  const total = buffers[0] + buffers[1] + buffers[2];
  const current = freeWindow(blocks, now, total, horizonDate);
  // An appointment may start before a continuous busy period ends.
  const future = current.state === "free" ? blocks : blocks.filter(block =>
    block.date > today || (block.date === today && !block.timeUnspecified && block.startTime > clock(now))
  );
  const upcoming = future === blocks ? current : freeWindow(future, now, 0, horizonDate);
  const next = upcoming.nextIndex === null ? null : future[upcoming.nextIndex];
  const limit = Math.min(current.until, midnight);
  const minutes = Math.min(current.freeMinutes, Math.max(0, Math.floor((limit - now) / MINUTE) - total));
  const finish = limit - (buffers[1] + buffers[2]) * MINUTE;
  const task = TASKS.find(item => item.minutes <= minutes);
  const expired = current.state === "unspecified" && current.nextIndex === null;
  const untimed = blocks.find(block => block.date === today && block.timeUnspecified);

  return (
    <section className="surface p-4 sm:p-5" aria-labelledby="free-time-heading">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="free-time-heading" className="section-title">今から何ができる？</h2>
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>{jst(nowMs).slice(5, 10).replace("-", "/")} {clock(nowMs)} 取得</span>
          <button type="button" disabled={refreshing} onClick={() => refresh(() => router.refresh())}
            className="inline-flex min-h-11 items-center gap-1 rounded-lg px-2 font-semibold text-blue-700 hover:bg-blue-50">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6" />
            </svg>
            {refreshing ? "更新中" : "予定を更新"}
          </button>
        </div>
      </div>
      <div className="mt-2 rounded-xl bg-linear-to-br from-blue-50 to-sky-50 px-4 py-3 text-blue-950">
        {current.state === "free" && minutes > 0 ? (
          <div className="flex flex-wrap gap-x-6 gap-y-2 tabular-nums">
            <div>
              <p className="text-xs font-medium text-blue-800">使える時間</p>
              <strong className="text-3xl tracking-tight">{minutes}<span className="ml-1 text-base">分</span></strong>
            </div>
            <div className="border-l border-blue-200 pl-5">
              <p className="text-xs font-medium text-blue-800">作業終了の目安</p>
              <strong className="text-3xl tracking-tight">{finish === midnight ? "24:00" : clock(finish)}</strong>
            </div>
          </div>
        ) : (
          <p className="font-bold">
            {expired ? "予定を更新してください" :
              current.state === "unspecified" ? "今日は時刻未定の予定があります" :
              current.state === "busy" ? `予定中 · ${dayLabel(jst(current.until).slice(0, 10), today)} ${clock(current.until)}まで` :
              "作業に使える時間はありません"}
          </p>
        )}
        {!expired && (
          <p className="mt-2 text-sm wrap-anywhere">
            <span className="mr-2 text-xs font-semibold text-blue-800">次の予定</span>
            {next ? <>{dayLabel(next.date, today)} {next.timeUnspecified ? "時刻未定" : next.startTime}　{next.label || "予定"}</>
              : `${horizonDate.slice(5).replace("-", "/")}まで次の予定なし`}
          </p>
        )}
        {current.state === "free" && current.until >= midnight && (
          <p className="mt-1 text-xs text-slate-600">日付が変わるまでの時間で計算しています。</p>
        )}
      </div>

      {chosen && chosenTask ? (
        <div className="mt-3 rounded-xl border border-blue-200 p-3">
          <p className="text-sm font-bold text-blue-800">
            {chosen.day.slice(5).replace("-", "/")}の課題　{TOPICS[chosen.topic]} · 目安{chosen.minutes}分
          </p>
          <p className="mt-2 text-sm leading-relaxed">{chosenTask.ideas[chosen.topic]}</p>
          <p className="mt-2 text-xs leading-relaxed text-slate-600">
            実際に取り組んだら完了を記録してください。選択日と課題の種類が星の旅人とPCのコーチに共有されます。
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" disabled={saving} className="button-primary flex-1" onClick={complete}>
              {saving ? "保存中…" : "完了を記録"}
            </button>
            <button type="button" disabled={saving} className="button-secondary" onClick={() => choose(null)}>選び直す</button>
          </div>
        </div>
      ) : task ? (
        <div className="mt-2">
          <div className="flex flex-wrap items-center justify-between gap-x-2">
            <p className="text-sm font-bold text-blue-800">{TOPICS[topic]} · {task.minutes}分</p>
            <button type="button" className="min-h-11 rounded-lg px-2 text-sm font-medium text-blue-700 hover:bg-blue-50"
              onClick={() => setTopic(t => (t + 1) % TOPICS.length)}>別の候補 →</button>
          </div>
          <p className="text-sm leading-relaxed text-slate-800" aria-live="polite">{task.ideas[topic]}</p>
          <button type="button" className="button-secondary mt-3 w-full"
            onClick={() => choose({ topic, minutes: task.minutes, day: today })}>この課題を選ぶ</button>
        </div>
      ) : (
        <p className="mt-3 text-sm text-slate-700 wrap-anywhere">
          {expired ? "取得済みの期間を過ぎたため、空き時間を計算できません。" :
            current.state === "unspecified" ? `${untimed?.label ? `「${untimed.label}」の` : ""}時刻が決まり次第、予定を確認しましょう。` :
            current.state === "busy" ? "予定が終わったら、その時点でできることを表示します。" :
            "5分未満です。今は休憩や次の準備に充てましょう。"}
        </p>
      )}

      <p className="mt-2 text-sm leading-relaxed text-blue-800 empty:hidden" role="status">{notice}</p>
      <details className="mt-3 border-t border-slate-200 pt-1">
        <summary className="min-h-11 py-3 text-sm font-medium text-slate-700">
          準備・片付け・移動で {total}分
          <span className="ml-2 text-xs text-blue-700">調整</span>
        </summary>
        <div className="grid grid-cols-3 gap-2">
          {BUFFERS.map((name, i) => (
            <label key={name} className="min-w-0">
              <span className="field-label">{name}</span>
              <select value={buffers[i]} className="field-input px-1 sm:px-3" onChange={event => changeBuffer(i, Number(event.target.value))}>
                {OPTIONS.map(value => <option key={value} value={value}>{value}分</option>)}
              </select>
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs leading-relaxed text-slate-600" role="status">
          {canSave ? "この端末に自動保存します。" : "保存できないため、この画面でのみ有効です。"}予約や受付時間には影響しません。
        </p>
      </details>
    </section>
  );
}
