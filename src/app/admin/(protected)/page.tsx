import Link from "next/link";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import FreeTimeCard from "@/components/FreeTimeCard";
import WeeklyReport from "@/components/WeeklyReport";
import MonthDensityCalendar from "@/components/MonthDensityCalendar";
import { calendarOccupancy, listBookings } from "@/lib/bookings";
import { getDb } from "@/lib/firebase-admin";
import { getDayAvailabilityRange, getTravelBufferMinutes } from "@/lib/day-availability/closure.mjs";
import { approveBooking, hideBookingTitle, rejectBooking, showBookingTitle } from "@/lib/actions";
import { addDays, addMonths, formatJapaneseDate, formatTimeRange, todayInJapan } from "@/lib/date";
import type { Booking, BookingStatus } from "@/lib/types";

export const dynamic = "force-dynamic";

const STATUS_STYLES: Record<BookingStatus, string> = {
  pending: "bg-yellow-100 text-yellow-700",
  approved: "bg-green-100 text-green-700",
  rejected: "bg-red-100 text-red-700",
  cancelled: "bg-gray-100 text-gray-500",
};

const STATUS_LABELS: Record<BookingStatus, string> = {
  pending: "承認待ち",
  approved: "承認済み",
  rejected: "却下",
  cancelled: "キャンセル",
};

function StatusPill({ status }: { status: BookingStatus }) {
  return (
    <span className={`text-xs px-2 py-1 rounded-full whitespace-nowrap ${STATUS_STYLES[status]}`}>
      {STATUS_LABELS[status]}
    </span>
  );
}

function TitleVisibilityControl({ booking }: { booking: Booking }) {
  if (!booking.title) return null;

  if (!booking.titlePublicAllowed) {
    return (
      <p className="text-xs text-gray-400 mt-2">予定名の公開: 許可されていません（変更不可）</p>
    );
  }

  return (
    <div className="flex items-center gap-2 mt-2">
      <span className="text-xs text-gray-500">
        予定名の公開: {booking.titlePublic ? "公開中" : "非公開"}
      </span>
      <form action={booking.titlePublic ? hideBookingTitle.bind(null, booking.id) : showBookingTitle.bind(null, booking.id)}>
        <button type="submit" className="text-xs text-blue-600 hover:underline">
          {booking.titlePublic ? "非公開にする" : "公開する"}
        </button>
      </form>
    </div>
  );
}

function BookingSummary({ booking }: { booking: Booking }) {
  return (
    <div className="min-w-0">
      <div className="font-medium">
        {formatJapaneseDate(booking.date)} {formatTimeRange(booking.startTime, booking.endTime)}
      </div>
      {booking.title && (
        <div className="text-sm text-gray-700 mt-0.5 break-words">予定名: {booking.title}</div>
      )}
      <div className="text-sm text-gray-600 break-words">
        {booking.name}
        {booking.email ? ` / ${booking.email}` : "（メールアドレスの記載なし）"}
      </div>
      {booking.message && (
        <div className="text-sm text-gray-500 mt-1 break-words">{booking.message}</div>
      )}
      <TitleVisibilityControl booking={booking} />
    </div>
  );
}

function HistoryCard({ booking }: { booking: Booking }) {
  return (
    <li className="bg-white border border-gray-200 rounded-lg p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <BookingSummary booking={booking} />
        <StatusPill status={booking.status} />
      </div>
    </li>
  );
}

function PendingCard({ booking }: { booking: Booking }) {
  return (
    <li className="bg-white border border-gray-200 rounded-lg p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <BookingSummary booking={booking} />
      </div>

      <details open className="mt-3 border border-gray-200 rounded p-3">
        <summary className="text-xs text-gray-500 cursor-pointer select-none">
          前後の混み具合を確認する（{formatJapaneseDate(booking.date)}を含む月・他の利用者と同じ表示）
        </summary>
        <div className="mt-3 max-w-xs mx-auto">
          <MonthDensityCalendar month={booking.date.slice(0, 7)} highlightDate={booking.date} openInNewTab />
        </div>
      </details>

      <form className="mt-3 space-y-2">
        {booking.email ? (
          <div>
            <label htmlFor={`reply-${booking.id}`} className="block text-xs text-gray-500 mb-1">
              返信メッセージ（任意・承認/却下どちらの場合も相手にメールで送られます）
            </label>
            <textarea
              id={`reply-${booking.id}`}
              name="replyMessage"
              rows={2}
              placeholder="例: ご予約ありがとうございます。当日お待ちしております。"
              className="w-full border border-gray-300 rounded px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400"
            />
          </div>
        ) : (
          <p className="text-xs text-gray-400">
            メールアドレスの記載がないため、返信メールは送信されません。
          </p>
        )}
        <div className="flex gap-2">
          <button
            type="submit"
            formAction={approveBooking.bind(null, booking.id)}
            className="px-3 py-1.5 rounded bg-green-600 text-white text-sm hover:bg-green-700"
          >
            承認
          </button>
          <button
            type="submit"
            formAction={rejectBooking.bind(null, booking.id)}
            className="px-3 py-1.5 rounded bg-red-600 text-white text-sm hover:bg-red-700"
          >
            却下
          </button>
        </div>
      </form>
    </li>
  );
}

export default async function AdminPage() {
  const session = await auth();
  if (!session?.user?.email || session.user.email !== process.env.ADMIN_EMAIL) redirect("/admin/login");
  const today = todayInJapan();
  const horizonDate = addDays(today, 7);
  const month = today.slice(0, 7);
  const db = getDb();
  const [all, availability, checks, bufferMinutes, imports] = await Promise.all([
    listBookings(),
    getDayAvailabilityRange(db, addDays(today, -1), horizonDate),
    db.getAll(...[month, addMonths(month, 1)].map(key => db.collection("shiftRefresh").doc(key))),
    getTravelBufferMinutes(db),
    db.getAll(...["google-freebusy","takasaki-motor-school"].map(key => db.collection("calendarImports").doc(key))),
  ]);
  const bookings = all.filter(b => b.source === "visitor");
  const yesterday = addDays(today, -1);
  const active = all.filter(b => b.date >= yesterday && (b.status === "pending" || b.status === "approved"));
  const conflicts = calendarOccupancy(active).conflicts.filter(c => c.date >= today);
  const planLabel = (b: Booking) => b.source === "owner" ? b.title || "自分の予定" : b.status === "pending" ? "承認待ちの予約" : "予約";
  // Never serialize the Booking object (which includes identity and approval tokens) into this client component.
  const blocks = active.filter(b => b.date <= horizonDate).map(b => ({
    date: b.date, startTime: b.startTime, endTime: b.endTime, timeUnspecified: !!b.timeUnspecified,
    label: planLabel(b),
  }));
  for (const day of availability) {
    if (day.closed && !blocks.some(b => b.date === day.date && b.timeUnspecified)) {
      blocks.push({ date: day.date, startTime: "00:00", endTime: "00:00", timeUnspecified: true, label: "終日受付停止" });
    }
  }
  const pending = bookings.filter((b) => b.status === "pending");
  const history = bookings.filter((b) => b.status !== "pending");

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8">
      <header><p className="eyebrow">DASHBOARD</p><h1 className="mt-2 text-2xl font-bold">予約の管理</h1><p className="mt-2 text-sm text-slate-600">申請内容と前後の予定を確認して、承認・却下できます。</p></header>
      {conflicts.length > 0 && (
        <section className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <h2 className="font-bold">予定が重なっています（{conflicts.length}件）</h2>
          <ul className="mt-2 space-y-3">
            {conflicts.map(({ date, first, second }) => (
              <li key={date + first.id + second.id} className="break-words">
                <p className="font-semibold">{formatJapaneseDate(date)}</p>
                {[first, second].map(b => <p key={b.id}>{b.date < date && "前日 "} {formatTimeRange(b.startTime, b.endTime)}　{planLabel(b)}</p>)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="flex flex-wrap gap-2">
        <Link href="/admin/connections" className="button-secondary">カレンダー連携・通知</Link>
        <Link href="/admin/availability" className="button-secondary">移動時間（{bufferMinutes}分）</Link>
        <a href="#weekly" className="button-secondary">週間レポート</a>
      </div>
      {imports.some(s => s.data()?.ok === false || s.data()?.pending > 0) &&
        <Link href="/admin/connections" className="block rounded-xl bg-amber-50 p-3 text-sm text-amber-950">未反映または再確認中の予定があります。連携状況を確認する →</Link>}
      <FreeTimeCard blocks={blocks} nowMs={Date.now()} horizonDate={horizonDate} />
      <details className="surface px-4 py-2 text-sm text-slate-700" open={checks.some(c => c.data()?.ok === false || c.data()?.conflicts > 0)}>
        <summary className="min-h-11 py-3 font-semibold">確定シフトの自動照合</summary>
        <p className="mb-2 text-xs leading-relaxed">毎朝、ジョブカンの確定欄を照合します。勤務は開始から9時間です。</p>
        {checks.map(doc => {
          const check = doc.data();
          const at = check?.checkedAt && new Date(check.checkedAt).toLocaleString("ja-JP", {
            timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit",
          });
          return <div key={doc.id} className="border-t border-slate-200 py-2">
            <strong>{Number(doc.id.slice(5))}月分</strong>　{at || "初回の照合待ち"}
            {check && (check.ok ? <>
              <p>追加 {check.created}件・修正 {check.updated}件・取消 {check.cancelled}件</p>
              {check.conflicts > 0 && <p className="font-semibold text-amber-800">他の予定と重なる箇所が{check.conflicts}件あります。予定を確認してください。</p>}
            </> : <p className="font-semibold text-amber-800">{check.code === "SHIFT_REVIEW_REQUIRED"
              ? "勤務が大きく減ったため、反映を保留しました。確定シフトをご確認ください。"
              : "自動照合が完了しませんでした。ジョブカンの確定欄をご確認ください。"}</p>)}
          </div>;
        })}
      </details>
      <div id="weekly"><WeeklyReport blocks={blocks} today={today} nowMs={Date.now()} bufferMinutes={bufferMinutes} /></div>
      <Link
        href="/admin/schedule"
        className="button-primary w-full"
      >
        自分の予定を登録・管理する →
      </Link>

      <section>
        <h2 className="text-lg font-bold mb-3">承認待ち（{pending.length}件）</h2>
        {pending.length === 0 ? (
          <p className="text-gray-500 text-sm">現在、承認待ちの申請はありません。</p>
        ) : (
          <ul className="space-y-3">
            {pending.map((b) => (
              <PendingCard key={b.id} booking={b} />
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="text-lg font-bold mb-3">履歴</h2>
        {history.length === 0 ? (
          <p className="text-gray-500 text-sm">履歴はまだありません。</p>
        ) : (
          <ul className="space-y-3">
            {history.map((b) => (
              <HistoryCard key={b.id} booking={b} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
