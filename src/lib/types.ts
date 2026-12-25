export type BookingStatus = "pending" | "approved" | "rejected" | "cancelled";

// "visitor": submitted through the public form, needs admin approval.
// "owner": the admin blocking off their own time (e.g. a part-time job
// shift) directly from the admin schedule page — auto-approved, no visitor.
export type BookingSource = "visitor" | "owner";

export interface Booking {
  id: string;
  date: string; // YYYY-MM-DD (Japan calendar day)
  startTime: string; // HH:mm, inclusive
  endTime: string; // HH:mm, exclusive
  name: string;
  email: string;
  message: string;
  title: string; // 予定名 — short label for the booking, e.g. "歯医者"
  // The requester's consent to ever show the title publicly. Only the
  // requester can change this (via titleToken) for visitor bookings. For
  // owner schedules, the admin is the author and can change both flags.
  titlePublicAllowed: boolean;
  // The title's actual current visibility to other visitors. Only
  // meaningful (and only ever true) when titlePublicAllowed is true — the
  // admin can freely toggle this on/off within that constraint.
  titlePublic: boolean;
  blocksWholeDay?: boolean; // Owner event closes each day it occupies to new visitor bookings.
  timeUnspecified?: boolean; // Owner event with no scheduled start or end time.
  status: BookingStatus;
  source: BookingSource;
  syncProvider?: string;
  approveToken: string;
  rejectToken: string;
  // Lets the requester themselves revisit /title/[id] later and change
  // titlePublicAllowed — a capability the admin does not have.
  titleToken: string;
  createdAt: string; // ISO timestamp
  updatedAt: string; // ISO timestamp
}
