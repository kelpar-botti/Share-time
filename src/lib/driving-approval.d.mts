import type { Firestore } from "firebase-admin/firestore";

export type DrivingApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export type DrivingApproval = {
  id: string;
  date: string;
  period: number;
  start: string;
  end: string;
  pickup: string | null;
  dropoff: string | null;
  arrives: string;
  departs: string;
  expiresAt: string;
  busy: Array<{ start: number; end: number }>;
  status: DrivingApprovalStatus;
};

export function isDrivingApprovalId(value: unknown): value is string;
export function readDrivingApproval(db: Firestore, id: string, now?: Date): Promise<DrivingApproval | null>;
export function decideDrivingApproval(db: Firestore, id: string, decision: "approved" | "rejected", now?: Date): Promise<DrivingApprovalStatus | null>;
export function createDrivingApprovalHandler(options: {
  getDb: () => Firestore;
  env?: () => NodeJS.ProcessEnv;
  clock?: () => Date | string;
}): (request: Request) => Promise<Response>;
