import { createHash, timingSafeEqual } from "node:crypto";

export function drivingJson(value, status = 200) {
  return Response.json(value, {
    status, headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}

export function drivingRequestAuthorized(request, token) {
  const authorization = request.headers.get("authorization") ?? "";
  const hash = value => createHash("sha256").update(value).digest();
  return typeof token === "string" && /^[A-Za-z0-9_-]{32,256}$/.test(token)
    && /^Bearer [A-Za-z0-9_-]{32,256}$/.test(authorization)
    && timingSafeEqual(hash(token), hash(authorization.slice(7)));
}

export async function readDrivingJson(request, maxBytes) {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim() !== "application/json"
    || Number(request.headers.get("content-length")) > maxBytes || !request.body) return null;

  const reader = request.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
