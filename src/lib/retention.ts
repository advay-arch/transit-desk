// Retention windows (Phase 4B). Normal views show the latest 15 months; "Retrieve History" reaches the current FY plus the previous two.
// An unresolved balance is shown across both cutoffs, and is flagged "Old FY" once 12 months have passed since its original FY ended.
import { fyOf } from './time';

export const ACTIVE_MONTHS = 15;
const startYear = (fy: string) => Number(fy.slice(0, 4));
/** First day of the oldest month in the normal view: the current month and the 14 before it. */
export function activeFrom(asOf: string): string {
  const y = Number(asOf.slice(0, 4)), m = Number(asOf.slice(5, 7)) - (ACTIVE_MONTHS - 1);
  const d = new Date(Date.UTC(y, m - 1, 1)); return d.toISOString().slice(0, 10);
}
/** First day of the oldest FY that stays online for retrieval: the current FY plus the previous two. */
export const onlineFrom = (asOf: string): string => `${startYear(fyOf(asOf)) - 2}-04-01`;
export const fyEnd = (fy: string): string => `${startYear(fy) + 1}-03-31`;
export const fyRange = (fy: string): { from: string; to: string } => ({ from: `${startYear(fy)}-04-01`, to: fyEnd(fy) });
/** True once more than 12 months have passed since the original FY ended (FY 2026-27 ended 2027-03-31: flagged from 2028-04-01). */
export function isOldFy(originalFy: string, asOf: string): boolean {
  const limit = `${startYear(originalFy) + 2}-03-31`; return asOf > limit;
}
/** Keeps a row when it is inside the chosen window or still unresolved. `history` widens the window to the online cutoff. */
export function inWindow(date: string, unresolved: boolean, asOf: string, history: boolean): boolean {
  return unresolved || date >= (history ? onlineFrom(asOf) : activeFrom(asOf));
}

export type HistoryWindow = { asOf: string; history: boolean };
/** SQL condition for list queries: unresolved rows always qualify; others must fall inside the window. Pushes its date parameter. */
export function windowSql(col: string, unresolved: string, window: HistoryWindow, params: unknown[]): string {
  params.push(window.history ? onlineFrom(window.asOf) : activeFrom(window.asOf));
  return `(${unresolved} or ${col} >= $${params.length})`;
}
/** A trip is resolved only once its client invoice is paid in full AND its vendor settlement is paid in full. Everything else, including every pre-issue trip, stays visible. */
export const TRIP_UNRESOLVED = (t = 't') => `${t}.status <> 'cancelled' and not (${t}.status = 'issued'
  and exists (select 1 from invoice_lrs l join invoices i on i.id = l.invoice_id where l.trip_id = ${t}.id and l.active and i.status = 'approved' and invoice_outstanding(i.id) <= 0)
  and exists (select 1 from settlement_lrs sl join vendor_settlements s on s.id = sl.settlement_id where sl.trip_id = ${t}.id and sl.active and s.status = 'approved' and settlement_unpaid(s.id) <= 0))`;
