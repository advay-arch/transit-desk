import { notify, RECIPIENT_ROLES } from './notify';
import type { Quote } from './pricing';
import ExcelJS from 'exceljs';
import type { Db } from './db';
import { type Actor, can, advanceRouting, requireAbility, isSelf, notOwner, isAdmin, loadActor } from './access';
import { conflict, forbidden, invalid, notFound } from './errors';
import { audit } from './audit';
import { findDieselRate } from './fuel';
import { pumpDiscountOn } from './dated';
import { getBankSnapshot } from './masters/vendor';
import { isValidDate, istDate } from './time';
import { formatInr, paiseToRupees, rupeesToPaise } from './money';
import { tripVisible, type Row } from './trips';
import { effectiveSettings } from './workflow';

export const COMPONENTS = ['cash_trf', 'fastag', 'loading', 'unloading', 'bhatta', 'other'] as const;
/** Who an advance decision is waiting on (shown to every role that can see the trip; amounts stay behind advance.view). */
export const ADVANCE_WAITING: Record<string, string> = { draft: 'Operations', returned: 'Operations Manager (revise and resubmit)', finance_review: 'Finance', pending_manager: 'Operations Manager', pending_admin: 'Administrator', pending_finance: 'Finance', approved: 'Finance (put on a sheet)', in_batch: 'Finance checker', verified: 'Finance (record payment)', paid: '—', cancelled: '—' };
export const ADVANCE_LABEL: Record<string, string> = {
  draft: 'Draft', finance_review: 'Finance review', pending_manager: 'Awaiting Operations Manager', pending_admin: 'Awaiting Administrator', pending_finance: 'Back with Finance (final)',
  approved: 'Approved, ready for a sheet', returned: 'Returned', in_batch: 'On a sheet', verified: 'Sheet verified', paid: 'Paid', cancelled: 'Cancelled with the LR',
};

async function ev(db: Db, actor: Actor, advanceId: string, kind: string, from: string | null, to: string | null, reason?: string | null, detail: Row = {}) {
  await db.query('insert into advance_events (org_id, advance_id, kind, from_status, to_status, actor_id, actor_role, reason, detail) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [actor.orgId, advanceId, kind, from, to, actor.employeeId, actor.role, reason?.trim() || null, JSON.stringify(detail)]);
}
const money = (raw: unknown, field: string, e: Record<string, string>): bigint => {
  const s = String(raw ?? '').trim(); if (!s) return 0n;
  const p = rupeesToPaise(s); if (p === null) { e[field] = 'Enter rupees (up to 2 decimals)'; return 0n; } return p;
};

/** Splits `amount` by percentages that total exactly 100, largest remainder, so the parts always sum to the amount. */
export function allocateByPercent(amount: bigint, pcts: Record<string, string>): Record<string, bigint> {
  const keys = Object.keys(pcts); const bps = keys.map((k) => { if (!/^\d+(\.\d{1,2})?$/.test(pcts[k])) throw invalid({ split_pct: 'Percentages must be numbers with up to 2 decimals' }); return BigInt(Math.round(Number(pcts[k]) * 100)); });
  if (bps.reduce((a, b) => a + b, 0n) !== 10000n) throw invalid({ split_pct: 'Percentage allocations must total exactly 100%' });
  const parts = bps.map((b) => (amount * b) / 10000n); let left = amount - parts.reduce((a, b) => a + b, 0n);
  const order = bps.map((b, i) => ({ i, rem: (amount * b) % 10000n })).sort((x, y) => (x.rem > y.rem ? -1 : x.rem < y.rem ? 1 : x.i - y.i));
  for (let k = 0; left > 0n; k = (k + 1) % order.length, left--) parts[order[k].i] += 1n;
  return Object.fromEntries(keys.map((k, i) => [k, parts[i]]));
}

async function tripFor(db: Db, actor: Actor, tripId: string, lock = false): Promise<Row> {
  const t = (await db.query(`select * from trips where id=$1${lock ? ' for update' : ''}`, [tripId])).rows[0];
  if (!t) throw notFound('Trip not found');
  const route = (await db.query('select approval_region, approval_location from routes where id=$1', [t.route_id])).rows[0];
  if (!tripVisible(actor, t, route)) throw notFound('Trip not found');
  return t;
}
async function load(db: Db, actor: Actor, id: string, lock = false): Promise<{ a: Row; t: Row }> {
  const a = (await db.query(`select * from advances where id=$1${lock ? ' for update' : ''}`, [id])).rows[0];
  if (!a) throw notFound('Advance not found');
  return { a, t: await tripFor(db, actor, a.trip_id) };
}

export interface AdvanceInput {
  basis?: 'quote' | 'actual'; basis_amount?: string; basis_reason?: string;
  cash_trf?: string; fastag?: string; loading?: string; unloading?: string; bhatta?: string; other?: string;
  split_pct?: Record<string, string>; // remaining target split by percent (must total 100)
  diesel_litres?: string; pump_id?: string; manual_diesel_rate?: string; manual_diesel_reason?: string;
  reimbursable_toll?: string; reimbursable_unloading?: string;
}
export interface AdvanceOpts { now?: Date; manualDieselPolicy?: boolean }

/** Computes and stores the advance request for an issued trip. Total must equal the target to be submitted; draft shows what is unallocated. */
export async function saveAdvance(db: Db, actor: Actor, tripId: string, raw: AdvanceInput, opts: AdvanceOpts = {}): Promise<Row> {
  requireAbility(actor, 'advance.request');
  const t = await tripFor(db, actor, tripId, true);
  if (t.status === 'trip_submitted' && t.lr_no) throw conflict('The returned advance first needs Trip Approval to re-confirm this trip');
  if (t.status !== 'issued' || !t.quote) throw conflict('An advance can only be requested after the LR is issued');
  const q = t.quote; const e: Record<string, string> = {};
  // P2-02: a fixed LR has no per-LR price. The advance is a % of the vendor amount Finance approved (e.g. 10,000 at 75% = 7,500).
  const fixedAmt = q.fixedNoLrPrice ? (t.fixed_vendor_amount_paise ? BigInt(t.fixed_vendor_amount_paise) : null) : null;
  if (q.fixedNoLrPrice && fixedAmt === null) throw conflict('Finance must approve the vendor amount of this fixed LR before an advance is requested');
  const basis = fixedAmt !== null || raw.basis === 'actual' ? 'actual' : 'quote';
  let basisAmount: bigint;
  if (fixedAmt !== null) basisAmount = fixedAmt;
  else if (basis === 'actual') {
    basisAmount = money(raw.basis_amount, 'basis_amount', e);
    if (basisAmount <= 0n) e.basis_amount = 'Enter the actual vendor amount';
    if (!raw.basis_reason?.trim()) e.basis_reason = 'Give a reason for using the actual amount';
  } else basisAmount = BigInt(q.components.vendorCost);
  if (!q.advance && basis === 'quote') throw conflict('No advance percentage resolves for this trip (set a rate override, client default or category)');
  const pct = q.advance?.pct ?? (fixedAmt !== null ? (await effectiveSettings(db)).advance_policy.fixed_pct : await resolvePctForActual(db, t));
  const pctBp = BigInt(Math.round(Number(pct) * 100));
  // with the manager's break-up the target is not a flat % of freight (see buildQuote)
  const target = q.split && basis === 'quote' && q.advance ? BigInt(q.advance.target) : (basisAmount * pctBp + 5000n) / 10000n;
  const c: Record<string, bigint> = {}; for (const k of COMPONENTS) c[k] = money((raw as any)[k], k, e);

  // Diesel: trip date, pump location and state; pending same-day rate needs Finance review; manual only where policy allows.
  let litres = 0n; let dieselPaise = 0n; let rate: { paise: bigint | null; source: string | null; id: string | null } = { paise: null, source: null, id: null }; let discount = 0n; let pump: Row | undefined;
  const lStr = String(raw.diesel_litres ?? '').trim();
  if (lStr) {
    if (!/^\d+(\.\d{1,2})?$/.test(lStr)) e.diesel_litres = 'Litres must have at most 2 decimals';
    else litres = BigInt(Math.round(Number(lStr) * 100));
  }
  if (litres > 0n && q.noDiesel) e.diesel_litres = 'This business type takes no diesel';
  else if (litres > 0n) {
    pump = raw.pump_id ? (await db.query('select * from petrol_pumps where id=$1 and status=$2', [raw.pump_id, 'active'])).rows[0] : undefined;
    if (!pump) e.pump_id = 'Select an active petrol pump for diesel';
    else {
      const found = await findDieselRate(db, { date: t.trip_date, location: pump.location, state: pump.state });
      if (found.status === 'pending_approval') e.diesel_litres = `The ${t.trip_date} diesel rate for ${pump.location} is awaiting Finance review. Ask Finance to approve it.`;
      else if (found.status === 'approved' || found.status === 'earlier_approved') rate = { paise: BigInt(found.ratePaise!), source: found.status === 'approved' ? `approved ${found.rateDate}` : `latest earlier approved ${found.rateDate}`, id: found.id };
      else if (raw.manual_diesel_rate) {
        if (!opts.manualDieselPolicy) e.diesel_litres = 'No approved diesel rate exists and manual rates are not enabled by policy';
        else if (!raw.manual_diesel_reason?.trim()) e.manual_diesel_reason = 'Give a reason for the manual rate';
        else { const m = rupeesToPaise(raw.manual_diesel_rate); if (!m || m <= 0n) e.manual_diesel_rate = 'Enter a rate per litre'; else rate = { paise: m, source: 'manual', id: null }; }
      } else e.diesel_litres = `No approved diesel rate for ${pump.location}, ${pump.state} on or before ${t.trip_date}`;
      if (rate.paise !== null) {
        dieselPaise = (litres * rate.paise + 50n) / 100n; // litres are in hundredths
        discount = (litres * BigInt(await pumpDiscountOn(db, pump.id, t.trip_date)) + 50n) / 100n; // tracked separately, never netted
      }
    }
  }
  if (raw.split_pct && Object.keys(raw.split_pct).length) {
    const fixed = dieselPaise + Object.values(c).reduce((a, b) => a + b, 0n);
    if (fixed > target) e.split_pct = 'The fixed components already exceed the target';
    else for (const [k, v] of Object.entries(allocateByPercent(target - fixed, raw.split_pct))) { if (!(COMPONENTS as readonly string[]).includes(k)) throw invalid({ split_pct: `Unknown component ${k}` }); c[k] += v; }
  }
  const toll = money(raw.reimbursable_toll, 'reimbursable_toll', e); const rUnload = money(raw.reimbursable_unloading, 'reimbursable_unloading', e);
  if (Object.keys(e).length) throw invalid(e);

  const total = dieselPaise + Object.values(c).reduce((a, b) => a + b, 0n);
  if (total > target) throw invalid({ total: `The components total ${formatInr(total)} which is above the target ${formatInr(target)}` });
  const vendorId = t.billing_vendor_id;
  const existing = (await db.query('select * from advances where trip_id=$1 for update', [tripId])).rows[0];
  if (existing && !['draft', 'returned'].includes(existing.status)) throw conflict('This advance is already in the approval flow');
  const vals = [basis, basisAmount, pct, q.advance?.source ?? (fixedAmt !== null ? 'fixed_amount' : 'actual_basis'), target, (Number(litres) / 100).toFixed(2), rate.paise, rate.source, rate.id, raw.manual_diesel_reason?.trim() || raw.basis_reason?.trim() || null, pump?.id ?? null, dieselPaise, discount, c.cash_trf, c.fastag, c.loading, c.unloading, c.bhatta, c.other, total, total - dieselPaise, vendorId].map((x) => (typeof x === 'bigint' ? x.toString() : x));
  let a: Row;
  if (existing) {
    a = (await db.query(`update advances set basis=$2, basis_amount_paise=$3, pct=$4, pct_source=$5, target_paise=$6, diesel_litres=$7, diesel_rate_paise=$8, diesel_rate_source=$9, diesel_rate_id=$10, diesel_rate_reason=$11, pump_id=$12, diesel_paise=$13, diesel_discount_paise=$14, cash_trf_paise=$15, fastag_paise=$16, loading_paise=$17, unloading_paise=$18, bhatta_paise=$19, other_paise=$20, total_paise=$21, bank_paise=$22, vendor_id=$23, status='draft', revision=revision+1, updated_at=now() where id=$1 returning *`, [existing.id, ...vals])).rows[0];
    // a returned one now belongs to whoever revised it: they submit it, and cannot approve their own figures
    if (existing.status === 'returned') a = (await db.query('update advances set requested_by=$2 where id=$1 returning *', [existing.id, actor.employeeId])).rows[0];
    await db.query(`update reimbursable_actuals set status='rejected', note='superseded by a revised request' where advance_id=$1 and status='staged'`, [existing.id]);
  } else {
    a = (await db.query(`insert into advances (org_id, trip_id, requested_by, basis, basis_amount_paise, pct, pct_source, target_paise, diesel_litres, diesel_rate_paise, diesel_rate_source, diesel_rate_id, diesel_rate_reason, pump_id, diesel_paise, diesel_discount_paise, cash_trf_paise, fastag_paise, loading_paise, unloading_paise, bhatta_paise, other_paise, total_paise, bank_paise, vendor_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25) returning *`, [actor.orgId, tripId, actor.employeeId, ...vals])).rows[0];
  }
  await db.query('update advances set contract_type=$2 where id=$1', [a.id, q.contractType ?? null]); a.contract_type = q.contractType ?? null;
  if (t.advance_zero_at) { await db.query('update trips set advance_zero_by=null, advance_zero_at=null, advance_zero_reason=null where id=$1', [tripId]); await ev(db, actor, a.id, 'zero_advance_withdrawn', null, null, 'An advance was requested'); }
  for (const [kind, amt] of [['toll', toll], ['unloading', rUnload]] as const)
    if (amt > 0n) await db.query(`insert into reimbursable_actuals (org_id, trip_id, advance_id, kind, amount_paise, created_by) values ($1,$2,$3,$4,$5,$6)`, [actor.orgId, tripId, a.id, kind, amt.toString(), actor.employeeId]);
  await ev(db, actor, a.id, existing ? 'revised' : 'created', existing?.status ?? null, 'draft', null, { total: total.toString(), target: target.toString() });
  await audit(db, actor, { entityType: 'advance', entityId: a.id, action: existing ? 'revise' : 'create', scope: { clientId: t.client_id } });
  return { ...a, unallocated_paise: (target - total).toString() };
}
/**
 * Raises the advance from the Operations Manager's cost break-up when the LR is issued, and sends it to Finance.
 * A trip above revenue only gets this far with an Administrator's exception, so it goes to Finance too.
 */
export async function autoAdvance(db: Db, actor: Actor, approver: string, t: Row, q: Quote): Promise<void> {
  const s = q.split; if (!s || t.charges?.no_advance === '1' || !q.advance || BigInt(q.advance.target) <= 0n) return;
  const target = BigInt(q.advance.target); const diesel = BigInt(s.diesel);
  const discount = s.pumpId ? (Number(s.litres) ? (BigInt(Math.round(Number(s.litres) * 100)) * BigInt(await pumpDiscountOn(db, s.pumpId, t.trip_date)) + 50n) / 100n : 0n) : 0n;
  // recorded against whoever raised the trip, so the approver stays free to approve it; if it is returned, whoever enters the trip's costs corrects it
  const requestedBy = (await loadActor(db, t.created_by).catch(() => null))?.status === 'active' ? t.created_by : approver;
  const a = (await db.query(`insert into advances (org_id, trip_id, requested_by, basis, basis_amount_paise, pct, pct_source, target_paise, diesel_litres, diesel_rate_paise, diesel_rate_source, diesel_rate_id, pump_id, diesel_paise, diesel_discount_paise, cash_trf_paise, fastag_paise, loading_paise, unloading_paise, bhatta_paise, other_paise, total_paise, bank_paise, vendor_id, contract_type, status)
    values ($1,$2,$3,'quote',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$7,$21,$22,$23,$24) returning *`,
    [actor.orgId, t.id, requestedBy, q.components.vendorCost, q.advance.pct, q.advance.source, target.toString(), s.litres, s.ratePaise, s.rateSource, s.rateId, s.pumpId, s.diesel, discount.toString(), s.cashTrf, s.fastag, s.loading, s.unloading, s.bhatta, s.other, (target - diesel).toString(), t.billing_vendor_id, q.contractType ?? null, 'finance_review'])).rows[0];
  await ev(db, actor, a.id, 'created', null, 'draft', 'Raised from the cost break-up', { total: a.total_paise, target: a.target_paise });
  await ev(db, actor, a.id, 'submitted', 'draft', 'finance_review');
  await audit(db, actor, { entityType: 'advance', entityId: a.id, action: 'create', scope: { clientId: t.client_id } });
}
async function resolvePctForActual(db: Db, t: Row): Promise<string> {
  const c = (await db.query('select default_advance_pct from clients where id=$1', [t.client_id])).rows[0];
  const r = t.quote?.advance?.pct ?? c?.default_advance_pct;
  if (r == null) throw conflict('No advance percentage resolves for this trip');
  return String(r);
}

export async function submitAdvance(db: Db, actor: Actor, id: string): Promise<Row> {
  requireAbility(actor, 'advance.request');
  const { a, t } = await load(db, actor, id, true);
  if (!['draft', 'returned'].includes(a.status)) throw conflict('This advance has already been submitted');
  if (t.status !== 'issued') throw conflict('The returned advance first needs Trip Approval to re-confirm this trip');
  if (a.status !== 'returned' && notOwner(actor, a.requested_by)) throw forbidden('Only the requester can submit this advance'); // a returned one goes back to whoever enters the trip's costs
  if (BigInt(a.total_paise) !== BigInt(a.target_paise)) throw invalid({ total: `Components total ${formatInr(a.total_paise)} but the target is ${formatInr(a.target_paise)}. Allocate the difference.` });
  if (BigInt(a.total_paise) <= 0n) throw invalid({ total: 'There is no advance to request' });
  return move(db, actor, a, t, 'finance_review', 'submitted');
}
/** Q2: the approval limit is per trip, set in Settings, and counts the cumulative approved advance on the trip. Above it, or with no limit set, the advance goes to the Manager then the Administrator. */
export async function tripRouting(db: Db, a: Row) {
  const x = (await effectiveSettings(db)).advance_policy.trip_limit; const limit = x ? rupeesToPaise(x) : null;
  const prior = BigInt((await db.query(`select coalesce(sum(total_paise),0)::text s from advances where trip_id=$1 and id<>$2 and status in ('approved','in_batch','verified','paid')`, [a.trip_id, a.id])).rows[0].s);
  const cumulative = prior + BigInt(a.total_paise);
  return { route: advanceRouting(limit, cumulative), limit, cumulative };
}
async function move(db: Db, actor: Actor, a: Row, t: Row, to: string, kind: string, reason?: string | null, set = '') {
  const r = (await db.query(`update advances set status=$2, updated_at=now()${set} where id=$1 returning *`, [a.id, to])).rows[0];
  await ev(db, actor, a.id, kind, a.status, to, reason);
  await audit(db, actor, { entityType: 'advance', entityId: a.id, action: kind, from: a.status, to, reason, scope: { clientId: t.client_id } });
  return r as Row;
}
const needReason = (reason?: string) => { if (!reason?.trim()) throw invalid({ reason: 'Give a reason' }); };
const notRequester = (actor: Actor, a: Row) => { if (isSelf(actor, a.requested_by)) throw forbidden('You requested this advance, so you cannot approve it'); };

/** What was returned is approved again by the person it went back to, not by the Administrator from above. */
async function refuseReturnedAdvance(db: Db, actor: Actor, a: Row) {
  const last = (await db.query('select kind from advance_events where advance_id=$1 order by id desc limit 1', [a.id])).rows[0]?.kind;
  if (isAdmin(actor) && ['manager_returned', 'admin_returned'].includes(last)) throw conflict('This advance was returned for correction. It can be approved only after it is sent forward again.');
}
/** Finance: within the direct limit accept or return; above it (or blank limit with a positive amount) escalate. After Admin it comes back for final acceptance. */
export async function financeDecide(db: Db, actor: Actor, id: string, decision: 'accept' | 'return' | 'escalate', reason?: string): Promise<Row> {
  requireAbility(actor, 'advance.finance');
  const { a, t } = await load(db, actor, id, true);
  notRequester(actor, a);
  if (!['finance_review', 'pending_finance'].includes(a.status)) throw conflict('This advance is not with Finance');
  if (decision === 'return') { needReason(reason); return move(db, actor, a, t, 'returned', 'finance_returned', reason); } // at every stage: straight back to the requester
  const route = await tripRouting(db, a);
  if (a.status === 'pending_finance') {
    if (decision === 'escalate') throw conflict('The advance has already been through the escalation chain');
    return move(db, actor, a, t, 'approved', 'finance_final_accepted', reason);
  }
  if (decision === 'accept') {
    await refuseReturnedAdvance(db, actor, a);
    if (route.route === 'escalate' && !isAdmin(actor)) throw forbidden(`This trip's cumulative advance ${formatInr(route.cumulative)} is ${route.limit === null ? 'above no configured per-trip limit (the limit is not set)' : `above the per-trip limit ${formatInr(route.limit)}`}. Escalate it to the Operations Manager.`);
    return move(db, actor, a, t, 'approved', 'finance_accepted', reason);
  }
  if (route.route !== 'escalate') throw conflict('This advance is within the per-trip limit. Accept or return it.');
  return move(db, actor, a, t, 'pending_manager', 'escalated_to_manager', reason);
}
export async function managerDecide(db: Db, actor: Actor, id: string, decision: 'approve' | 'return', reason?: string): Promise<Row> {
  requireAbility(actor, 'advance.manager');
  const { a, t } = await load(db, actor, id, true);
  notRequester(actor, a);
  if (a.status !== 'pending_manager') throw conflict('This advance is not awaiting the Operations Manager');
  if (decision === 'return') { needReason(reason); return move(db, actor, a, t, 'returned', 'manager_returned', reason); }
  await refuseReturnedAdvance(db, actor, a);
  return move(db, actor, a, t, 'pending_admin', 'manager_approved', reason);
}
export async function adminDecide(db: Db, actor: Actor, id: string, decision: 'approve' | 'return', reason?: string): Promise<Row> {
  requireAbility(actor, 'advance.admin');
  const { a, t } = await load(db, actor, id, true);
  notRequester(actor, a);
  if (a.status !== 'pending_admin') throw conflict('This advance is not awaiting the Administrator');
  if (decision === 'return') { needReason(reason); return move(db, actor, a, t, 'returned', 'admin_returned', reason); }
  return move(db, actor, a, t, 'pending_finance', 'admin_approved', reason);
}
export async function reviewReimbursable(db: Db, actor: Actor, id: string, decision: 'accepted' | 'rejected'): Promise<Row> {
  requireAbility(actor, 'advance.finance');
  const r = (await db.query(`update reimbursable_actuals set status=$2, reviewed_by=$3, reviewed_at=now() where id=$1 and status='staged' returning *`, [id, decision, actor.employeeId])).rows[0];
  if (!r) throw conflict('This item is not staged');
  if (decision === 'accepted') { // proposed only: Finance still verifies it against the contract or client approval before it reaches an invoice
    const t = (await db.query('select quote from trips where id=$1', [r.trip_id])).rows[0];
    if (r.kind === 'unloading' && BigInt(t.quote?.components?.charges?.unloading ?? 0) > 0n) throw conflict('Unloading is already in this LR\'s revenue, so accepting this would bill the client twice. Reject it, or propose a separate extra amount.');
    await db.query(`insert into adjustments (org_id, trip_id, category, client_effect, client_amount_paise, quoted_paise, reason, event_key, proposed_by) values ($1,$2,$3,'charge',$4,$4,$5,$6,$7)`,
      [actor.orgId, r.trip_id, r.kind === 'toll' ? 'fastag_toll' : r.kind, r.amount_paise, `Client-reimbursable ${r.kind} from the advance request`, `reimb:${r.id}`, r.created_by]);
  }
  await audit(db, actor, { entityType: 'reimbursable_actual', entityId: id, action: decision });
  return r;
}

// ---------- reads ----------
export async function listAdvances(db: Db, actor: Actor, f: { status?: string; q?: string } = {}) {
  requireAbility(actor, 'advance.view');
  const w: string[] = []; const p: any[] = [];
  if (f.status) { p.push(f.status); w.push(`a.status = $${p.length}`); }
  if (f.q?.trim()) { p.push(`%${f.q.trim().toLowerCase()}%`); w.push(`(lower(t.lr_no) like $${p.length} or lower(t.hard_lr_ref) like $${p.length} or lower(ven.name) like $${p.length})`); }
  const rows = (await db.query(`select a.*, t.lr_no, t.trip_no, t.hard_lr_ref, t.trip_date, t.client_id, t.route_id, t.review_manager_id, t.created_by, t.requisition_reviewed_by, c.name client_name, ven.name vendor_name, r.approval_region, r.approval_location from advances a join trips t on t.id=a.trip_id join clients c on c.id=t.client_id join vendors ven on ven.id=a.vendor_id join routes r on r.id=t.route_id ${w.length ? 'where ' + w.join(' and ') : ''} order by a.updated_at desc`, p)).rows;
  return rows.filter((x) => tripVisible(actor, x, { approval_region: x.approval_region, approval_location: x.approval_location }));
}
export async function eligibleLrs(db: Db, actor: Actor) {
  requireAbility(actor, 'advance.view');
  const rows = (await db.query(`select t.id, t.lr_no, t.hard_lr_ref, t.trip_date, t.client_id, t.review_manager_id, t.created_by, t.requisition_reviewed_by, t.quote, c.name client_name, r.approval_region, r.approval_location from trips t join clients c on c.id=t.client_id join routes r on r.id=t.route_id where t.status='issued' and not exists (select 1 from advances a where a.trip_id=t.id) order by t.issued_at desc`)).rows;
  return rows.filter((x) => tripVisible(actor, x, x)).map((x) => ({ ...x, target: x.quote?.advance?.target ?? null }));
}
export async function getAdvance(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'advance.view');
  const { a, t } = await load(db, actor, id);
  const events = (await db.query(`select e.*, emp.full_name actor_name from advance_events e left join employees emp on emp.id=e.actor_id where e.advance_id=$1 order by e.id`, [id])).rows;
  const reimbursables = (await db.query('select * from reimbursable_actuals where advance_id=$1 order by created_at', [id])).rows;
  const route = routeFor(actor, a);
  return { advance: a, trip: t, events, reimbursables, routing: (await tripRouting(db, a)).route, ...route };
}
const routeFor = (actor: Actor, a: Row) => ({ canFinance: can(actor, 'advance.finance') && notOwner(actor, a.requested_by), canManager: can(actor, 'advance.manager'), canAdmin: can(actor, 'advance.admin') });

// ---------- batches ----------
export async function createBatch(db: Db, actor: Actor, raw: { sheetDate?: string; advanceIds: string[] }, now = new Date()): Promise<Row> {
  requireAbility(actor, 'advance.prepare');
  const date = raw.sheetDate || istDate(now);
  if (!isValidDate(date)) throw invalid({ sheetDate: 'Enter a valid sheet date' });
  if (!raw.advanceIds?.length) throw invalid({ advanceIds: 'Select at least one approved advance' });
  const adv = (await db.query(`select * from advances where id = any($1) for update`, [raw.advanceIds])).rows;
  if (adv.length !== new Set(raw.advanceIds).size) throw notFound('One of the advances was not found');
  for (const a of adv) { await load(db, actor, a.id); if (a.status !== 'approved') throw conflict(`An advance is ${ADVANCE_LABEL[a.status].toLowerCase()}; only approved advances can be added to a sheet`); }
  const n = Number((await db.query(`select count(*)::int n from advance_batches where org_id=$1 and sheet_date=$2`, [actor.orgId, date])).rows[0].n) + 1;
  const b = (await db.query(`insert into advance_batches (org_id, batch_no, sheet_date, prepared_by) values ($1,$2,$3,$4) returning *`, [actor.orgId, `ADV-${date.replace(/-/g, '')}-${String(n).padStart(2, '0')}`, date, actor.employeeId])).rows[0];
  for (const a of adv) {
    await db.query(`insert into advance_batch_rows (org_id, batch_id, advance_id, vendor_id, total_paise, diesel_paise, bank_paise, allocation_revision) values ($1,$2,$3,$4,$5,$6,$7,$8)`, [actor.orgId, b.id, a.id, a.vendor_id, a.total_paise, a.diesel_paise, a.bank_paise, a.revision]);
    await db.query(`update advances set status='in_batch', updated_at=now() where id=$1`, [a.id]);
    await ev(db, actor, a.id, 'batched', 'approved', 'in_batch', null, { batch: b.batch_no });
  }
  await audit(db, actor, { entityType: 'advance_batch', entityId: b.id, action: 'create', detail: { count: adv.length } });
  return b;
}
/** A sheet pays several clients' LRs with one total, so someone limited to some clients sees it only when every LR on it is theirs. `b` is the sheet's alias. */
export function sheetScope(actor: Actor, params: unknown[], b = 'b'): string {
  if (!actor.assignedClientIds.length) return 'true';
  params.push(actor.assignedClientIds);
  return `not exists (select 1 from advance_batch_rows sr join advances sa on sa.id=sr.advance_id join trips st on st.id=sa.trip_id where sr.batch_id=${b}.id and st.client_id <> all($${params.length}))`;
}
async function loadSheet(db: Db, actor: Actor, id: string, lock = false): Promise<Row> {
  const p: unknown[] = [id]; const b = (await db.query(`select b.* from advance_batches b where b.id=$1 and ${sheetScope(actor, p)}${lock ? ' for update of b' : ''}`, p)).rows[0];
  if (!b) throw notFound('Sheet not found');
  return b;
}
async function sheetOfPayment(db: Db, actor: Actor, paymentId: string) {
  const p = (await db.query('select batch_id from advance_payments where id=$1', [paymentId])).rows[0]; if (!p) throw notFound('Payment not found');
  if (p.batch_id) await loadSheet(db, actor, p.batch_id);
}
export async function getBatch(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'advance.view');
  if (!can(actor, 'advance.prepare') && !can(actor, 'advance.verify') && !can(actor, 'advance.utr')) throw forbidden('Advance sheets are restricted to Finance');
  const b = await loadSheet(db, actor, id);
  const rows = (await db.query(`select br.*, a.trip_id, t.lr_no, t.hard_lr_ref, t.trip_date, t.client_id, v.number vehicle_number, rt.name route_name, ven.name vendor_name, a.diesel_litres, a.diesel_discount_paise, a.status advance_status
    from advance_batch_rows br join advances a on a.id=br.advance_id join trips t on t.id=a.trip_id join vehicles v on v.id=t.vehicle_id join routes rt on rt.id=t.route_id join vendors ven on ven.id=br.vendor_id where br.batch_id=$1 order by ven.name, t.lr_no`, [id])).rows;
  type Group = { vendorId: string; vendor: string; total: bigint; diesel: bigint; bank: bigint; rows: Row[] };
  const groups = new Map<string, Group>();
  for (const r of rows) { const g: Group = groups.get(r.vendor_id) ?? { vendorId: r.vendor_id, vendor: r.vendor_name, total: 0n, diesel: 0n, bank: 0n, rows: [] }; g.total += BigInt(r.total_paise); g.diesel += BigInt(r.diesel_paise); g.bank += BigInt(r.bank_paise); g.rows.push(r); groups.set(r.vendor_id, g); }
  const payments = (await db.query(`select p.*, (select json_agg(json_build_object('advance_id', pa.advance_id, 'amount_paise', pa.amount_paise)) from payment_allocations pa where pa.payment_id=p.id) allocations from advance_payments p where p.batch_id=$1 order by p.recorded_at`, [id])).rows;
  return { batch: b, groups: [...groups.values()], payments };
}
export const SHEET_LABEL: Record<string, string> = { draft: 'Waiting for a checker', verified: 'Verified, to pay', paid: 'Paid', returned: 'Returned' };
const masked = (snap: Row) => ({ bankRevision: snap.bankRevision, accountHolder: snap.accountHolder, ifsc: snap.ifsc, bankName: snap.bankName, accountType: snap.accountType, accountLast4: String(snap.accountNumber).slice(-4) });

/** Independent checker. Verification freezes the payee snapshot (revision + hash) and the allocation revision; later bank or allocation edits cannot change what was verified. */
export async function verifyBatch(db: Db, actor: Actor, id: string, decision: 'verify' | 'return', reason?: string): Promise<Row> {
  requireAbility(actor, 'advance.verify');
  const b = await loadSheet(db, actor, id, true);
  if (b.status !== 'draft' && !(b.status === 'verified' && decision === 'return')) throw conflict(`This sheet is already ${b.status}`);
  if (b.status === 'verified' && (await db.query(`select 1 from advance_payments where batch_id=$1 and status='recorded'`, [id])).rowCount) throw conflict('A payment is already recorded on this sheet');
  if (isSelf(actor, b.prepared_by)) throw forbidden('The preparer cannot verify their own sheet. A different Finance checker must verify it.');
  const rows = (await db.query('select br.*, a.revision cur_rev, a.status from advance_batch_rows br join advances a on a.id=br.advance_id where br.batch_id=$1', [id])).rows;
  if (decision === 'return') {
    needReason(reason);
    // the bank may already have the file: a second sheet for the same LRs could pay the vendor twice
    const sent = (await db.query(`select bb.batch_no from bank_batch_lines l join bank_batches bb on bb.id=l.batch_id where l.advance_batch_id=$1 and l.active and bb.status='released' limit 1`, [id])).rows[0];
    if (sent) throw conflict(`Bank file ${sent.batch_no} for this sheet has been downloaded, so the bank may already be paying it. Record the payment, or cancel that bank batch first if the file was never uploaded.`);
    for (const r of rows) { await db.query(`update advances set status='approved', updated_at=now() where id=$1`, [r.advance_id]); await ev(db, actor, r.advance_id, 'sheet_returned', r.status, 'approved', reason); }
    await db.query('delete from advance_batch_rows where batch_id=$1', [id]);
    const out = (await db.query(`update advance_batches set status='returned', return_reason=$2, verified_by=$3, verified_at=now() where id=$1 returning *`, [id, reason, actor.employeeId])).rows[0];
    await audit(db, actor, { entityType: 'advance_batch', entityId: id, action: 'return', reason });
    return out;
  }
  for (const r of rows) {
    if (r.cur_rev !== r.allocation_revision) throw conflict('An advance changed after it was put on this sheet. Return the sheet and rebuild it.');
    let payee: Row | null = null; let hash: string | null = null;
    if (BigInt(r.bank_paise) > 0n) {
      const snap = await getBankSnapshot(db, actor, r.vendor_id);
      if (!snap) throw invalid({ payee: `${(await db.query('select name from vendors where id=$1', [r.vendor_id])).rows[0]?.name ?? 'A vendor on this sheet'} has no bank details. Open Vendors, choose this vendor, save the bank details, then verify again.` });
      payee = masked(snap); hash = snap.hash;
    }
    await db.query(`update advance_batch_rows set payee=$2, payee_hash=$3 where id=$1`, [r.id, payee ? JSON.stringify(payee) : null, hash]);
    await db.query(`update advances set status='verified', updated_at=now() where id=$1`, [r.advance_id]);
    await ev(db, actor, r.advance_id, 'sheet_verified', 'in_batch', 'verified');
  }
  const out = (await db.query(`update advance_batches set status='verified', verified_by=$2, verified_at=now() where id=$1 returning *`, [id, actor.employeeId])).rows[0];
  await audit(db, actor, { entityType: 'advance_batch', entityId: id, action: 'verify', detail: { rows: rows.length } });
  return out;
}

/** Internal Excel: one row per LR, grouped vendor totals, exact paise. Bank detail is masked (last 4 only). */
export async function batchWorkbook(db: Db, actor: Actor, id: string): Promise<Buffer> {
  if (!can(actor, 'advance.prepare') && !can(actor, 'advance.verify')) throw forbidden('Exporting advance sheets is restricted to Finance');
  const { batch, groups } = await getBatch(db, actor, id);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Advance sheet');
  ws.addRow([`Advance sheet ${batch.batch_no}`, `Sheet date ${batch.sheet_date}`, `Status ${batch.status}`, 'INTERNAL - synthetic staging data']);
  ws.addRow([]);
  ws.addRow(['LR', 'Hard-copy LR', 'Trip date', 'Vehicle', 'Vendor', 'Diesel (L)', 'Diesel ₹', 'Bank ₹', 'Total ₹', 'Payee bank (masked)']);
  for (const g of groups) {
    for (const r of g.rows) ws.addRow([r.lr_no, r.hard_lr_ref, r.trip_date, r.vehicle_number, r.vendor_name, Number(r.diesel_litres), paiseToRupees(r.diesel_paise), paiseToRupees(r.bank_paise), paiseToRupees(r.total_paise), r.payee ? `${r.payee.bankName} ****${r.payee.accountLast4}` : '']);
    ws.addRow([`Vendor total — ${g.vendor}`, '', '', '', '', '', paiseToRupees(g.diesel), paiseToRupees(g.bank), paiseToRupees(g.total)]).font = { bold: true };
  }
  ws.getColumn(7).numFmt = '@'; ws.getColumn(8).numFmt = '@'; ws.getColumn(9).numFmt = '@'; // exact paise as text, never floats
  await audit(db, actor, { entityType: 'advance_batch', entityId: id, action: 'export' });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------- synthetic payment recording (no bank API, no money moves) ----------
export interface PaymentInput { vendorId: string; utr?: string; paidOn: string; amount?: string; shortTreatment?: string }
const UTR_IN_FNF = 'This UTR is already recorded against a vendor F&F payment';
const utrInFnf = async (db: Db, utr: string) => !!(await db.query('select 1 from settlement_payments where upper(utr)=$1', [utr])).rowCount;
/** Records an actual payment for one vendor group on a verified sheet. One UTR covers every LR allocation of the group. */
export async function recordPayment(db: Db, actor: Actor, batchId: string, raw: PaymentInput, now = new Date()): Promise<Row> {
  requireAbility(actor, 'advance.utr');
  const b = await loadSheet(db, actor, batchId, true);
  if (b.status !== 'verified') throw conflict('Payments can only be recorded on a verified sheet');
  const rows = (await db.query(`select br.*, a.status from advance_batch_rows br join advances a on a.id=br.advance_id where br.batch_id=$1 and br.vendor_id=$2`, [batchId, raw.vendorId])).rows;
  if (!rows.length) throw invalid({ vendorId: 'This vendor is not on the sheet' });
  if ((await db.query(`select 1 from advance_payments where batch_id=$1 and vendor_id=$2 and status='recorded'`, [batchId, raw.vendorId])).rowCount) throw conflict('A payment is already recorded for this vendor on this sheet');
  const e: Record<string, string> = {};
  if (!isValidDate(raw.paidOn)) e.paidOn = 'Enter a valid payment date';
  else if (raw.paidOn > istDate(now)) e.paidOn = 'The payment date cannot be in the future';
  else if (raw.paidOn < istDate(new Date(b.verified_at))) e.paidOn = 'The payment date cannot be before the sheet was verified';
  const expected = rows.reduce((s, r) => s + BigInt(r.bank_paise), 0n);
  const settled = (await db.query(`select 1 from settlement_lrs where active and trip_id in (select trip_id from advances where id = any($1))`, [rows.map((r) => r.advance_id)])).rowCount;
  const diesel = expected === 0n;
  const utr = String(raw.utr ?? '').trim().toUpperCase();
  let paid = expected; const how = String(raw.shortTreatment ?? '');
  if (!diesel) {
    if (!/^[A-Z0-9]{8,30}$/.test(utr)) e.utr = 'Enter the UTR: 8 to 30 letters and digits';
    const amt = rupeesToPaise(String(raw.amount ?? ''));
    if (amt === null) e.amount = 'Enter the amount paid in rupees';
    else if (amt > expected) e.amount = `Amount ${formatInr(amt)} is more than the calculated ${formatInr(expected)} for this vendor`;
    else if (amt <= 0n) e.amount = 'Enter the amount paid in rupees';
    else { paid = amt; if (amt < expected && settled) e.amount = `The vendor F&F already took the full ${formatInr(expected)} off, so the full amount must be paid`; else if (amt < expected && !['discount', 'later'].includes(how)) e.short_treatment = `This is ${formatInr(expected - amt)} less than the calculated ${formatInr(expected)}: say whether it is a discount or will be paid later`; }
    if (!e.utr && await utrInFnf(db, utr)) e.utr = UTR_IN_FNF;
  } else if (utr) e.utr = 'A diesel-only receipt has no bank payment, so it takes no UTR';
  if (Object.keys(e).length) throw invalid(e);
  if (!diesel) { // the payee must still be the one the checker verified
    const snap = await getBankSnapshot(db, actor, raw.vendorId);
    if (!snap || snap.hash !== rows[0].payee_hash) throw conflict('The vendor\'s bank details changed after verification. Return the sheet so a checker can verify the new details.');
  }
  let p: Row;
  await db.query('savepoint pay');
  try {
    p = (await db.query(`insert into advance_payments (org_id, batch_id, vendor_id, utr, paid_on, amount_paise, kind, recorded_by, short_paise, short_treatment) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [actor.orgId, batchId, raw.vendorId, diesel ? null : utr, raw.paidOn, paid.toString(), diesel ? 'diesel_only' : 'bank', actor.employeeId, (expected - paid).toString(), paid < expected ? how : null])).rows[0];
  } catch (err: any) { await db.query('rollback to savepoint pay'); if (err.code === '23505' && String(err.constraint).includes('utr')) throw invalid({ utr: 'This UTR is already recorded against another payment' }); throw err; }
  let left = paid; // LRs are filled in order, so any shortfall falls on the last ones
  for (const r of rows) {
    const got = left < BigInt(r.bank_paise) ? left : BigInt(r.bank_paise); left -= got;
    await db.query(`insert into payment_allocations (org_id, payment_id, batch_row_id, advance_id, amount_paise, discount_paise) values ($1,$2,$3,$4,$5,$6)`, [actor.orgId, p.id, r.id, r.advance_id, got.toString(), (how === 'discount' ? BigInt(r.bank_paise) - got : 0n).toString()]);
    await db.query(`update advances set status='paid', updated_at=now() where id=$1`, [r.advance_id]);
    await ev(db, actor, r.advance_id, diesel ? 'diesel_receipt_recorded' : 'payment_recorded', 'verified', 'paid', null, { utr: diesel ? null : utr, paidOn: raw.paidOn, amount: got.toString(), ...(got < BigInt(r.bank_paise) ? { short: how } : {}) });
  }
  if (!(await db.query(`select 1 from advance_batch_rows br join advances a on a.id=br.advance_id where br.batch_id=$1 and a.status <> 'paid'`, [batchId])).rowCount) await db.query(`update advance_batches set status='paid' where id=$1`, [batchId]);
  await audit(db, actor, { entityType: 'advance_payment', entityId: p.id, action: 'record', detail: { batch: b.batch_no, vendorId: raw.vendorId, amount: paid.toString(), paidOn: raw.paidOn, ...(paid < expected ? { short: (expected - paid).toString(), treatment: how } : {}) } });
  if (!diesel) await notifyAdvancePaid(db, actor, p, utr, paid);
  return p;
}
/** A returned or failed transfer: marks the payment returned so it can be retried with a new UTR. */
export async function returnPayment(db: Db, actor: Actor, paymentId: string, reason: string): Promise<Row> {
  requireAbility(actor, 'advance.utr'); needReason(reason); await sheetOfPayment(db, actor, paymentId);
  if (!can(actor, 'advance.verify')) { // asks only: the payment stays recorded until a checker agrees
    const q = (await db.query(`update advance_payments set return_requested_by=$2, return_reason=$3 where id=$1 and status='recorded' and return_requested_by is null returning *`, [paymentId, actor.employeeId, reason])).rows[0];
    if (!q) throw conflict('This payment is not recorded, or its return is already waiting for approval');
    await audit(db, actor, { entityType: 'advance_payment', entityId: paymentId, action: 'return_requested', reason });
    return q;
  }
  return markReturned(db, actor, paymentId, reason);
}
export async function decideReturn(db: Db, actor: Actor, paymentId: string, decision: 'approve' | 'reject'): Promise<Row> {
  requireAbility(actor, 'advance.verify'); await sheetOfPayment(db, actor, paymentId);
  const q = (await db.query(`select * from advance_payments where id=$1 and status='recorded' and return_requested_by is not null for update`, [paymentId])).rows[0];
  if (!q) throw conflict('No return is waiting for a decision on this payment');
  if (isSelf(actor, q.return_requested_by)) throw forbidden('A different person must decide the return you reported');
  if (decision === 'approve') return markReturned(db, actor, paymentId, q.return_reason);
  await audit(db, actor, { entityType: 'advance_payment', entityId: paymentId, action: 'return_rejected' });
  return (await db.query('update advance_payments set return_requested_by=null, return_reason=null where id=$1 returning *', [paymentId])).rows[0];
}
async function markReturned(db: Db, actor: Actor, paymentId: string, reason: string): Promise<Row> {
  const p = (await db.query(`update advance_payments set status='returned', return_reason=$2 where id=$1 and status='recorded' returning *`, [paymentId, reason])).rows[0];
  if (!p) throw conflict('This payment is not recorded or was already returned');
  await db.query(`update bank_batch_lines set active=false where advance_batch_id=$1 and beneficiary_id=$2 and active and batch_id in (select id from bank_batches where status='released')`, [p.batch_id, p.vendor_id]); // free for a new bank batch
  const al = (await db.query('select advance_id from payment_allocations where payment_id=$1', [paymentId])).rows;
  for (const r of al) { await db.query(`update advances set status='verified', updated_at=now() where id=$1`, [r.advance_id]); await ev(db, actor, r.advance_id, 'payment_returned', 'paid', 'verified', reason); }
  await db.query(`update advance_batches set status='verified' where id=$1`, [p.batch_id]);
  await audit(db, actor, { entityType: 'advance_payment', entityId: paymentId, action: 'return', reason });
  return p;
}

/** Phase 4 linkage: what recovery needs from the advance, nothing else. */
export async function recoveryInfo(db: Db, actor: Actor, tripId: string) {
  requireAbility(actor, 'advance.view');
  const t = await tripFor(db, actor, tripId);
  const a = (await db.query('select * from advances where trip_id=$1', [tripId])).rows[0];
  if (!a) return null;
  const pay = (await db.query(`select sum(pa.amount_paise)::text paid from payment_allocations pa join advance_payments p on p.id=pa.payment_id where pa.advance_id=$1 and p.status='recorded'`, [a.id])).rows[0];
  return { tripId, tripNo: t.trip_no, lrNo: t.lr_no, hardLrRef: t.hard_lr_ref, vendorId: a.vendor_id, totalAdvancePaise: a.total_paise, dieselPaise: a.diesel_paise, bankPaise: a.bank_paise, bankPaidPaise: pay.paid ?? '0', dieselDiscountPaise: a.diesel_discount_paise, status: a.status };
}

/** The requester sees the advance target and their own advance (not revenue or margin); Finance, managers and Admin see every advance in scope. */
export async function advanceContext(db: Db, actor: Actor, tripId: string) {
  if (!can(actor, 'trip.cost.view') || (!can(actor, 'advance.request') && !can(actor, 'advance.view'))) return null; // the amounts are the vendor cost and charges
  const t = await tripFor(db, actor, tripId);
  if (t.status !== 'issued' || !t.quote) return null;
  const a = (await db.query('select * from advances where trip_id=$1', [tripId])).rows[0] ?? null;
  const own = a && (can(actor, 'advance.view') || a.requested_by === actor.employeeId);
  const events = own ? (await db.query(`select e.*, emp.full_name actor_name from advance_events e left join employees emp on emp.id=e.actor_id where e.advance_id=$1 order by e.id`, [a.id])).rows : [];
  const reimbursables = own ? (await db.query('select * from reimbursable_actuals where advance_id=$1 order by created_at', [a.id])).rows : [];
  const short = own ? (await db.query(`select (br.bank_paise - pa.amount_paise)::text short, p.short_treatment how from payment_allocations pa join advance_batch_rows br on br.id=pa.batch_row_id join advance_payments p on p.id=pa.payment_id
    where pa.advance_id=$1 and p.status='recorded' and br.bank_paise > pa.amount_paise`, [a.id])).rows[0] ?? null : null;
  const pumps = (await db.query(`select id, name, location from petrol_pumps where status='active' order by name`)).rows;
  return { short, target: t.quote.advance, advance: own ? a : null, events, reimbursables, pumps, routing: a ? (await tripRouting(db, a)).route : null, mine: isSelf(actor, a?.requested_by) || (a?.status === 'returned' && can(actor, 'advance.request')) };
}

/** D-P2-02: Finance chooses who is paid the advance. It is stored apart from the GST-billing vendor, which stays on the trip. Allowed until the advance is on a sheet. */
export async function setAdvancePayee(db: Db, actor: Actor, id: string, vendorId: string, reason: string): Promise<Row> {
  requireAbility(actor, 'advance.payee');
  const { a, t } = await load(db, actor, id, true);
  if (!['draft', 'finance_review', 'pending_manager', 'pending_admin', 'pending_finance', 'approved', 'returned'].includes(a.status)) throw conflict('The advance is already on a sheet or paid; return the sheet to change the beneficiary');
  if (a.status === 'approved') requireAbility(actor, 'advance.finance'); // the approval was for the payee shown; only its approver may change that afterwards
  const v = (await db.query(`select id, name from vendors where id=$1 and status='active'`, [vendorId])).rows[0];
  if (!v) throw invalid({ payee_id: 'Choose an active vendor' });
  if (v.id !== t.billing_vendor_id && !reason?.trim()) throw invalid({ reason: 'Give the reason the beneficiary differs from the GST-billing vendor' });
  const out = (await db.query(`update advances set vendor_id=$2, payee_set_by=$3, payee_set_at=now(), payee_reason=$4, revision=revision+1, updated_at=now() where id=$1 returning *`, [id, v.id, actor.employeeId, reason?.trim() || null])).rows[0];
  await ev(db, actor, id, 'payee_set', a.status, a.status, reason, { from: a.vendor_id, to: v.id, billingVendor: t.billing_vendor_id });
  await audit(db, actor, { entityType: 'advance', entityId: id, action: 'payee_set', reason, scope: { clientId: t.client_id } });
  return out;
}

/** P2-03: a payment made before the trip existed. After the missing trip is approved and its advance approved, Finance links the existing UTR. No new payment is made; the amount must equal the full bank amount. */
export async function linkExistingUtr(db: Db, actor: Actor, advanceId: string, raw: { utr?: string; paidOn?: string; amount?: string }, now = new Date()): Promise<Row> {
  requireAbility(actor, 'advance.utr'); requireAbility(actor, 'advance.verify'); // linking skips the payment sheet, so only a checker may do it
  const { a, t } = await load(db, actor, advanceId, true);
  if (!t.missing_reason) throw conflict('Only a trip raised through the missing-trip path can link an existing UTR');
  if (a.status !== 'approved') throw conflict('The advance must be approved (and not on a sheet or paid) before an existing UTR is linked');
  if (BigInt(a.bank_paise) <= 0n) throw conflict('This advance has no bank amount to link');
  const e: Record<string, string> = {}; const utr = String(raw.utr ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8,30}$/.test(utr)) e.utr = 'Enter the UTR: 8 to 30 letters and digits'; else if (await utrInFnf(db, utr)) e.utr = UTR_IN_FNF;
  if (!raw.paidOn || !isValidDate(raw.paidOn)) e.paidOn = 'Enter the date the payment was made'; else if (raw.paidOn > istDate(now)) e.paidOn = 'The payment date cannot be in the future';
  const amt = rupeesToPaise(String(raw.amount ?? '')); if (amt === null) e.amount = 'Enter the amount paid in rupees'; else if (amt !== BigInt(a.bank_paise)) e.amount = `Amount ${formatInr(amt)} must equal the full bank amount ${formatInr(a.bank_paise)}; partial payments are not linked`;
  if (Object.keys(e).length) throw invalid(e);
  const b = (await db.query(`insert into advance_batches (org_id, batch_no, sheet_date, status, prepared_by, verified_by, verified_at, kind) values ($1,$2,$3,'paid',$4,$4,now(),'existing_utr') returning *`, [actor.orgId, `EXT-${t.lr_no}`, raw.paidOn, actor.employeeId])).rows[0];
  const row = (await db.query(`insert into advance_batch_rows (org_id, batch_id, advance_id, vendor_id, total_paise, diesel_paise, bank_paise, allocation_revision) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [actor.orgId, b.id, a.id, a.vendor_id, a.total_paise, a.diesel_paise, a.bank_paise, a.revision])).rows[0];
  await db.query('savepoint link');
  let p: Row;
  try { p = (await db.query(`insert into advance_payments (org_id, batch_id, vendor_id, utr, paid_on, amount_paise, kind, recorded_by, linked_existing) values ($1,$2,$3,$4,$5,$6,'bank',$7,true) returning *`, [actor.orgId, b.id, a.vendor_id, utr, raw.paidOn, a.bank_paise, actor.employeeId])).rows[0]; }
  catch (err: any) { await db.query('rollback to savepoint link'); if (err.code === '23505') throw invalid({ utr: 'This UTR is already recorded against another payment' }); throw err; }
  await db.query(`insert into payment_allocations (org_id, payment_id, batch_row_id, advance_id, amount_paise) values ($1,$2,$3,$4,$5)`, [actor.orgId, p.id, row.id, a.id, a.bank_paise]);
  await db.query(`update advances set status='paid', updated_at=now() where id=$1`, [a.id]);
  await ev(db, actor, a.id, 'existing_utr_linked', 'approved', 'paid', null, { utr, paidOn: raw.paidOn, amount: a.bank_paise });
  await audit(db, actor, { entityType: 'advance_payment', entityId: p.id, action: 'link_existing_utr', detail: { advanceId: a.id, paidOn: raw.paidOn } });
  await notifyAdvancePaid(db, actor, p, utr, BigInt(a.bank_paise));
  return p;
}

/** One notice per recorded advance payment that carries a UTR. A diesel-only receipt has no UTR and sends nothing. */
async function notifyAdvancePaid(db: Db, actor: Actor, p: Row, utr: string, amount: bigint) {
  const v = (await db.query('select name from vendors where id=$1', [p.vendor_id])).rows[0];
  await notify(db, actor.orgId, { key: `payment:adv:${p.id}`, kind: 'payment_recorded', title: `Advance paid: ${formatInr(amount)}`, body: `Advance of ${formatInr(amount)} to ${v?.name ?? 'vendor'} was recorded as paid, UTR ${utr}, on ${p.paid_on instanceof Date ? p.paid_on.toISOString().slice(0, 10) : p.paid_on}.`, link: '/advances', roles: RECIPIENT_ROLES.payment_recorded, also: [actor.employeeId] });
}
