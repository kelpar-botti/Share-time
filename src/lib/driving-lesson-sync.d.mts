import type { Firestore } from "firebase-admin/firestore";

export function createDrivingLessonSyncHandler(options: {
  getDb: () => Firestore;
  env?: () => NodeJS.ProcessEnv;
  clock?: () => Date | string;
}): (request: Request) => Promise<Response>;
