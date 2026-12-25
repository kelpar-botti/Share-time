import type { Firestore, Transaction, DocumentReference, DocumentData } from 'firebase-admin/firestore';
export type DayAvailability = { date: string; closed: boolean };
export type TimeRange = { date: string; startTime: string; endTime: string };
export class DayClosureError extends Error { code: string; constructor(code: string, message: string); }
export class RangeUnavailableError extends DayClosureError {
  code: 'closed' | 'taken' | 'expired' | 'travel';
  constructor(reason?: 'closed' | 'taken' | 'expired' | 'travel');
}
export const DEFAULT_TRAVEL_BUFFER_MINUTES: 10;
export function getTravelBufferMinutes(db: Firestore, transaction?: Transaction): Promise<number>;
export function getManualClosedDates(db: Firestore, dates: string[]): Promise<string[]>;
export function reservationCalendar(bookings: DocumentData[], manualClosedDates: string[], bufferMinutes: number, respectDayClosure?: boolean): {
  closedDates: Set<string>;
  conflict(range: TimeRange): 'closed' | 'taken' | 'travel' | null;
  freeMinutes(date: string, time: string): number;
};
export function occupiedDates(range: TimeRange): string[];
export function getDayAvailability(db: Firestore, date: string): Promise<DayAvailability>;
export function getDayAvailabilityRange(db: Firestore, startDate: string, endDate: string): Promise<DayAvailability[]>;
export type VisitorGuard = { ref: DocumentReference; date: string; data?: DocumentData };
export function isWholeDayOwnerEvent(booking: DocumentData): boolean;
export function isUntimedOwnerEvent(booking: DocumentData): boolean;
export function readDayGuards(options: { transaction: Transaction; db: Firestore; dates: string[] }): Promise<VisitorGuard[]>;
export function readVisitorRangeGuard(options: { transaction: Transaction; db: Firestore; range: TimeRange; excludeBookingId?: string; respectDayClosure?: boolean; applyTravelBuffer?: boolean }): Promise<VisitorGuard[]>;
export function touchVisitorRangeGuard(transaction: Transaction, guards: VisitorGuard[], now: string): void;
export function createClosureService(options: { db: Firestore; ownerEmail: string; clock?: () => Date | string }): {
  setTravelBufferMinutes(minutes: number): Promise<void>;
  setDatesClosed(dates: string[], closed: boolean): Promise<{ dates: string[]; closed: boolean; changed: boolean; existingBookingCount: number }>;
  listClosedDays(start: string, end: string): Promise<DayAvailability[]>;
  getDayAvailability(date: string): Promise<DayAvailability>;
  getDayAvailabilityRange(start: string, end: string): Promise<DayAvailability[]>;
};
