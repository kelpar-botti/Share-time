import { requireAdmin } from "@/lib/admin";
import { getDb } from "@/lib/firebase-admin";
import { todayInJapan, addDays } from "@/lib/date";
import { createClosureService, getTravelBufferMinutes } from "@/lib/day-availability/closure.mjs";
import AvailabilityPanel from "@/components/AvailabilityPanel";

export const dynamic = "force-dynamic";

export default async function AvailabilityPage() {
  await requireAdmin();
  const today = todayInJapan();
  const maxDate = addDays(today, 365);
  const db = getDb();
  const [closedDays, bufferMinutes] = await Promise.all([
    createClosureService({ db, ownerEmail: process.env.ADMIN_EMAIL! }).listClosedDays(today, maxDate),
    getTravelBufferMinutes(db),
  ]);
  return <main className="mx-auto max-w-3xl">
    <p className="text-sm font-medium text-blue-700">Share Time ／ 受付設定</p>
    <h1 className="mt-2 text-2xl font-bold text-slate-900">移動時間と終日受付停止</h1>
    <p className="mb-6 mt-3 text-sm leading-7 text-slate-600">新しい予約と予約時間の変更に適用します。登録済みの予約や同期した予定は変更されません。</p>
    <AvailabilityPanel closedDays={closedDays} minDate={today} maxDate={maxDate} bufferMinutes={bufferMinutes} />
  </main>;
}
