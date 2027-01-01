// Phase 3: Work queues with age bands, receivable ageing, TMS sales. One predicate per queue feeds the cards, the lists and the Excel export.
import type { Db } from './db';
import { type Actor, can, requireAbility } from './access';
import { clientScope, tripScope } from './scope';
import { addDays, daysBetween } from './delivery';
import { invoiceBalances, fyOf, lrBlockers } from './invoices';

export type QueueKey = 'delivery' | 'pod' | 'ready' | 'blocked' | 'approval' | 'submission' | 'clientdate';
export const QUEUES: Record<QueueKey, { label: string; hint: string; basis: string; unit: 'lr' | 'invoice' }> = {
  delivery: { label: 'Delivery to record', hint: 'Issued LRs with no delivery milestone', basis: 'Age from trip date', unit: 'lr' },
  pod: { label: 'POD pending', hint: 'Delivered or dispatched LRs without an accepted POD', basis: 'Age from actual delivery date (trip date when delivery is missing)', unit: 'lr' },
  ready: { label: 'Ready to invoice', hint: 'Passes every invoicing check (issued, advance cleared or confirmed not needed, required POD accepted) and is not on an active invoice', basis: 'Age from POD acceptance date', unit: 'lr' },
  blocked: { label: 'Blocked', hint: 'Issued LRs not yet invoiceable; each row gives the one reason to fix first and opens the place to fix it', basis: 'Age from POD acceptance, else delivery, else trip date', unit: 'lr' },
  approval: { label: 'Awaiting Finance approval', hint: 'Prepared, waiting for an independent approver', basis: 'Age from invoice preparation', unit: 'invoice' },
  submission: { label: 'Invoices pending submission', hint: 'Approved, no actual send date recorded', basis: 'Age from invoice preparation', unit: 'invoice' },
  clientdate: { label: 'Awaiting client-booked date', hint: 'Sent, but the date the client recorded it is not entered, so there is no due date', basis: 'Age from the send date', unit: 'invoice' },
};
/** Owner-approved bands (P3-12). Start dates per queue are labelled on screen and are validated in dashboard UAT. */
export const BANDS: { key: string; label: string; min: number; max: number }[] = [
  { key: 'b0', label: '0–10 days', min: 0, max: 10 }, { key: 'b1', label: '11–30 days', min: 11, max: 30 }, { key: 'b2', label: '31–45 days', min: 31, max: 45 }, { key: 'b3', label: '46+ days', min: 46, max: Infinity },
];
export const bandOf = (age: number) => BANDS.find((b) => Math.max(0, age) >= b.min && Math.max(0, age) <= b.max)!.key;
/** SLAs are not defined by the owner except POD (the due date). Others show "not configured" rather than a guess. */
export const SLA_DAYS: Record<QueueKey, number | null> = { delivery: null, pod: null, ready: null, blocked: null, approval: null, submission: null, clientdate: null };

export interface QRow { id: string; kind: 'lr' | 'invoice'; ref: string; sub: string | null; client_id: string; client_name: string; route: string | null; age: number; baseDate: string; basis: string; revenue: string | null; lrCount: number; overdue: boolean | null; note: string | null; href: string }

/** The trip tab where a blocking reason is fixed (advance → Advances; POD or delivery → Dispatch & POD). */
export const blockerTab = (reason: string) => /advance|Trip Approval was reopened/i.test(reason) ? 'advances' : /POD|delivery/i.test(reason) ? 'dispatch' : 'overview';

export async function queueRows(db: Db, actor: Actor, q: QueueKey, asOf: string): Promise<QRow[]> {
  requireAbility(actor, 'report.counts');
  const money = can(actor, 'report.money');
  const p: unknown[] = [];
  if (QUEUES[q].unit === 'lr') {
    const w = tripScope(actor, p); w.push(`t.status='issued'`);
    if (q === 'delivery') w.push('d.id is null');
    if (q === 'pod') w.push(`(pod.id is null or pod.status <> 'accepted')`);
    if (q === 'ready') w.push(`pod.status='accepted'`);
    if (q === 'ready' || q === 'blocked') w.push(`not exists (select 1 from invoice_lrs il where il.trip_id=t.id and il.active)`);
    let rows = (await db.query(`select t.id, t.lr_no, t.hard_lr_ref, t.trip_date, t.client_id, c.name client_name, r.name route_name, (t.quote->'components'->>'revenue') revenue,
        d.delivery_date, d.outcome, d.exception_kind, d.exception_cleared_by, pod.status pod_status, pod.due_date, pod.qualifying_received_date, pod.accepted_date, pod.base_source, to_jsonb(t) trip_row
      from trips t join routes r on r.id=t.route_id join clients c on c.id=t.client_id left join deliveries d on d.trip_id=t.id left join pod_records pod on pod.trip_id=t.id
      where ${w.join(' and ')} order by t.lr_no`, p)).rows;
    const held = new Map<string, string>(); // the same check invoice creation uses, so the queue shows exactly why an LR cannot be billed
    if (q === 'ready' || q === 'blocked') { for (const x of rows) { const why = await lrBlockers(db, x.trip_row); if (why.length) held.set(x.id, why[0] + (why.length > 1 ? ` (+${why.length - 1} more)` : '')); } rows = rows.filter((x) => held.has(x.id) === (q === 'blocked')); }
    return rows.map((x) => {
      const base = q === 'delivery' ? x.trip_date : q === 'pod' ? (x.delivery_date ?? x.trip_date) : (x.accepted_date ?? (q === 'blocked' ? x.delivery_date ?? x.trip_date : null));
      const src = q === 'pod' ? (x.delivery_date ? 'actual delivery date' : 'trip date (delivery missing)') : q === 'delivery' ? 'trip date' : 'POD acceptance date';
      const blocked = q === 'blocked' ? held.get(x.id) ?? null : null;
      return { id: x.id, kind: 'lr' as const, ref: x.lr_no, sub: x.hard_lr_ref, client_id: x.client_id, client_name: x.client_name, route: x.route_name, age: daysBetween(base, asOf), baseDate: base, basis: src,
        revenue: money ? x.revenue : null, lrCount: 1, overdue: q === 'pod' ? (x.due_date ? x.due_date < asOf : null) : SLA_DAYS[q] === null ? null : daysBetween(base, asOf) > SLA_DAYS[q]!, note: blocked ?? (q === 'pod' && !x.delivery_date ? `Delivery not recorded yet${x.due_date ? '; the due date is a forecast' : ''}` : q === 'pod' && !x.due_date ? 'POD policy missing' : null), href: `/trips/${x.id}${blocked ? `?tab=${blockerTab(blocked)}` : q === 'pod' || q === 'delivery' ? '?tab=dispatch' : ''}` };
    });
  }
  const w = clientScope(actor, p, 'i.client_id');
  w.push(q === 'approval' ? `i.status='pending_approval'` : q === 'submission' ? `i.status='approved' and i.submitted_on is null` : `i.status='approved' and i.submitted_on is not null and i.client_recorded_on is null`);
  const rows = (await db.query(`select i.id, i.invoice_no, i.client_id, c.name client_name, i.base_paise::text base, i.prepared_on::text prepared,
      i.submitted_on::text sent, (select count(*)::int from invoice_lrs l where l.invoice_id=i.id and l.active) lrs from invoices i join clients c on c.id=i.client_id where ${w.join(' and ')} order by i.invoice_no`, p)).rows;
  return rows.map((x) => ({ id: x.id, kind: 'invoice' as const, ref: x.invoice_no, sub: null, client_id: x.client_id, client_name: x.client_name, route: null, age: daysBetween(q === 'clientdate' ? x.sent : x.prepared, asOf), baseDate: q === 'clientdate' ? x.sent : x.prepared, basis: q === 'clientdate' ? 'send date' : 'preparation date',
    revenue: money ? x.base : null, lrCount: x.lrs, overdue: null, note: q === 'clientdate' ? 'No due date until the client date is entered' : null, href: can(actor, 'invoice.view') ? `/invoices/${x.id}` : '' })); // empty: counted for this role, not openable
}

export interface BandSummary { key: string; label: string; records: number; invoices: number; lrs: number; revenue: string | null }
/** Counts and pre-tax value per band. An invoice covering several LRs counts once as an invoice (its base is its value); LR queues count LRs. */
export function summarize(rows: QRow[], showMoney: boolean): BandSummary[] {
  return BANDS.map((b) => { const r = rows.filter((x) => bandOf(x.age) === b.key); return { key: b.key, label: b.label, records: r.length, invoices: r.filter((x) => x.kind === 'invoice').length, lrs: r.reduce((s, x) => s + x.lrCount, 0), revenue: showMoney ? r.reduce((s, x) => s + BigInt(x.revenue ?? 0), 0n).toString() : null }; });
}

// ---------- receivables ----------
export const AGE_KEYS = ['not_due', 'due_today', 'd1_10', 'd11_20', 'd21_30', 'd31_plus', 'unsent', 'client_date_missing'] as const;
export const AGE_LABEL: Record<string, string> = { not_due: 'Not due', due_today: 'Due today', d1_10: '1–10 days', d11_20: '11–20 days', d21_30: '21–30 days', d31_plus: '31+ days', unsent: 'Approved, not sent', client_date_missing: 'Sent, client date missing', d0_10: '0–10 days' };
/** Days past due -> band. With dueTodayInFirstBand the first overdue band is 0–10 and due today lives in it; otherwise due today is its own band and ageing starts at day 1. */
/** No due date means no overdue bucket: the invoice sits in a pending state that says why. */
export function ageBucket(due: string | null, asOf: string, dueTodayInFirstBand = false, sent = true): string {
  if (!due) return sent ? 'client_date_missing' : 'unsent';
  const d = daysBetween(due, asOf);
  if (d < 0) return 'not_due';
  if (d === 0) return dueTodayInFirstBand ? 'd0_10' : 'due_today';
  if (d <= 10) return dueTodayInFirstBand ? 'd0_10' : 'd1_10';
  if (d <= 20) return 'd11_20'; if (d <= 30) return 'd21_30'; return 'd31_plus';
}
export interface RecRow { invoice_id: string; invoice_no: string; client_id: string; client_name: string; invoice_date: string; submitted_on: string | null; due_date: string | null; days_past_due: number | null; bucket: string; gross: string; outstanding: string; tds: string; bank: string; credits: string; short_payment: boolean; last_follow_up: string | null; next_action: string | null }
export async function receivables(db: Db, actor: Actor, asOf: string, o: { dueTodayInFirstBand?: boolean } = {}): Promise<RecRow[]> {
  requireAbility(actor, 'report.money');
  const p: unknown[] = []; const w = clientScope(actor, p, 'i.client_id'); w.push(`i.status='approved'`);
  const rows = (await db.query(`select i.*, c.name client_name,
      (select comment from collection_followups f where f.invoice_id=i.id order by f.created_at desc limit 1) last_follow_up, (select next_action from collection_followups f where f.invoice_id=i.id order by f.created_at desc limit 1) next_action
    from invoices i join clients c on c.id=i.client_id where ${w.join(' and ')} order by c.name, i.due_date nulls last, i.invoice_no`, p)).rows;
  const out: RecRow[] = []; const balances = await invoiceBalances(db, rows.map((r) => r.id));
  for (const i of rows) {
    const b = balances.get(i.id)!; if (b.outstanding <= 0n) continue;
    out.push({ invoice_id: i.id, invoice_no: i.invoice_no, client_id: i.client_id, client_name: i.client_name, invoice_date: i.invoice_date, submitted_on: i.submitted_on, due_date: i.due_date, days_past_due: i.due_date ? daysBetween(i.due_date, asOf) : null,
      bucket: ageBucket(i.due_date, asOf, o.dueTodayInFirstBand, !!i.submitted_on), gross: b.gross.toString(), outstanding: b.outstanding.toString(), tds: b.tds.toString(), bank: b.bank.toString(), credits: b.credits.toString(), short_payment: b.bank + b.tds > 0n, last_follow_up: i.last_follow_up, next_action: i.next_action });
  }
  return out;
}
export function partyAgeing(rows: RecRow[]) {
  const by = new Map<string, { client_id: string; client_name: string; total: bigint; buckets: Record<string, bigint>; invoices: number }>();
  for (const r of rows) {
    const e = by.get(r.client_id) ?? { client_id: r.client_id, client_name: r.client_name, total: 0n, buckets: {}, invoices: 0 };
    e.total += BigInt(r.outstanding); e.buckets[r.bucket] = (e.buckets[r.bucket] ?? 0n) + BigInt(r.outstanding); e.invoices++; by.set(r.client_id, e);
  }
  return [...by.values()];
}

// ---------- sales and margin ----------
const dim = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** Same calendar day one year earlier; 29 Feb falls back to 28 Feb. */
export function shiftYear(d: string, n: number): string { const y = Number(d.slice(0, 4)) + n; const m = Number(d.slice(5, 7)); const day = Math.min(Number(d.slice(8, 10)), dim(y, m)); return `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`; }
/** First day (IST) of the April–March financial year that contains the date. */
export const fyStart = (d: string) => `${fyOf(d).slice(0, 4)}-04-01`;
const pct = (num: bigint, den: bigint) => (den === 0n ? null : (Number((num * 10000n) / den) / 100).toFixed(2));

/**
 * TMS sales (ex GST): approved invoice base by invoice date plus approved notes by note date (P3-15). Periods are April–March.
 * The month is compared with the same ELAPSED days of the same month last year. Gross margin counts a trip only once vendor settlement is finalised (Phase 4); until then it reports pending.
 */
export async function salesReport(db: Db, actor: Actor, month: string, asOf: string) {
  requireAbility(actor, 'report.money');
  const from = `${month}-01`; const end = `${month}-${String(dim(Number(month.slice(0, 4)), Number(month.slice(5, 7)))).padStart(2, '0')}`;
  const to = asOf < end ? (asOf < from ? from : asOf) : end;
  const one = async (f: string, t: string) => {
    const p1: unknown[] = [f, t]; const w1 = clientScope(actor, p1, 'i.client_id'); const sc1 = w1.length ? ' and ' + w1.join(' and ') : '';
    const inv = (await db.query(`select coalesce(sum(base_paise),0)::text s, count(*)::int n from invoices i where status='approved' and invoice_date between $1 and $2${sc1}`, p1)).rows[0];
    const p2: unknown[] = [f, t]; const w2 = clientScope(actor, p2, 'n.client_id'); const sc2 = w2.length ? ' and ' + w2.join(' and ') : '';
    const nt = (await db.query(`select coalesce(sum(case when kind='credit' then -amount_paise else amount_paise end),0)::text s, count(*)::int n from notes n where status='approved' and tax_treatment='none' and note_date between $1 and $2${sc2}`, p2)).rows[0];
    const p3: unknown[] = [f, t]; const w3 = clientScope(actor, p3, 'i.client_id'); const sc3 = w3.length ? ' and ' + w3.join(' and ') : '';
    const mg = (await db.query(`select count(*)::int lrs, count(sf.id)::int finalised, coalesce(sum(l.base_paise + l.adjustments_paise + coalesce((select sum(case when n.kind='credit' then -n.amount_paise else n.amount_paise end) from notes n where n.trip_id=l.trip_id and n.status='approved'),0)) filter (where sf.id is not null),0)::text rev,
        coalesce(sum(sf.vendor_cost_paise - coalesce((select sum(c.amount_paise) from settlement_carries c join vendor_settlements s on s.id=c.settlement_id where c.trip_id=l.trip_id and c.kind='recovery' and s.status='approved'),0) - coalesce((select sum(k.amount_paise) from carry_collections k where k.trip_id=l.trip_id and k.kind='recovery' and k.status='approved'),0)),0)::text cost
      from invoice_lrs l join invoices i on i.id=l.invoice_id left join settlement_finalisations sf on sf.trip_id=l.trip_id where l.active and i.status='approved' and i.invoice_date between $1 and $2${sc3}`, p3)).rows[0];
    const sales = BigInt(inv.s) + BigInt(nt.s);
    return { invoiceBase: BigInt(inv.s), invoices: inv.n, notesNet: BigInt(nt.s), notes: nt.n, sales, invoicedLrs: mg.lrs as number, finalisedLrs: mg.finalised as number, finalisedRevenue: BigInt(mg.rev), finalisedVendorCost: BigInt(mg.cost) };
  };
  const cur = await one(from, to); const prior = await one(shiftYear(from, -1), shiftYear(to, -1));
  const ytd = await one(fyStart(to), to); const priorYtd = await one(shiftYear(fyStart(to), -1), shiftYear(to, -1));
  const growth = prior.sales === 0n ? null : pct(cur.sales - prior.sales, prior.sales < 0n ? -prior.sales : prior.sales);
  const pt: unknown[] = [from, to]; const wt = tripScope(actor, pt);
  const byClient = (await db.query(`select c.id, c.name label, count(*)::int n from trips t join routes r on r.id=t.route_id join clients c on c.id=t.client_id where t.status='issued' and t.trip_date between $1 and $2 ${wt.length ? 'and ' + wt.join(' and ') : ''} group by c.id, c.name order by c.name`, pt)).rows;
  const pv: unknown[] = [from, to]; const wv = tripScope(actor, pv);
  const byVendor = (await db.query(`select v.id, v.name label, count(*)::int n from trips t join routes r on r.id=t.route_id join vendors v on v.id=t.billing_vendor_id where t.status='issued' and t.trip_date between $1 and $2 ${wv.length ? 'and ' + wv.join(' and ') : ''} group by v.id, v.name order by v.name`, pv)).rows;
  // April to March: each month's sales beside the same month a year earlier (whole months, except the current one which stops at `to`).
  const trend: { month: string; sales: bigint; prior: bigint }[] = [];
  const m0 = Number(fyStart(to).slice(0, 4)) * 12 + 3;
  for (let i = 0; i < 12; i++) {
    const n = m0 + i; const y = Math.floor(n / 12); const m = (n % 12) + 1; const key = `${y}-${String(m).padStart(2, '0')}`; const f = `${key}-01`; const last = `${key}-${dim(y, m)}`;
    const t = f > asOf ? null : last > asOf ? asOf : last;
    trend.push({ month: key, sales: t ? (await one(f, t)).sales : 0n, prior: (await one(shiftYear(f, -1), shiftYear(last, -1))).sales });
  }
  const rec = await receivables(db, actor, asOf);
  const overdue = rec.filter((r) => r.days_past_due !== null && r.days_past_due > 0).reduce((s, r) => s + BigInt(r.outstanding), 0n);
  const showMargin = can(actor, 'report.margin');
  const gm = !showMargin ? { status: 'restricted' as const } : cur.finalisedLrs === 0 ? { status: 'pending' as const, finalisedLrs: 0, invoicedLrs: cur.invoicedLrs }
    : { status: cur.finalisedLrs === cur.invoicedLrs ? 'available' as const : 'partial' as const, finalisedLrs: cur.finalisedLrs, invoicedLrs: cur.invoicedLrs, revenue: cur.finalisedRevenue, vendorCost: cur.finalisedVendorCost, margin: cur.finalisedRevenue - cur.finalisedVendorCost, marginPct: pct(cur.finalisedRevenue - cur.finalisedVendorCost, cur.finalisedRevenue) };
  return { month, from, to, trend, fy: fyOf(to), cur, prior, ytd, priorYtd, growthPct: growth, grossMargin: gm, byClient, byVendor, overdueReceivables: overdue,
    notes: ['Sales exclude GST. Periods run April to March. The month is compared with the same elapsed days last year.', 'Gross margin includes a trip only after its vendor settlement is finalised (Phase 4). Until then it is pending, not estimated.'] };
}

// ---------- Finance work ----------
export async function financeWork(db: Db, actor: Actor, asOf: string) {
  requireAbility(actor, 'report.money');
  const p: unknown[] = []; const w = clientScope(actor, p, 'x.client_id'); const sc = w.length ? ' and ' + w.join(' and ') : '';
  const notes = (await db.query(`select x.id, x.note_no, x.kind, x.amount_paise::text amount, x.invoice_id from notes x where x.status='proposed'${sc}`, p)).rows;
  const pa: unknown[] = []; const wa = tripScope(actor, pa);
  const adj = (await db.query(`select a.id, a.category, a.trip_id, t.lr_no, a.quoted_paise::text amount, a.status, (a.approved_paise - a.reconciled_paise)::text mismatch from adjustments a join trips t on t.id=a.trip_id join routes r on r.id=t.route_id where (a.status='proposed' or (a.status='approved' and a.reconciled_paise is not null and a.approved_paise <> a.reconciled_paise)) ${wa.length ? 'and ' + wa.join(' and ') : ''} order by a.created_at`, pa)).rows;
  const pr: unknown[] = []; const wr = clientScope(actor, pr, 'x.client_id');
  const rev = (await db.query(`select x.id, x.bank_ref, x.bank_paise::text bank from receipts x where x.status='reversal_pending' ${wr.length ? 'and ' + wr.join(' and ') : ''}`, pr)).rows;
  const rec = await receivables(db, actor, asOf);
  return { notesAwaiting: notes, adjustments: adj, reversalsPending: rev, shortPayments: rec.filter((r) => r.short_payment), dueDatePending: rec.filter((r) => r.bucket === 'unsent' || r.bucket === 'client_date_missing') };
}
export { addDays };
