"use server";

import { createHash } from "node:crypto";
import { requireAdmin } from "./admin";
import { getDb } from "./firebase-admin";
import { addDays, todayInJapan } from "./date";

/** Called only after the owner explicitly marks their chosen exercise as done. */
export async function completeCoachTask(day: string, task: string) {
  const session = await requireAdmin();
  const email = session.user?.email;
  const today = todayInJapan();
  if (!email || (day !== today && day !== addDays(today, -1)) ||
    typeof task !== "string" || !/^(music|maimai|video)_(5|10|25|45)$/.test(task)) {
    return { saved: false };
  }
  const owner = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  // One flag per exercise and Japan day. Concurrent saves merge, retries are harmless.
  // No appointments, chat text, prompts, XP values or account details travel with the exercise.
  await getDb().collection("coachActivity").doc(owner).collection("days").doc(day)
    .set({ [task]: true }, { merge: true });
  return { saved: true };
}
