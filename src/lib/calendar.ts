// Slice 4: one read-only event feed for the calendar. Every event carries its source record's link; scope is applied here, on the server.
import type { Db } from './db';
import { can, type Actor, isLimited } from './access';
import { tripScope } from './scope';
import { receivables, queueRows } from './reports';
import { listSettlements } from './settlements';
import { addDays } from './delivery';

export type EventKind = 'planned' | 'expected_delivery' | 'actual_delivery' | 'pod_due' | 'client_due' | 'vendor_due';
// state says how the date should be read: planned/expected are forecasts, actual is a recorded fact, deadline/due are policy dates.
export const KIND: Record<EventKind, { label: string; state: 'planned' | 'expected' | 'actual' | 'deadline' }> = {
  planned: { label: 'Planned trip', state: 'planned' }, expected_delivery: { label: 'Expected delivery', state: 'expected' }, actual_delivery: { label: 'Delivered (actual)', state: 'actual' },
  pod_due: { label: 'POD deadline', state: 'deadline' }, client_due: { label: 'Client payment due', state: 'deadline' }, vendor_due: { label: 'Vendor payment due', state: 'deadline' },
};
export interface CalEvent { date: string; kind: EventKind; title: string; detail: string | null; href: string }
export interface Calendar { events: CalEvent[]; missingDate: { count: number; href: string } | null }

/** month is YYYY-MM. */
export async function calendarMonth(db: Db, actor: Actor, month: string, asOf: string): Promise<Calendar> {
  const events = await calendarEvents(db, actor, `${month}-01`, lastDay(month), asOf);
  // An invoice with no client-booked date has no due date: it is counted for its queue, never placed on a day.
  const missing = can(actor, 'report.counts') ? (await queueRows(db, actor, 'clientdate', asOf)).length : null;
  return { events, missingDate: missing === null ? null : { count: missing, href: '/billing?view=clientdate' } };
}

/** Every dated event between two ISO dates (inclusive) that this actor may see. */
export async function calendarEvents(db: Db, actor: Actor, from: string, to: string, asOf: string): Promise<CalEvent[]> {
  const inRange = (d: string | null | undefined): d is string => !!d && d >= from && d <= to;
  const events: CalEvent[] = [];
  const p: unknown[] = []; const w = tripScope(actor, p);
  const base = `from trips t join routes r on r.id=t.route_id join clients c on c.id=t.client_id left join deliveries d on d.trip_id=t.id left join pod_records pod on pod.trip_id=t.id where ${[...w, `t.status <> 'cancelled'`].join(' and ')}`;
  const ref = (x: { lr_no: string | null; hard_lr_ref: string }) => x.lr_no ?? `Draft ${x.hard_lr_ref ?? 'requisition'}`;
  const sel = `t.id, t.lr_no, t.hard_lr_ref, t.trip_date::text trip_date, t.status, c.name client, r.name route, coalesce(t.transit_days, r.transit_days) transit_days, d.delivery_date::text delivery_date, d.id delivery_id, pod.due_date::text pod_due, pod.status pod_status`;
  if (can(actor, 'trip.view')) for (const x of (await db.query(`select ${sel} ${base}`, p)).rows) {
    const title = ref(x); const detail = `${x.client}`; const href = `/trips/${x.id}`;
    if (inRange(x.trip_date)) events.push({ date: x.trip_date, kind: 'planned', title, detail, href });
    if (x.status === 'issued') {
      if (x.delivery_date) { if (inRange(x.delivery_date)) events.push({ date: x.delivery_date, kind: 'actual_delivery', title, detail, href: `${href}?tab=dispatch` }); }
      else if (x.transit_days != null) { const e = addDays(x.trip_date, Number(x.transit_days)); if (inRange(e)) events.push({ date: e, kind: 'expected_delivery', title, detail: `${detail} · trip date + ${x.transit_days} transit day(s)`, href: `${href}?tab=dispatch` }); }
      if (x.pod_due && x.pod_status !== 'accepted' && inRange(x.pod_due)) events.push({ date: x.pod_due, kind: 'pod_due', title, detail, href: `${href}?tab=dispatch` });
    }
  }
  if (can(actor, 'report.money')) {
    for (const r of await receivables(db, actor, asOf)) if (BigInt(r.outstanding) > 0n && inRange(r.due_date)) events.push({ date: r.due_date, kind: 'client_due', title: r.invoice_no, detail: `${r.client_name} · outstanding ${(Number(r.outstanding) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`, href: `/invoices/${r.invoice_id}` });
  }
  if (can(actor, 'settlement.view') && !isLimited(actor)) {
    for (const s of await listSettlements(db, actor)) if (s.status === 'approved' && s.payment_status !== 'paid' && inRange(s.due_date ? String(s.due_date).slice(0, 10) : null)) events.push({ date: String(s.due_date).slice(0, 10), kind: 'vendor_due', title: s.settlement_no, detail: `${s.vendor_name}${s.hold_reason ? ' · on hold' : ''}`, href: `/settlements/${s.id}` });
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
}
function lastDay(month: string) { const [y, m] = month.split('-').map(Number); return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; }
