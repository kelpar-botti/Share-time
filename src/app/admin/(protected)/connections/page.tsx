import Link from "next/link";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { auth, signIn } from "@/auth";
import { requireAdmin } from "@/lib/admin";
import { getDb } from "@/lib/firebase-admin";
import { GOOGLE, SCHOOL } from "@/lib/external-calendar.mjs";
import { BUSY_SCOPE, disconnectCalendar, refreshAndNotify } from "@/lib/google-freebusy";

export const dynamic = "force-dynamic";

async function authorize() {
  "use server";
  await requireAdmin();
  await signIn("google", {redirectTo:"/admin/connections"}, {
    scope:"openid email profile " + BUSY_SCOPE, access_type:"offline", prompt:"consent",
  });
}

async function sync() {
  "use server";
  await requireAdmin();
  await refreshAndNotify();
  revalidatePath("/admin/connections");
}

async function disconnect() {
  "use server";
  await requireAdmin();
  await disconnectCalendar();
  revalidatePath("/admin/connections");
}

function japanTime(value: string) {
  return new Date(value).toLocaleString("ja-JP", {timeZone:"Asia/Tokyo",month:"numeric",day:"numeric",hour:"2-digit",minute:"2-digit"});
}

export default async function Connections() {
  const session = await auth();
  if (!session?.user?.email || session.user.email !== process.env.ADMIN_EMAIL) redirect("/admin/login?returnTo=/admin/connections");
  const db = getDb();
  const [google, school, saved] = await db.getAll(db.collection("calendarImports").doc(GOOGLE),
    db.collection("calendarImports").doc(SCHOOL), db.collection("privateConnections").doc(GOOGLE), {fieldMask:["count","checkedAt","ok","code","pending","connectedAt"]});
  const g = google.data(), s = school.data();
  return <main className="mx-auto max-w-2xl space-y-5 text-sm leading-relaxed text-slate-700">
    <Link className="font-medium text-blue-700" href="/admin">← 予約の管理へ戻る</Link>
    <h1 className="text-2xl font-bold text-slate-900">カレンダー連携・通知</h1>
    <section className="surface space-y-3 p-5">
      <h2 className="section-title">Google カレンダー</h2>
      <p>メインカレンダーの今日から61日間を照合します。「予定あり」の時間帯だけを予約枠から除きます。予定名・説明・参加者は取得しません。Google カレンダーへの書き込みはありません。</p>
      <p className="rounded-xl bg-blue-50 p-3 font-medium text-blue-950">
        {!saved.exists ? "未接続" : g?.ok ? `最終照合 ${japanTime(g.checkedAt)}　${g.count}枠` :
          g?.code === "disabled" ? "Google Cloud で Calendar API を有効にしてから「今すぐ照合」を押してください。" :
          g?.code === "reconnect" ? "Google の接続許可を更新してください。" : "照合できていません。時間を置いて再確認してください。"}
      </p>
      <div className="flex flex-wrap gap-2">
        <form action={authorize}><button className="button-primary">{saved.exists ? "接続許可を更新" : "Google カレンダーを接続"}</button></form>
        {saved.exists && <form action={sync}><button className="button-secondary">今すぐ照合</button></form>}
      </div>
      <p className="text-xs">毎朝4時台に自動照合します。公開カレンダーには時間帯が表示されます。</p>
      {saved.exists && <details><summary className="py-2">連携を停止する</summary>
        <p>保存した接続情報を削除し、Googleから取り込んだ本日以降の予約枠を解除します。</p>
        <form action={disconnect}><button className="button-secondary mt-3 text-red-700">連携を停止して枠を解除</button></form>
      </details>}
    </section>
    <section className="surface space-y-3 p-5">
      <h2 className="section-title">教習所の確定予約</h2>
      <p>予約一覧の学科・技能だけを取り込みます。空き検索・自動予約・変更・取消・送迎手配は行いません。</p>
      <p className="rounded-xl bg-slate-100 p-3">{s?.checkedAt ? `最終照合 ${japanTime(s.checkedAt)}　${s.count}コマ` : "初回の照合待ち"}
        {s && s.pending > 0 && `　${s.pending}件は次の照合で取消を再確認します。`}</p>
      <p className="text-xs">毎日7時台・13時台・19時台に照合します。読み取りに失敗した場合は直前の予定を維持します。</p>
    </section>
    <section className="surface space-y-2 p-5">
      <h2 className="section-title">変更・重複のお知らせ</h2>
      <p>確定勤務の追加・変更・取消や、新たに重なる時間帯を検出したとき、管理者のメールアドレスだけにお知らせします。予定名や予約者の情報は含めません。</p>
    </section>
  </main>;
}
