import { createDrivingApprovalHandler } from "@/lib/driving-approval.mjs";
import { getDb } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const handle = createDrivingApprovalHandler({ getDb });

export async function GET(request: Request): Promise<Response> {
  return handle(request);
}

export async function POST(request: Request): Promise<Response> {
  return handle(request);
}
