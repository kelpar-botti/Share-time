import { getDb } from "@/lib/firebase-admin";
import { after } from "next/server";
import { checkScheduleAlerts } from "@/lib/schedule-alerts";
import { createShiftSyncHandler } from "@/lib/shift-sync/handler.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handle = createShiftSyncHandler({ getDb });

export async function POST(request: Request): Promise<Response> {
  const response = await handle(request);
  if (response.ok && (await response.clone().json()).persisted) after(async () => { await checkScheduleAlerts(); });
  return response;
}
