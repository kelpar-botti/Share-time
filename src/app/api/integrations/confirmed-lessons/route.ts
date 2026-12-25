import { drivingRequestAuthorized, readDrivingJson } from "@/lib/driving-integration-http.mjs";
import { schoolBlocks, importCalendar, SCHOOL } from "@/lib/external-calendar.mjs";
import { getDb } from "@/lib/firebase-admin";
import { checkScheduleAlerts } from "@/lib/schedule-alerts";

export const maxDuration = 60;
export async function POST(request: Request) {
  if (request.headers.has("origin") || !drivingRequestAuthorized(request, process.env.DRIVING_LESSON_SYNC_TOKEN)) {
    return new Response(null, {status:401});
  }
  const input = await readDrivingJson(request, 16384);
  if (typeof input?.dryRun !== "boolean") return new Response(null,{status:400});
  try {
    const blocks = schoolBlocks(input, Date.now());
    const report = await importCalendar({db:getDb(), provider:SCHOOL, blocks, owner:process.env.ADMIN_EMAIL!,
      observedAt:Date.parse(input.observedAt), dryRun:input.dryRun});
    if (!input.dryRun) await checkScheduleAlerts();
    return Response.json(report,{headers:{"cache-control":"private, no-store"}});
  } catch {
    return Response.json({ok:false}, {status:422});
  }
}
