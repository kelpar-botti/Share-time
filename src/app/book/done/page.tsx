import Link from "next/link";
import { AdminLoginLink } from "@/components/AdminLoginLink";
import { formatJapaneseDate, formatTimeRange, isValidDateString, isValidTimeString } from "@/lib/date";

type Props = {
  searchParams: Promise<{ date?: string; start?: string; end?: string; id?: string; titleToken?: string }>;
};

export default async function BookDonePage({ searchParams }: Props) {
  const { date, start, end, id, titleToken } = await searchParams;
  const hasRange = isValidDateString(date) && isValidTimeString(start) && isValidTimeString(end) && start !== end;
  const hasManageLink = !!id && !!titleToken;

  return (
    <main className="mx-auto w-full max-w-md flex-1 px-4 py-16 text-center">
      <div className="text-4xl mb-4">✅</div>
      <h1 className="text-xl font-bold mb-2">予約申請を受け付けました</h1>
      {hasRange && (
        <p className="text-gray-600 mb-6">
          {formatJapaneseDate(date)} {formatTimeRange(start, end)}
        </p>
      )}
      <p className="text-gray-600 mb-8">
        管理者が承認すると予約が確定します。メールアドレスを入力された方には、結果をメールでもお知らせします。
      </p>

      {hasManageLink && (
        <div className="surface mb-8 p-4">
          <Link
            href={`/title/${encodeURIComponent(id)}?token=${encodeURIComponent(titleToken)}`}
            className="button-primary w-full"
          >
            申請状況を確認する
          </Link>
          <p className="mt-3 text-left text-sm leading-relaxed text-slate-600">
            メールを登録されていない方も、リンク先で結果を確認できます。予約を変更できるご本人専用のページです。ブックマークに保存し、他の方には共有しないでください。
          </p>
        </div>
      )}

      <Link
        href={hasRange ? `/day?date=${date}` : "/"}
        className="text-blue-600 hover:underline"
      >
        予約状況に戻る
      </Link>

      <AdminLoginLink />
    </main>
  );
}
