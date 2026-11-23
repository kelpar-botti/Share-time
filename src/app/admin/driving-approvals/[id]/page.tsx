import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { requireAdmin } from "@/lib/admin";
import { formatJapaneseDate } from "@/lib/date";
import { decideDrivingApproval, isDrivingApprovalId, readDrivingApproval } from "@/lib/driving-approval.mjs";
import { getDb } from "@/lib/firebase-admin";

export const metadata: Metadata = { title: "教習予約の確認 | Share Time", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const STATUS_LABELS = {
  pending: "確認待ち",
  approved: "承認済み",
  rejected: "見送り",
  expired: "確認期限を過ぎました",
};

const jst = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

function clock(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

async function decide(id: string, decision: "approved" | "rejected") {
  "use server";
  await requireAdmin();
  if (!isDrivingApprovalId(id)) notFound();
  await decideDrivingApproval(getDb(), id, decision);
  redirect(`/admin/driving-approvals/${id}`);
}

export default async function DrivingApprovalPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isDrivingApprovalId(id)) notFound();
  const session = await auth();
  if (!session?.user?.email || session.user.email !== process.env.ADMIN_EMAIL) {
    redirect(`/admin/login?returnTo=${encodeURIComponent(`/admin/driving-approvals/${id}`)}`);
  }

  const proposal = await readDrivingApproval(getDb(), id);
  if (!proposal) notFound();

  return <main className="mx-auto w-full max-w-xl flex-1 px-4 py-8 sm:py-12">
    <Link href="/admin" className="button-secondary mb-5">管理画面に戻る</Link>
    <article className="surface space-y-6 p-5 sm:p-8">
      <header>
        <h1 className="text-2xl font-bold text-slate-900">教習予約の確認</h1>
        <p className="mt-2 text-slate-700">{formatJapaneseDate(proposal.date)} {proposal.period}限　{proposal.start}〜{proposal.end}</p>
        <p className="mt-2 text-sm font-medium text-slate-600">{STATUS_LABELS[proposal.status]} · 確認期限 {jst.format(new Date(proposal.expiresAt))}</p>
      </header>
      <section aria-labelledby="shuttle-times">
        <h2 id="shuttle-times" className="font-bold text-slate-900">送迎の予定</h2>
        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-lg bg-slate-50 p-3 text-sm text-slate-700">
          <dt>迎え</dt><dd>{proposal.pickup ?? "未確認"}</dd>
          <dt>教習所に到着</dt><dd>{proposal.arrives}</dd>
          <dt>教習所から出発</dt><dd>{proposal.departs}</dd>
          <dt>送り</dt><dd>{proposal.dropoff ?? "未確認"}</dd>
        </dl>
      </section>
      <section aria-labelledby="current-events">
        <h2 id="current-events" className="font-bold text-slate-900">Share Timeで照合した当日の予定</h2>
        <ul className="mt-2 space-y-1 text-sm text-slate-700">
          {proposal.busy.map(({ start, end }, index) => <li key={`${start}-${end}-${index}`}>{clock(start)}〜{clock(end)}</li>)}
        </ul>
        <Link href={`/day?date=${proposal.date}`} className="mt-2 inline-block text-sm text-blue-700 underline">当日のカレンダーを開く</Link>
      </section>
      {proposal.status === "pending" && <div>
        <p className="mb-3 text-sm leading-6 text-slate-700">承認後に、教習の空きと移動時間を再確認して予約します。</p>
        <div className="flex flex-wrap gap-3">
          <form action={decide.bind(null, id, "approved")}><button className="button-primary" type="submit">この予定で予約を承認</button></form>
          <form action={decide.bind(null, id, "rejected")}><button className="button-secondary" type="submit">見送る</button></form>
        </div>
      </div>}
      {proposal.status === "approved" && <p className="text-sm text-slate-700">予約結果はWorkに届きます。</p>}
    </article>
  </main>;
}
