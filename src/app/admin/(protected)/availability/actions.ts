"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin";
import { getDb } from "@/lib/firebase-admin";
import { createClosureService, DayClosureError } from "@/lib/day-availability/closure.mjs";

export type ActionState = { message: string; error?: boolean };

export async function setManualDayClosure(closed: boolean, _state: ActionState, form: FormData): Promise<ActionState> {
  await requireAdmin();
  try {
    const date = form.get("date");
    if (typeof date !== "string") return { error: true, message: "日付を選択してください。" };
    const result = await createClosureService({ db: getDb(), ownerEmail: process.env.ADMIN_EMAIL! }).setDatesClosed([date], closed);
    for (const path of ["/admin/availability", "/", "/day", "/book"]) revalidatePath(path);
    return { message: `${date} ${closed ? "を終日受付停止にしました。" : "の手動停止を解除しました。"}${result.existingBookingCount ? `既存の予定${result.existingBookingCount}件は維持しています。` : ""}` };
  } catch (error) {
    return { error: true, message: error instanceof DayClosureError ? error.message : "処理に失敗しました。少し待ってから再試行してください。" };
  }
}
