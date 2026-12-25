import { drivingRequestAuthorized } from "@/lib/driving-integration-http.mjs";
import { refreshAndNotify } from "@/lib/google-freebusy";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: Request) {
  if (!drivingRequestAuthorized(request, process.env.CRON_SECRET) || request.headers.has("origin")) {
    return new Response(null, {status:401});
  }
  const {calendar, alerts} = await refreshAndNotify();
  return Response.json({synced: calendar.ok, alerts: alerts.status}, {headers:{"cache-control":"no-store"}});
}
