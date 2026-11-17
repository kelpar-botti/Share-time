import { createDrivingLessonSyncHandler } from "@/lib/driving-lesson-sync.mjs";
import { getDb } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handle = createDrivingLessonSyncHandler({ getDb });

export async function POST(request: Request): Promise<Response> {
  return handle(request);
}
