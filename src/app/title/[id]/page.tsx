import Link from "next/link";
import BookingTimeFields from "@/components/BookingTimeFields";
import SubmitButton from "@/components/SubmitButton";
import { getBookingByTitleToken, getVisitorDayPlan } from "@/lib/bookings";
import { requestTimeChange, updateMyTitlePublicAllowed } from "@/lib/actions";
import { formatJapaneseDate, formatTimeRange } from "@/lib/date";

type Props = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ token?: string; timeError?: string; timeUpdated?: string }>;
};

const TIME_ERROR_MESSAGES: Record<string, string> = {
  invalid: "開始時刻・終了時刻を正しく選択してください。",
  same: "現在と同じ時間、または開始時刻と終了時刻が同じです。時間を変えてください。",
  taken: "その時間帯は他の予約と重なっています。別の時間をお選びください。",
  closed: "選択した日程に終日受付停止の日が含まれています。受付停止の日を含む変更はできません。",
  expired: "変更できる時間を過ぎています。受付時間内の時刻をお選びください。",
  travel: "前後の予定との間に移動時間が必要です。別の時間をお選びください。",
};

const STATUS_LABELS = {
  pending: "承認待ち",
  approved: "予約確定",
  rejected: "見送り",
  cancelled: "キャンセル済み",
};

const STATUS_NOTES: Record<string, string> = {
  pending: "現在承認待ちのため、時間の変更はまだできません。承認された後に変更できます。",
  rejected: "この予約は却下されているため、時間の変更はできません。",
  cancelled: "この予約はキャンセルされているため、時間の変更はできません。",
};

function InvalidLink() {
  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 py-16 text-center">
      <h1 className="text-xl font-bold mb-2">リンクが無効です</h1>
      <p className="text-gray-600 mb-8">
        URLが正しくないか、リンクの有効期限が切れている可能性があります。
      </p>
      <Link href="/" className="text-blue-600 hover:underline">
        トップページに戻る
      </Link>
    </main>
  );
}

export default async function ManageBookingPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { token, timeError, timeUpdated } = await searchParams;

  if (!token) {
    return <InvalidLink />;
  }

  const booking = await getBookingByTitleToken(id, token);
  if (!booking) {
    return <InvalidLink />;
  }

  const plan = booking.status === "approved" ? await getVisitorDayPlan(booking.date, booking) : null;
  const timeErrorMessage = timeError ? TIME_ERROR_MESSAGES[timeError] : undefined;

  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 py-16">
      <h1 className="text-xl font-bold mb-2">予約の管理</h1>
      <p className="mb-2 font-semibold text-blue-800">申請状況　{STATUS_LABELS[booking.status]}</p>
      <p className="text-gray-600 mb-4">
        {formatJapaneseDate(booking.date)} {formatTimeRange(booking.startTime, booking.endTime)}
      </p>
      {booking.title && <p className="text-gray-600 mb-6">予定名: {booking.title}</p>}

      <section className="mb-10">
        <h2 className="text-sm font-semibold text-gray-700 mb-2">予定名の公開設定</h2>
        {booking.title ? (
          <>
            <p
              className={`mb-3 text-sm rounded border px-3 py-2 ${
                booking.titlePublicAllowed
                  ? "border-blue-200 bg-blue-50 text-blue-700"
                  : "border-gray-200 bg-gray-50 text-gray-600"
              }`}
            >
              {booking.titlePublic ? "この予定名は公開されています" : booking.titlePublicAllowed ? "公開を許可していますが、管理者が非表示にしています" : "この予定名は非公開です"}
            </p>
            <form action={updateMyTitlePublicAllowed.bind(null, id)}>
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="allowed" value={(!booking.titlePublicAllowed).toString()} />
              <button
                type="submit"
                className="w-full bg-blue-600 text-white rounded px-4 py-2.5 font-medium hover:bg-blue-700 transition"
              >
                {booking.titlePublicAllowed ? "予定名を非公開にする" : "予定名を公開する"}
              </button>
            </form>
            <p className="text-xs text-gray-400 mt-2">
              この設定はご本人だけが変更できます。管理者が代わりに公開へ変更することはありません。
            </p>
          </>
        ) : (
          <p className="text-gray-400 text-sm">
            予定名が入力されていないため、公開設定はありません。
          </p>
        )}
      </section>

      <section>
        <h2 className="text-sm font-semibold text-gray-700 mb-2">予約時間を変更する</h2>

        {timeUpdated && booking.status === "pending" && (
          <p className="mb-3 text-sm rounded border border-green-200 bg-green-50 text-green-700 px-3 py-2">
            変更を受け付けました。管理者の再承認をお待ちください。
          </p>
        )}
        {timeErrorMessage && (
          <p role="alert" className="mb-3 text-sm rounded border border-red-200 bg-red-50 text-red-700 px-3 py-2">
            {timeErrorMessage}
          </p>
        )}

        {plan && plan.starts.length > 0 ? (
          <>
            <p className="text-xs text-gray-500 mb-3">
              延長・短縮のどちらも可能です。変更すると「承認待ち」に戻り、管理者の再承認が必要になります。
              {plan.bufferMinutes > 0 && `予定の前後各${plan.bufferMinutes}分は移動時間として確保しています。`}
            </p>
            <form action={requestTimeChange.bind(null, id)} className="space-y-3">
              <input type="hidden" name="token" value={token} />
              <BookingTimeFields
                key={booking.updatedAt}
                starts={plan.starts}
                maxMinutes={plan.maxMinutes}
                initialStart={booking.startTime}
                initialEnd={booking.endTime}
                ongoingEnds={plan.ongoingEnds}
                changing
              />
              <SubmitButton pendingLabel="申請中…">この時間に変更を申請する</SubmitButton>
            </form>
          </>
        ) : (
          <p className="text-gray-400 text-sm">
            {STATUS_NOTES[booking.status] ?? (plan?.inWindow
              ? "この日は変更できる時間帯がありません。現在の予約は維持されます。"
              : "この予約の変更受付は終了しました。")}
          </p>
        )}
      </section>
    </main>
  );
}
