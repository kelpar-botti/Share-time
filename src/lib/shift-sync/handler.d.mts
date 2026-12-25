import type { Firestore } from 'firebase-admin/firestore';

export function createShiftSyncHandler(options: {
  getDb: () => Firestore;
  env?: () => NodeJS.ProcessEnv;
  fetchMonth?: (month: string, configuration: {
    clientId: string;
    email: string;
    password: string;
    expectedStaffCode: string;
  }) => Promise<unknown>;
  clock?: () => Date | string;
}): (request: Request) => Promise<Response>;

export function createShiftRefreshHandler(options: Parameters<typeof createShiftSyncHandler>[0]):
  (request: Request, period: string) => Promise<Response>;
