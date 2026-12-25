import type { Firestore } from 'firebase-admin/firestore';
import type { PlanBlock } from './free-window';
export const GOOGLE: 'google-freebusy';
export const SCHOOL: 'takasaki-motor-school';
export function calendarBounds(now: number): { start:number; end:number };
export function googleBlocks(data:unknown, now:number): PlanBlock[];
export function schoolBlocks(data:unknown, now:number): PlanBlock[];
export function importCalendar(input:{db:Firestore;provider:typeof GOOGLE|typeof SCHOOL;blocks:PlanBlock[];owner:string;
  observedAt:number;dryRun?:boolean;disconnect?:boolean}):Promise<{
  checkedAt:string;count:number;added:number;removed:number;pending:number;ok:boolean;
}>;
