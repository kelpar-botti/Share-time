import "server-only";
import { encode, decode } from "next-auth/jwt";
import { getDb } from "./firebase-admin";
import { calendarBounds, GOOGLE, googleBlocks, importCalendar } from "./external-calendar.mjs";
import { checkScheduleAlerts } from "./schedule-alerts";

export const BUSY_SCOPE = "https://www.googleapis.com/auth/calendar.freebusy";
const salt = "share-time.calendar.access.v1";
const credentials = () => getDb().collection("privateConnections").doc(GOOGLE);
const result = () => getDb().collection("calendarImports").doc(GOOGLE);

export async function connectCalendar(refreshToken: string) {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("Missing auth configuration");
  const token = await encode({ secret, salt, token: { refreshToken }, maxAge: 365 * 86400 });
  await credentials().set({ token, connectedAt: new Date().toISOString() });
  await refreshAndNotify();
}

export async function disconnectCalendar() {
  await credentials().delete();
  return importCalendar({ db: getDb(), provider: GOOGLE, owner: process.env.ADMIN_EMAIL!,
    blocks: [], observedAt: Date.now(), disconnect: true });
}

export async function refreshGoogle() {
  const settings = (await credentials().get()).data();
  if (!settings?.token) return { ok: false, code: "disconnected" };
  const observedAt = Date.now();
  let code = "reconnect";
  try {
    const saved = await decode({ secret: process.env.AUTH_SECRET!, salt, token: settings.token });
    if (typeof saved?.refreshToken !== "string") throw new Error();
    const auth = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST", redirect:"error", cache:"no-store", signal:AbortSignal.timeout(10000),
      body: new URLSearchParams({ client_id:process.env.AUTH_GOOGLE_ID!, client_secret:process.env.AUTH_GOOGLE_SECRET!,
        grant_type:"refresh_token", refresh_token:saved.refreshToken }),
    });
    if (!auth.ok) throw new Error();
    const { access_token } = await auth.json();
    if (!access_token) throw new Error();
    const { start, end } = calendarBounds(observedAt);
    code = "calendar";
    const response = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
      method:"POST", cache:"no-store", redirect:"error", signal:AbortSignal.timeout(15000),
      headers:{ authorization:"Bearer " + access_token, "content-type":"application/json" },
      body:JSON.stringify({timeMin:new Date(start).toISOString(), timeMax:new Date(end).toISOString(),
        timeZone:"Asia/Tokyo", items:[{id:"primary"}]}),
    });
    if (!response.ok) {
      const error = (await response.json()).error;
      if (error?.details?.some((item: {reason?:string}) => item.reason === "SERVICE_DISABLED")) code = "disabled";
      throw new Error();
    }
    const blocks = googleBlocks(await response.json(), observedAt);
    if ((await credentials().get()).data()?.token !== settings.token) return {ok:false,code:"disconnected"};
    return await importCalendar({db:getDb(),owner:process.env.ADMIN_EMAIL!,provider:GOOGLE,observedAt,blocks});
  } catch {
    await result().set({ok:false, code, checkedAt:new Date(observedAt).toISOString()}, {merge:true});
    return {ok:false, code};
  }
}

export async function refreshAndNotify() {
  const calendar = await refreshGoogle();
  const alerts = await checkScheduleAlerts();
  return {calendar, alerts};
}
