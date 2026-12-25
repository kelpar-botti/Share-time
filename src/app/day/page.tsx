import Link from "next/link";
import { AdminLoginLink } from "@/components/AdminLoginLink";
import { getBookingsVisibleOnDate } from "@/lib/bookings";
import { getDb } from "@/lib/firebase-admin";
import { getDayAvailability } from "@/lib/day-availability/closure.mjs";
import {
  addDays,
  daysFromToday,
  formatJapaneseDate,
  formatTimeRange,
  isValidDateString,
  MAX_DAYS_AHEAD,
  todayInJapan,
  visitorStartTimes,
} from "@/lib/date";

export const dynamic = "force-dynamic";

type Props = {
  searchParams: Promise<{ date?: string }>;
};

export default async function DayPage({ searchParams }: Props) {
  const params = await searchParams;
  const today = todayInJapan();
  const date = isValidDateString(params.date) ? params.date : today;
  const offset = daysFromToday(date);

  const [visible, availability] = await Promise.all([
    getBookingsVisibleOnDate(date),
    getDayAvailability(getDb(), date),
  ]);

  const prevDate = addDays(date, -1);
  const nextDate = addDays(date, 1);
  const canGoPrev = offset > 0;
  const canGoNext = offset < MAX_DAYS_AHEAD;
  const hasStarts = visitorStartTimes(date).length > 0;

  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-8">
      <Link href={`/?month=${date.slice(0, 7)}`} className="text-sm text-blue-600 hover:underline">
        ← 月間カレンダーに戻る
      </Link>
      <p className="eyebrow mt-5"><Link href="/" aria-label="Share Time：カレンダーに戻る" className="inline-flex min-h-11 items-center rounded hover:underline">SHARE TIME</Link></p>
      <h1 className="text-2xl font-bold mt-2 mb-1">この日の予定</h1>
      <p className="text-sm text-gray-500 mb-6">
        {availability.closed ? "この日は終日、新しい予約の受付を停止しています。"
          : hasStarts ? "空いている時間帯を選んで予約を申請できます。時刻は日本時間です。"
          : "この日は受付時間外です。別の日をお選びください。"}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        {canGoPrev ? (
          <Link
            href={`/day?date=${prevDate}`}
            className="px-3 py-2 rounded border border-gray-300 text-sm hover:bg-gray-100"
          >
            ← 前の日
          </Link>
        ) : (
          <span className="px-3 py-2 rounded border border-gray-200 text-sm text-gray-300">
            ← 前の日
          </span>
        )}
        <div className="order-first w-full text-center text-lg font-semibold sm:order-none sm:w-auto">{formatJapaneseDate(date)}</div>
        {canGoNext ? (
          <Link
            href={`/day?date=${nextDate}`}
            className="px-3 py-2 rounded border border-gray-300 text-sm hover:bg-gray-100"
          >
            次の日 →
          </Link>
        ) : (
          <span className="px-3 py-2 rounded border border-gray-200 text-sm text-gray-300">
            次の日 →
          </span>
        )}
      </div>

      {availability.closed && (
        <div className="mb-5 rounded-lg border border-slate-300 bg-slate-100 px-4 py-3 text-slate-700">
          <p className="font-semibold">終日受付停止</p>
          <p className="mt-1 text-sm">この日は新しい予約を申請できません。別の日をお選びください。</p>
        </div>
      )}

      <div className="space-y-2 mb-6">
        {visible.length === 0 ? (
          <p className="text-sm text-gray-500 rounded-lg border border-gray-200 bg-white px-4 py-3">
            この日はまだ予約が入っていません。
          </p>
        ) : (
          visible.map((b) => (
            <div
              key={b.id}
              className="surface flex items-start gap-3 px-4 py-4 text-slate-700"
            >
              <span className="rounded-md bg-slate-100 px-2 py-1 text-xs font-semibold">予約済み</span>
              <span className="min-w-0 break-words">
                <span className="font-semibold">{b.timeUnspecified ? "終日" : formatTimeRange(b.carriesFromPreviousDay ? "00:00" : b.startTime, b.endTime)}</span>
                {b.carriesFromPreviousDay && <span className="ml-2 text-xs text-slate-600">前日から</span>}
                {b.titlePublic && b.title && <span className="mt-1 block text-sm">{b.title}</span>}
              </span>
            </div>
          ))
        )}
      </div>

      {!availability.closed && hasStarts && (
        <Link href={`/book?date=${date}`} className="button-primary w-full">
          この日の予約を申請する
        </Link>
      )}

      <AdminLoginLink />
    </main>
  );
}
