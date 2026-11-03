import { requireAdmin } from "@/lib/admin";
import { getDb } from "@/lib/firebase-admin";
import { todayInJapan, addDays } from "@/lib/date";
import { createClosureService } from "@/lib/day-availability/closure.mjs";
import AvailabilityPanel from "@/components/AvailabilityPanel";

export const dynamic = "force-dynamic";

export default async function AvailabilityPage() {
  await requireAdmin();
  const today = todayInJapan();
  const maxDate = addDays(today, 365);
  const closedDays = await createClosureService({ db: getDb(), ownerEmail: process.env.ADMIN_EMAIL! }).listClosedDays(today, maxDate);
  return <main className="mx-auto max-w-3xl">
    <p className="text-sm font-medium text-blue-700">Share Time ／ 受付停止の設定</p>
    <h1 className="mt-2 text-2xl font-bold text-slate-900">予約受付を日付で設定</h1>
    <p className="mb-6 mt-3 text-sm leading-7 text-slate-600">日付を選び、新しい予約の受付を終日停止・再開できます。すでにある予定は維持されます。</p>
    <AvailabilityPanel closedDays={closedDays} minDate={today} maxDate={maxDate} />
  </main>;
}
