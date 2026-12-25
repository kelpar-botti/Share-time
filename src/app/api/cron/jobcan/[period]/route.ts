import { getDb } from "@/lib/firebase-admin";
import { after } from "next/server";
import { checkScheduleAlerts } from "@/lib/schedule-alerts";
import { createShiftRefreshHandler } from "@/lib/shift-sync/handler.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handle = createShiftRefreshHandler({ getDb });

export async function GET(request: Request, { params }: { params: Promise<{ period: string }> }) {
  const response = await handle(request, (await params).period);
  if (response.ok && !new URL(request.url).searchParams.has("preview")) after(async () => { await checkScheduleAlerts(); });
  return response;
}
