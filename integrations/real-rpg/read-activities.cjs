// PC-only reader, called by the local RPG with no secret arguments.
// Do not load this adapter in any public Next.js route.
const { createHash } = require("node:crypto");
const { FieldPath } = require("firebase-admin/firestore");

const tasks = ["music", "maimai", "video"].flatMap(source =>
  [5, 10, 25, 45].map(minutes => source + "_" + minutes));

async function readActivities(db, email, since) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || typeof email !== "string" || !email.trim()) {
    throw new Error("configuration");
  }
  const owner = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  const days = db.collection("coachActivity").doc(owner).collection("days");
  const snapshot = await days.orderBy(FieldPath.documentId()).startAt(since).select(...tasks).get();
  const values = [];
  for (const doc of snapshot.docs) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(doc.id)) continue;
    const flags = doc.data();
    for (const key of tasks) if (flags[key] === true) values.push([doc.id, key]);
  }
  return values;
}

async function main() {
  const { loadEnvConfig } = require("@next/env");
  const { cert, initializeApp, deleteApp } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  const path = require("node:path");
  loadEnvConfig(path.resolve(__dirname, "../.."), false, { info() {}, error() {} });
  const env = process.env;
  const app = initializeApp({ credential: cert({
    projectId: env.FIREBASE_PROJECT_ID,
    clientEmail: env.FIREBASE_CLIENT_EMAIL,
    privateKey: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n"),
  }) });
  try {
    const values = await readActivities(getFirestore(app), env.ADMIN_EMAIL, process.argv[2]);
    process.stdout.write(JSON.stringify(values));
  } finally {
    await deleteApp(app);
  }
}

if (require.main === module) main().catch(() => { process.exitCode = 1; });
module.exports = { readActivities };
