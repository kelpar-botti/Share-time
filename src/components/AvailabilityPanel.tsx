"use client";

import { useActionState } from "react";
import type { DayAvailability } from "@/lib/day-availability/closure.mjs";
import { setManualDayClosure, setTravelBuffer, type ActionState } from "@/app/admin/(protected)/availability/actions";

const INITIAL: ActionState = { message: "" };

function Feedback({ state }: { state: ActionState }) {
  return state.message ? <p role={state.error ? "alert" : "status"} className={`mt-3 rounded-lg px-3 py-2 text-sm ${state.error ? "bg-red-50 text-red-800" : "bg-blue-50 text-blue-900"}`}>{state.message}</p> : null;
}

export default function AvailabilityPanel({ closedDays, minDate, maxDate, bufferMinutes }: { closedDays: DayAvailability[]; minDate: string; maxDate: string; bufferMinutes: number }) {
  const [travelState, travelAction, saving] = useActionState(setTravelBuffer, INITIAL);
  const [closeState, closeAction, closing] = useActionState(setManualDayClosure.bind(null, true), INITIAL);
  const [openState, openAction, opening] = useActionState(setManualDayClosure.bind(null, false), INITIAL);
  const pending = closing || opening;
  return <div className="space-y-6">
    <section className="surface p-5">
      <h2 className="section-title">予定の前後に確保する移動時間</h2>
      <p id="buffer-help" className="mt-2 text-sm leading-6 text-slate-600">
        時刻のある予定や予約との間に、指定した分数を空けます。0分でオフにできます。
      </p>
      <form action={travelAction} className="mt-4">
        <label htmlFor="buffer-minutes" className="field-label">移動時間（0〜120分）</label>
        <div className="flex flex-wrap items-center gap-3">
          <input key={bufferMinutes} id="buffer-minutes" name="minutes" type="number" inputMode="numeric" required min={0} max={120} step={1}
            defaultValue={bufferMinutes} aria-describedby="buffer-help" className="field-input max-w-28" />
          <button type="submit" disabled={saving} className="button-primary">{saving ? "保存中…" : "移動時間を保存"}</button>
        </div>
      </form>
      <Feedback state={travelState} />
    </section>
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-bold">日付を指定して変更する</h2>
      <form action={closeAction} className="mt-4 space-y-4">
        <label className="block text-sm font-medium text-slate-700">日付
          <input type="date" name="date" required min={minDate} max={maxDate} className="mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900" />
        </label>
        <p className="text-sm leading-6 text-slate-600">受付停止中は、その日に新しい予約を入れられません。大事な予定による終日停止は「自分の予定を登録」の画面で変更できます。</p>
        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={pending} className="button-primary disabled:opacity-50">{closing ? "処理中…" : "この日を終日受付停止にする"}</button>
          <button type="submit" formAction={openAction} disabled={pending} className="button-secondary disabled:opacity-50">{opening ? "処理中…" : "この日の手動停止を解除する"}</button>
        </div>
      </form>
      <Feedback state={closeState} />
      <Feedback state={openState} />
    </section>
    <section className="rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-lg font-bold">手動で終日停止した日</h2>
      {closedDays.length ? <ul className="mt-3 flex flex-wrap gap-2">{closedDays.map(day => <li key={day.date} className="rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">{day.date}</li>)}</ul> : <p className="mt-3 text-sm text-slate-600">これから1年以内に、手動で終日停止した日はありません。</p>}
    </section>
  </div>;
}
