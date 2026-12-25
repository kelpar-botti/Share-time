import { getDb } from "@/lib/firebase-admin";
import { createShiftRefreshHandler } from "@/lib/shift-sync/handler.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const handle = createShiftRefreshHandler({ getDb });

export async function GET(request: Request, { params }: { params: Promise<{ period: string }> }) {
  return handle(request, (await params).period);
}
