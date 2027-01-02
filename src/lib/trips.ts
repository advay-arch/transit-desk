import { notify, RECIPIENT_ROLES } from './notify';
import { autoAdvance } from './advances';
import type { Db } from './db';
import { type Actor, can, loadActor, clientInScope, managerInScope, requireAbility, ROLE_LABEL, isSelf, notOwner, isLimited, isAdmin } from './access';
import { tripScope } from './scope';
import { AppError, conflict, forbidden, invalid, notFound, type FieldErrors } from './errors';
import { audit } from './audit';
import { consumeEditAuthorisation } from './work';
import { windowSql, TRIP_UNRESOLVED, type HistoryWindow } from './retention';
import { CHARGES, GSTIN_RE, LR_REQUIRED, MANDATORY, NEVER_REQUIRED, tidy } from './masters/registry';
import { categoryOf, isNonCement, runsOnDiesel } from './business';
import { preLoadingCheck, effectiveBillingVendorId, type Issue } from './eligibility';
import { ensureLane, checkPlaceClient } from './lanes';
import { buildQuote, type Quote } from './pricing';
import { effectiveSettings } from './workflow';
import { isValidDate, istDate, fyOf } from './time';
import { pumpRateGate } from './fuel';
import { assertNoPodHold } from './podhold';
import { rupeesToPaise } from './money';
import { isLocalHost } from './db-target';
import { LIVE_FORFEITURE } from './delivery';

export type Row = Record<string, any>;
export const STATUS_LABEL: Record<string, string> = {
  draft: 'Requisition draft', requisition_submitted: 'Awaiting requisition review', requisition_returned: 'Returned to requisitioner', trip_draft: 'Trip draft',
  trip_submitted: 'Awaiting final review', missing_head_review: 'Missing trip: Operations Head', missing_finance_review: 'Missing trip: Finance final', issued: 'LR issued', cancelled: 'Cancelled',
};
/** Who must act next, shown on the trip and in lists. */
/** Who holds a review now: it may have been escalated, or sent straight to the Administrator. */
const REVIEW_ROLE: Record<string, string> = { manager: 'Operations Manager', operations_head: 'Operations Head', administrator: 'Administrator' };
export function nextAction(status: string, hasLr = false, level: string | null = null): { label: string; role: string | null } {
  switch (status) {
    case 'draft': case 'requisition_returned': return { label: 'Complete and submit the requisition', role: 'Operations Executive' };
    case 'requisition_submitted': return { label: 'Review the requisition', role: REVIEW_ROLE[level ?? 'manager'] };
    case 'trip_draft': return { label: 'Submit the trip for final review', role: 'Operations Executive' };
    case 'trip_submitted': return hasLr ? { label: 'Re-confirm the trip (advance was returned; the LR stays)', role: REVIEW_ROLE[level ?? 'operations_head'] } : { label: 'Final review and LR issue', role: REVIEW_ROLE[level ?? 'operations_head'] };
    case 'missing_head_review': return { label: 'Approve the missing trip', role: 'Operations Head' };
    case 'missing_finance_review': return { label: 'Final approval and LR issue', role: 'Finance Head' };
    case 'issued': return { label: 'Request advance / dispatch', role: 'Operations' };
    default: return { label: 'None', role: null };
  }
}
/** advance: its status ('none' = Finance confirmed none is needed, null = nothing recorded yet). The status is for everyone who can see the trip; the amounts are not. */
export type PostIssueProgress = { advance: string | null; delivery: string | null; deliveryException?: boolean; pod: string | null; invoice?: string | null; /** fnf: the live F&F's status, null = not prepared. forfeited: the 45-day rule, so there is no F&F to pay. */ vendorPaid?: boolean; fnf?: string | null; /** the F&F month, while it has not started */ fnfOpens?: string | null; forfeited?: boolean; closed?: boolean };
const ADVANCE_NEXT: Record<string, [string, string]> = {
  draft: ['Submit the advance request', 'Operations Manager'], returned: ['Revise and resubmit the advance', 'Operations Manager'], finance_review: ['Review the advance', 'Finance'],
  pending_manager: ['Approve the advance', 'Operations Manager'], pending_admin: ['Approve the advance', 'Administrator'], pending_finance: ['Give final acceptance of the advance', 'Finance'],
  approved: ['Put the advance on a payment sheet', 'Finance'], in_batch: ['Verify the payment sheet', 'Finance checker'], verified: ['Pay the advance and record the UTR', 'Finance'],
};
export const advanceCleared = (p: PostIssueProgress) => p.advance === 'paid' || p.advance === 'none';
export function postIssueNext(p: PostIssueProgress | null): { label: string; role: string | null } {
  if (!p) return { label: 'Open trip for advance, delivery and billing', role: null };
  if (p.delivery === 'failed') return { label: 'Resolve delivery failure', role: 'Billing' };
  if (p.deliveryException) return { label: 'Resolve delivery exception', role: 'Billing (not the person who recorded it) or Administrator' };
  if (p.advance && !advanceCleared(p)) { const [label, role] = ADVANCE_NEXT[p.advance] ?? ['Complete advance request / payment', 'Operations / Finance']; return { label, role }; } if (p.closed && p.pod === 'accepted' && (p.invoice === undefined || p.invoice === 'approved') && (p.vendorPaid === undefined || p.vendorPaid)) return { label: 'Trip closed', role: null }; if (p.invoice === 'approved' && p.vendorPaid) return { label: 'Review trip closure', role: 'Finance' };
  if (p.invoice === 'approved' && p.fnf === null && p.fnfOpens) return { label: `Wait: the vendor F&F opens on ${p.fnfOpens}-01`, role: null };
  if (p.invoice === 'approved' && p.fnf === null) return { label: 'Prepare the vendor F&F', role: 'Billing / Finance' };
  if (p.invoice === 'approved' && p.fnf === 'prepared') return { label: 'Approve the vendor F&F', role: 'Finance' };
  if (p.invoice === 'approved') return { label: p.vendorPaid === undefined ? 'Open vendor settlement' : 'Complete vendor settlement', role: 'Finance' };
  if (p.invoice === 'pending_approval') return { label: 'Review invoice', role: 'Finance' };
  if (p.pod === 'accepted' && !p.advance) return { label: 'Request the advance, or have Finance confirm none is needed', role: 'Operations / Finance' }; // billing stays blocked until then
  if (p.pod === 'accepted') return { label: p.invoice === undefined ? 'Open billing' : 'Generate invoice', role: 'Billing' };
  if (p.pod === 'submitted') return { label: 'Review POD', role: 'Billing' };
  if (p.delivery) return { label: 'Record or correct POD', role: 'Billing' };
  return p.advance ? { label: 'Record delivery and POD', role: 'Billing' } : nextAction('issued');
}
// Post-LR handoffs are derived from existing records; they do not close a trip.
async function postIssueProgress(db: Db, actor: Actor, ids: string[]): Promise<Map<string, PostIssueProgress>> {
  if (!ids.length) return new Map();
  const invoiceVisible = can(actor, 'invoice.view'), settlementVisible = can(actor, 'settlement.view') && !isLimited(actor);
  const rows = (await db.query(`select t.id, exists(select 1 from trip_events e where e.trip_id=t.id and e.kind='closed') as closed, coalesce(a.status, case when t.advance_zero_at is not null then 'none' end) as advance, d.outcome as delivery, (d.exception_kind is not null and d.exception_cleared_by is null) as "deliveryException", p.status as pod, p.eligible_month, case when $2::boolean then (select i.status from invoice_lrs il join invoices i on i.id=il.invoice_id where il.trip_id=t.id and il.active limit 1) end as invoice, case when $3::boolean then exists(select 1 from settlement_lrs sl join vendor_settlements s on s.id=sl.settlement_id where sl.trip_id=t.id and sl.active and s.status='approved' and coalesce((select sum(sp.amount_paise) from settlement_payments sp where sp.settlement_id=s.id and sp.leg='base' and sp.status='recorded'),0) >= coalesce(s.base_payable_paise,0) and coalesce((select sum(sp.amount_paise) from settlement_payments sp where sp.settlement_id=s.id and sp.leg='gst' and sp.status='recorded'),0) >= coalesce(s.gst_paise,0)) end as "vendorPaid", (select s.status from settlement_lrs sl join vendor_settlements s on s.id=sl.settlement_id where sl.trip_id=t.id and sl.active limit 1) as fnf, exists(select 1 from vendor_forfeitures f where f.trip_id=t.id and ${LIVE_FORFEITURE}) as forfeited from trips t left join advances a on a.trip_id=t.id left join deliveries d on d.trip_id=t.id left join pod_records p on p.trip_id=t.id where t.id = any($1::uuid[])`, [ids, invoiceVisible, settlementVisible])).rows;
  for (const r of rows) if (r.forfeited && !r.fnf && r.vendorPaid === false) r.vendorPaid = true; // nothing to pay, so nothing to wait for
  return new Map(rows.map((r: Row) => [r.id, { closed: r.closed && r.vendorPaid !== false /* a returned F&F payment reopens it until it is paid again */, advance: r.advance, delivery: r.delivery, deliveryException: r.deliveryException, pod: r.pod, invoice: invoiceVisible ? r.invoice : undefined, ...(settlementVisible ? { vendorPaid: r.vendorPaid, fnf: r.fnf, fnfOpens: r.eligible_month > istDate(new Date()).slice(0, 7) ? r.eligible_month : null, forfeited: r.forfeited && !r.fnf } : { vendorPaid: undefined }) }] as [string, PostIssueProgress]));

}
const EXTRA_KEYS = MANDATORY.filter((m) => m.key !== 'driver').map((m) => m.key);
const DATE_EXTRA = new Set(['goods_invoice_date', 'eway_valid_date']);
const FIELD_OF_ISSUE: [RegExp, string][] = [[/^(vehicle|insurance|permit|fitness)/, 'vehicle_id'], [/^vendor/, 'vehicle_id'], [/^client/, 'client_id'], [/^route/, 'destination_place_id'], [/^driver/, 'driver_id']];

/** Off only for the browser journeys, whose synthetic timeline is not today's; never off against a hosted database. */
export const tripDateRuleOn = () => !(process.env.TD_ANY_TRIP_DATE && isLocalHost(process.env.DATABASE_URL ?? ''));

export interface TripInput { [k: string]: any }

/** Shape and format checks, no database reads. Returns clean values and field errors. */
export function cleanTripInput(raw: TripInput): { v: Row; e: Record<string, string> } {
  const e: Record<string, string> = {}; const v: Row = {};
  const str = (k: string) => String(raw[k] ?? '').trim();
  const hard = str('hard_lr_ref');
  if (!hard) v.hard_lr_ref = null; else if (hard.length > 40 || /[\r\n]/.test(hard)) e.hard_lr_ref = 'Use up to 40 characters on one line'; else v.hard_lr_ref = hard;
  for (const k of ['client_id', 'vehicle_id', 'origin_place_id', 'destination_place_id']) { if (!str(k)) e[k] = 'Select a value'; else v[k] = str(k); }
  v.driver_id = str('driver_id') || null;
  const d = str('trip_date'); if (!isValidDate(d)) e.trip_date = 'Enter a valid trip date'; else v.trip_date = d;
  const c = str('consignee'); if (!c) e.consignee = 'Enter the consignee'; else if (c.length > 200) e.consignee = 'Use up to 200 characters'; else v.consignee = c;
  const t = str('tonnes'); if (!/^\d{1,7}(\.\d{1,3})?$/.test(t) || Number(t) <= 0) e.tonnes = 'Enter tonnes above zero (up to 3 decimals)'; else v.tonnes = t;
  const cat = str('category'); if (cat && !['cement', 'non_cement'].includes(cat)) e.category = 'Choose cement or non-cement'; else v.category = cat || null;

  const goods: Row[] = []; const raws: Row[] = Array.isArray(raw.goods) ? raw.goods : [];
  if (raws.length > 5) e.goods = 'A trip can carry at most 5 goods lines';
  raws.slice(0, 5).forEach((g, i) => {
    const desc = String(g?.description ?? '').trim(); const gross = String(g?.gross_kg ?? '').trim(); const net = String(g?.net_kg ?? '').trim(); const pk = String(g?.packages ?? '').trim();
    if (!desc && !gross && !net && !pk) return; // unused line
    if (!desc) { e[`goods.${i}.description`] = 'A used line needs a description'; return; }
    if (gross && !/^\d+(\.\d{1,3})?$/.test(gross)) e[`goods.${i}.gross_kg`] = 'Enter a number';
    if (net && !/^\d+(\.\d{1,3})?$/.test(net)) e[`goods.${i}.net_kg`] = 'Enter a number';
    if (gross && net && !e[`goods.${i}.net_kg`] && !e[`goods.${i}.gross_kg`] && Number(net) > Number(gross)) e[`goods.${i}.net_kg`] = 'Net weight cannot exceed gross weight';
    goods.push({ description: desc, packages: pk, gross_kg: gross, net_kg: net });
  });
  v.goods = goods;
  const tat = str('transit_days'); if (tat && !/^\d{1,2}$/.test(tat)) e.transit_days = 'Enter whole days, 0 to 99'; else v.transit_days = tat ? Number(tat) : null;
  const extra: Row = {}; for (const k of EXTRA_KEYS) { const s = String(raw.extra?.[k] ?? raw[`extra.${k}`] ?? '').trim(); if (s) { if (DATE_EXTRA.has(k) && !isValidDate(s)) e[`extra.${k}`] = 'Enter a valid date'; extra[k] = s; } }
  for (const k of ['consignor_gstin', 'consignee_gstin']) if (extra[k]) { extra[k] = tidy(k, extra[k]); if (!GSTIN_RE.test(extra[k])) e[`extra.${k}`] = 'Enter a valid 15-character GSTIN'; }
  if (extra.gate_in && extra.gate_out && extra.gate_out < extra.gate_in) e['extra.gate_out'] = 'Gate-out cannot be before gate-in';
  v.extra = extra;
  const parsed = parseCharges((k) => raw.charges?.[k] ?? raw[`charges.${k}`]);
  Object.assign(e, parsed.errors); v.charges = parsed.charges;
  const m = str('manual_vendor_cost'); if (m) { const p = rupeesToPaise(m); if (p === null) e.manual_vendor_cost = 'Enter rupees (up to 2 decimals)'; else v.manual_vendor_cost_paise = p.toString(); } else v.manual_vendor_cost_paise = null;
  v.vehicle_busy_reason = str('vehicle_busy_reason').slice(0, 300) || null;
  const mr = str('manual_revenue'); if (mr) { const p = rupeesToPaise(mr); if (p === null || p === 0n) e.manual_revenue = 'Enter rupees above zero (up to 2 decimals)'; else v.manual_revenue_paise = p.toString(); } else v.manual_revenue_paise = null;
  return { v, e };
}

async function ev(db: Db, actor: Actor, tripId: string, kind: string, from: string | null, to: string | null, reason?: string | null, detail: Row = {}) {
  await db.query('insert into trip_events (org_id, trip_id, kind, from_status, to_status, actor_id, actor_role, reason, detail) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [actor.orgId, tripId, kind, from, to, actor.employeeId, actor.role, reason?.trim() || null, JSON.stringify(detail)]);
}

export function tripVisible(actor: Actor, t: Row, route?: Row | null): boolean {
  if (actor.status !== 'active' || !clientInScope(actor, t.client_id)) return false;
  if (actor.role === 'operations_manager') return [t.review_manager_id, t.created_by, t.requisition_reviewed_by].includes(actor.employeeId) || managerInScope(actor, { clientId: t.client_id, region: route?.approval_region, location: route?.approval_location });
  return true;
}
async function load(db: Db, actor: Actor, id: string, lock = false): Promise<Row> {
  const t = (await db.query(`select * from trips where id=$1${lock ? ' for update' : ''}`, [id])).rows[0];
  if (!t) throw notFound('Trip not found');
  const route = (await db.query('select approval_region, approval_location from routes where id=$1', [t.route_id])).rows[0];
  if (!tripVisible(actor, t, route)) throw notFound('Trip not found'); // out of scope reads as not found: no existence leak
  return t;
}
export const loadTrip = load;
export async function reviewerInScope(db: Db, actor: Actor, t: Row) {
  const route = (await db.query('select approval_region, approval_location from routes where id=$1', [t.route_id])).rows[0];
  if (!tripVisible(actor, t, route)) throw forbidden('This trip is outside your review scope');
}
const apply = async (db: Db, id: string, set: Row) => {
  const keys = Object.keys(set);
  const r = await db.query(`update trips set ${keys.map((k, i) => `${k}=$${i + 2}`).join(', ')}, version=version+1, updated_at=now() where id=$1 returning *`, [id, ...keys.map((k) => (typeof set[k] === 'object' && set[k] !== null && !(set[k] instanceof Date) ? JSON.stringify(set[k]) : set[k]))]);
  return r.rows[0] as Row;
};

/** Pre-loading checks mapped to the field that caused them (shown beside the field). Rate issues are quote concerns, not requisition blockers. */
export async function eligibilityIssues(db: Db, actor: Actor, t: Row, at: Date): Promise<Issue[]> {
  const c = await preLoadingCheck(db, actor, { clientId: t.client_id, tripDate: t.trip_date, at, vehicleId: t.vehicle_id, routeId: t.route_id, driverId: t.driver_id });
  return c.issues.filter((i) => !['no_eligible_rate', 'ambiguous_rate'].includes(i.code));
}
function failIssues(issues: Issue[]): never {
  const f: Record<string, string> = {};
  for (const i of issues) { const k = FIELD_OF_ISSUE.find(([re]) => re.test(i.code))?.[1] ?? 'vehicle_id'; f[k] = f[k] ? `${f[k]}; ${i.message}` : i.message; }
  throw invalid(f, 'Pre-loading checks failed. Correct the highlighted fields.');
}

/** Full validation for submit: client switches, master-backed references, route/place match, eligibility. */
async function validateForSubmit(db: Db, actor: Actor, t: Row, at: Date, requisition = false) {
  const e: Record<string, string> = {};
  const client = (await db.query('select * from clients where id=$1', [t.client_id])).rows[0];
  if (!client || client.status !== 'active') e.client_id = 'Select an active client';
  const route = (await db.query('select * from routes where id=$1', [t.route_id])).rows[0];
  for (const k of ['origin_place_id', 'destination_place_id']) { const p = (await db.query('select status from places where id=$1', [t[k]])).rows[0]; if (!p || p.status !== 'active') e[k] = 'Select an active place'; }
  const veh = (await db.query('select status from vehicles where id=$1', [t.vehicle_id])).rows[0]; if (!veh) e.vehicle_id = 'Select a vehicle';
  if (client) for (const m of MANDATORY) {
    if (client.mandatory_fields?.[m.key] !== true || m.key === 'consignee_address' || NEVER_REQUIRED.includes(m.key)) continue; // the consignee picked on the requisition is the delivery address
    if (m.key === 'driver' ? !t.driver_id : !String(t.extra?.[m.key] ?? '').trim()) e[m.key === 'driver' ? 'driver_id' : `extra.${m.key}`] = `${m.label} is required for this client`;
  }
  if (requisition) for (const m of MANDATORY) if (LR_REQUIRED.includes(m.key) && !String(t.extra?.[m.key] ?? '').trim()) e[`extra.${m.key}`] = `${m.label} is required`;
  if (requisition && t.transit_days == null) e.transit_days = 'Delivery days (TAT) is required';
  if (t.extra?.gate_in && t.extra?.gate_out && String(t.extra.gate_out) < String(t.extra.gate_in)) e['extra.gate_out'] = 'Gate-out cannot be before gate-in';
  if (Object.keys(e).length) throw invalid(e, Object.keys(e).every((k) => k === 'transit_days' || LR_REQUIRED.some((r) => k === `extra.${r}`)) ? `Edit the requisition and add: ${Object.values(e).map((x) => x.replace(' is required', '')).join(', ')}` : undefined);
  const issues = await eligibilityIssues(db, actor, t, at);
  if (issues.length) failIssues(issues);
  return { client, route };
}

/** Cement or non-cement, from the client's rate rows; blank when the client has both or none. */
const clientTypes = async (db: Db, clientId: string): Promise<(string | null)[]> =>
  (await db.query(`select distinct business_type from rate_lines where client_id=$1 and status='active' and approval_status='approved'`, [clientId])).rows.map((r) => r.business_type);
const clientCategory = async (db: Db, clientId: string) => categoryOf(await clientTypes(db, clientId));

/** Settings say which business types run on diesel, and the client's own rates say which types it has. The category picked on the form narrows a client with several, and decides alone for a client with none. */
async function noDiesel(db: Db, clientId: string, picked: string | null) {
  const rule = (await effectiveSettings(db)).advance_policy.diesel_types;
  const all = (await clientTypes(db, clientId)).filter(Boolean) as string[];
  const fits = all.filter((t) => !picked || isNonCement(t) === (picked === 'non_cement'));
  const types = fits.length ? fits : all;
  return types.length ? !types.some((t) => runsOnDiesel(t, rule)) : picked === 'non_cement';
}

export async function saveRequisition(db: Db, actor: Actor, raw: TripInput, opts: { id?: string; fixedId?: string } = {}): Promise<Row> {
  requireAbility(actor, 'trip.create');
  const { v, e } = cleanTripInput(raw);
  if (Object.keys(e).length) throw invalid(e);
  if (!clientInScope(actor, v.client_id)) throw forbidden('This client is outside your assigned scope');
  const vehicle = (await db.query('select * from vehicles where id=$1', [v.vehicle_id])).rows[0];
  if (!vehicle) throw invalid({ vehicle_id: 'Vehicle not found' });
  if (!opts.id) { if (!(await noDiesel(db, v.client_id, v.category))) await pumpRateGate(db, new Date()); await assertNoPodHold(db, actor, v.client_id, effectiveBillingVendorId(vehicle)); } // Q5: no new trip until every daily pump rate is approved (only types that run on diesel); then the POD revenue hold
  const sup = (await db.query('select name, supply_type from vendors where id=$1', [vehicle.primary_vendor_id])).rows[0];
  if (sup && sup.supply_type && sup.supply_type !== 'both' && (sup.supply_type === 'fixed') !== !!vehicle.fixed_vehicle) throw invalid({ vehicle_id: `${sup.name} supplies ${sup.supply_type === 'fixed' ? 'fixed' : 'ad hoc'} vehicles only, but this vehicle is ${vehicle.fixed_vehicle ? 'fixed' : 'ad hoc'}` });
  const billing = effectiveBillingVendorId(vehicle);
  if (!v.category) v.category = await clientCategory(db, v.client_id);
  { const pe = await checkPlaceClient(db, v.client_id, { origin_place_id: v.origin_place_id, destination_place_id: v.destination_place_id }); if (Object.keys(pe).length) throw invalid(pe); }
  v.route_id = (await ensureLane(db, actor, v.origin_place_id, v.destination_place_id)).id; // the lane behind origin → destination; no Route to pick
  // Vendor cost and charges are entered on approval. Nothing typed by someone who may not see them is kept, and editing never wipes what the approver entered.
  const keyed = can(actor, 'trip.cost.view');
  if (!keyed) { v.charges = {}; v.manual_vendor_cost_paise = null; }
  const cols: Row = { ...v, primary_vendor_id: vehicle.primary_vendor_id, allocating_vendor_id: vehicle.allocated_by_other ? vehicle.allocating_vendor_id : null, billing_vendor_id: billing };
  await db.query('savepoint save_trip');
  try {
    if (opts.id) {
      const t = await load(db, actor, opts.id, true);
      if (!['draft', 'requisition_returned'].includes(t.status)) throw conflict(`A ${STATUS_LABEL[t.status].toLowerCase()} cannot be edited here`);
      if (notOwner(actor, t.created_by)) throw forbidden('Only the executive who created this requisition can edit it');
      if (t.client_id !== v.client_id || t.billing_vendor_id !== billing) await assertNoPodHold(db, actor, v.client_id, billing); // switching an open requisition to a held client or vendor is a new trip for them
      if (!keyed || raw.charges === undefined || !Object.keys(raw.charges).length) delete cols.charges;
      if (!keyed || raw.manual_vendor_cost === undefined) delete cols.manual_vendor_cost_paise;
      const out = await apply(db, t.id, { ...cols, cap_exception_by: null, cap_exception_at: null, cap_exception_reason: null });
      await ev(db, actor, t.id, 'edited', t.status, t.status);
      return out;
    }
    const r = await db.query(
      `insert into trips (id, org_id, hard_lr_ref, client_id, vehicle_id, driver_id, route_id, origin_place_id, destination_place_id, trip_date, consignee, tonnes, category, goods, extra, charges, manual_vendor_cost_paise, primary_vendor_id, allocating_vendor_id, billing_vendor_id, created_by, manual_revenue_paise, transit_days, vehicle_busy_reason)
       values (coalesce($21::uuid, gen_random_uuid()),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$22,$23,$24) returning *`,
      [actor.orgId, cols.hard_lr_ref, cols.client_id, cols.vehicle_id, cols.driver_id, cols.route_id, cols.origin_place_id, cols.destination_place_id, cols.trip_date, cols.consignee, cols.tonnes, cols.category, JSON.stringify(cols.goods), JSON.stringify(cols.extra), JSON.stringify(cols.charges), cols.manual_vendor_cost_paise, cols.primary_vendor_id, cols.allocating_vendor_id, cols.billing_vendor_id, actor.employeeId, opts.fixedId ?? null, cols.manual_revenue_paise, cols.transit_days, cols.vehicle_busy_reason]);
    await ev(db, actor, r.rows[0].id, 'created', null, 'draft');
    await audit(db, actor, { entityType: 'trip', entityId: r.rows[0].id, action: 'create', scope: { clientId: v.client_id } });
    return r.rows[0];
  } catch (err: any) {
    await db.query('rollback to savepoint save_trip');
    if (err.code === '23505' && String(err.constraint).includes('hard_lr')) throw invalid({ hard_lr_ref: 'This hard-copy LR reference is already used on another trip' });
    throw err;
  }
}

async function transition(db: Db, actor: Actor, t: Row, to: string, kind: string, set: Row = {}, reason?: string | null, detail: Row = {}) {
  const out = await apply(db, t.id, { status: to, ...set });
  await ev(db, actor, t.id, kind, t.status, to, reason, detail);
  await audit(db, actor, { entityType: 'trip', entityId: t.id, action: kind, from: t.status, to, reason, scope: { clientId: t.client_id } });
  return out;
}

/** Other issued LRs of this vehicle with no delivery recorded yet: it may still be on the road with them. */
export async function vehicleOut(db: Db, vehicleId: string, exceptTripId: string | null): Promise<string[]> {
  return (await db.query(`select t.lr_no from trips t where t.vehicle_id=$1 and t.id is distinct from $2 and t.status='issued' and not exists (select 1 from deliveries x where x.trip_id=t.id) order by t.issued_at desc limit 3`, [vehicleId, exceptTripId])).rows.map((r) => r.lr_no as string);
}
/** Deliveries are often recorded late, so a busy vehicle is not refused: whoever sends the requisition says why, and the approver reads it. */
async function busyReason(db: Db, t: Row, typed?: string | null): Promise<string | null> {
  const out = await vehicleOut(db, t.vehicle_id, t.id); if (!out.length) return null;
  const why = (typed ?? '').trim().slice(0, 300) || t.vehicle_busy_reason;
  if (!why) throw invalid({ vehicle_busy_reason: `This vehicle is still out on ${out.join(', ')}: no delivery is recorded there. Say why it can take this trip` }, 'This vehicle is still out on another LR. Give the reason it can take this trip.');
  return why;
}

export async function submitRequisition(db: Db, actor: Actor, id: string, now = new Date(), managerId?: string | null, busy?: string | null): Promise<Row> {
  requireAbility(actor, 'trip.submit');
  let t = await load(db, actor, id, true);
  if (!['draft', 'requisition_returned'].includes(t.status)) throw conflict('This requisition has already been submitted');
  if (notOwner(actor, t.created_by)) throw forbidden('Only the executive who created this requisition can submit it');
  await validateForSubmit(db, actor, t, now, true);
  const why = await busyReason(db, t, busy); if (why !== t.vehicle_busy_reason) t = await apply(db, t.id, { vehicle_busy_reason: why });
  if (t.missing_reason) return transition(db, actor, t, 'missing_head_review', 'missing_submitted', { requisition_submitted_by: actor.employeeId, trip_submitted_by: actor.employeeId }, t.missing_reason); // a returned missing trip stays on its own path
  // Money check: a fixed vehicle's cost comes from its contract, so a margin below the minimum goes straight to the Administrator. Any other cost is keyed by the approver, so nothing is judged yet.
  const q = await buildQuote(db, actor, t);
  const hard = q.blockers.filter((b) => b.code === 'revenue_missing' || (b.code === 'vendor_cost_missing' && q.freightFixed));
  if (hard.length) throw invalid({ manual_revenue: hard.map((b) => b.message).join(' ') });
  const route = q.needsAdmin && q.freightFixed ? { review_manager_id: null, review_level: 'administrator' } : await reviewRoute(db, actor, t, managerId);
  return transition(db, actor, t, 'requisition_submitted', 'requisition_submitted', { requisition_submitted_by: actor.employeeId, ...route }, null, route);
}

/** Owner decision: every requisition goes to the Operations Manager first (the creator's reporting manager, else any manager in scope), whoever raised it. */
export async function managersOf(db: Db, employeeId: string): Promise<{ id: string; name: string }[]> {
  const all = (await db.query(`select e.id, e.full_name name from reporting_managers r join employees e on e.id=r.manager_id where r.employee_id=$1 order by e.full_name`, [employeeId])).rows as { id: string; name: string }[];
  const able: typeof all = [];
  for (const m of all) { const a = await loadActor(db, m.id).catch(() => null); if (a && can(a, 'trip.review')) able.push(m); } // never route to someone who cannot decide
  return able;
}
/** With nobody named: any Operations Manager who covers the trip, or the Operations Head when no such manager exists. */
async function openLevel(db: Db, t: Row, except: string[]): Promise<'manager' | 'operations_head'> {
  const route = (await db.query('select approval_region, approval_location from routes where id=$1', [t.route_id])).rows[0];
  for (const e of (await db.query('select id from employees where id <> all($1)', [except.filter(Boolean)])).rows) {
    const a = await loadActor(db, e.id).catch(() => null);
    if (a?.role === 'operations_manager' && can(a, 'trip.review') && managerInScope(a, { clientId: t.client_id, region: route?.approval_region, location: route?.approval_location })) return 'manager';
  }
  return 'operations_head';
}
/** Requisitions waiting for a named manager who has left or may no longer review go to whoever else can decide them. Called after every access change and by the daily job. */
export async function releaseReviews(db: Db, actor: Actor | null): Promise<number> {
  const rows = (await db.query(`select * from trips where status in ('requisition_submitted','trip_submitted') and review_level='manager' and review_manager_id is not null for update`)).rows as Row[];
  const ok = new Map<string, boolean>(); let n = 0;
  for (const t of rows) {
    const id = t.review_manager_id as string;
    if (!ok.has(id)) { const m = await loadActor(db, id).catch(() => null); ok.set(id, !!m && can(m, 'trip.review')); }
    if (ok.get(id)) continue;
    const level = await openLevel(db, t, [t.created_by, t.requisition_submitted_by]);
    await apply(db, t.id, { review_manager_id: null, review_level: level }); n++;
    if (actor) await ev(db, actor, t.id, 'reviewer_released', t.status, t.status, 'The named manager can no longer review trips', { to: level });
  }
  return n;
}
async function reviewRoute(db: Db, actor: Actor, t: Row, managerId?: string | null): Promise<{ review_manager_id: string | null; review_level: string }> {
  const ms = await managersOf(db, actor.employeeId);
  if (!ms.length) return { review_manager_id: null, review_level: await openLevel(db, t, [actor.employeeId, t.created_by]) };
  if (ms.length === 1 && !managerId) return { review_manager_id: ms[0].id, review_level: 'manager' };
  if (!managerId) throw invalid({ manager_id: 'Choose which reporting manager should review this' });
  if (!ms.some((m) => m.id === managerId)) throw invalid({ manager_id: 'Choose one of your reporting managers' });
  return { review_manager_id: managerId, review_level: 'manager' };
}
/** Two approvals: the Operations Manager on the requisition, then the Operations Head on the trip (or whatever level a review was escalated to). The Administrator can give either. */
function assignedReviewer(actor: Actor, t: Row) {
  if (actor.role === 'administrator') return;
  if (actor.role === 'operations_head' && t.review_level === 'operations_head') return;
  if (can(actor, 'trip.review') && t.review_level === 'manager' && (t.review_manager_id === actor.employeeId || (!t.review_manager_id && actor.role === 'operations_manager'))) return;
  throw forbidden(`This trip is waiting for ${t.review_level === 'manager' ? (t.review_manager_id ? 'its reporting manager' : 'an Operations Manager') : t.review_level === 'operations_head' ? 'the Operations Head' : 'the Administrator'}, not for your role`);
}
/** Why this person cannot decide the trip at its current step, in words for the screen. Null when they can (the Administrator always can). Same guards as the actions. */
export function decisionBlock(actor: Actor, t: Row): string | null {
  try {
    if (['requisition_submitted', 'trip_submitted'].includes(t.status)) { assignedReviewer(actor, t); separate(actor, t); }
    if (['missing_head_review', 'missing_finance_review'].includes(t.status)) { separate(actor, t); if (t.status === 'missing_finance_review' && isSelf(actor, t.requisition_reviewed_by)) return 'You gave the Operations Head approval, so a different person must give the Finance approval'; }
    return null;
  } catch (e) { if (e instanceof AppError) return e.message; throw e; }
}
/** Escalation: manager -> Operations Head -> Administrator. The creator or the current reviewer can escalate a stuck review. */
export async function escalateReview(db: Db, actor: Actor, id: string, reason: string): Promise<Row> {
  const t = await load(db, actor, id, true);
  if (!['requisition_submitted', 'trip_submitted'].includes(t.status)) throw conflict('Only a trip awaiting review can be escalated');
  if (!reason?.trim()) throw invalid({ reason: 'Give the reason for escalating' });
  if (t.created_by !== actor.employeeId) assignedReviewer(actor, t);
  const next = t.review_level === 'manager' ? 'operations_head' : t.review_level === 'operations_head' ? 'administrator' : null;
  if (!next) throw conflict('This review is already with the Administrator');
  const out = await apply(db, t.id, { review_level: next });
  await ev(db, actor, t.id, 'review_escalated', t.status, t.status, reason, { from: t.review_level, to: next });
  return out;
}
// ---------- returns go to whoever raised the trip ('returned_to_reviewer' is kept for trips returned under the earlier one-step-back rule) ----------
const HANDOVERS = ['requisition_submitted', 'requisition_approved', 'trip_submitted', 'missing_submitted', 'missing_head_approved', 'review_escalated', 'negative_margin_to_admin'];
const RETURNS = ['requisition_returned', 'trip_returned', 'missing_returned', 'returned_to_reviewer'];
/** The return still waiting to be answered: nothing has been sent forward since. */
export function pendingReturn<E extends { kind: string }>(events: E[]): E | null {
  const last = [...events].reverse().find((e) => HANDOVERS.includes(e.kind) || RETURNS.includes(e.kind));
  return last && RETURNS.includes(last.kind) ? last : null;
}
const eventsOf = async (db: Db, id: string) => (await db.query('select kind, actor_id, detail from trip_events where trip_id=$1 order by id', [id])).rows as { kind: string; actor_id: string; detail: Row }[];
async function refuseWhileReturned(db: Db, id: string) {
  if (pendingReturn(await eventsOf(db, id))) throw conflict('This was returned for correction. It can be approved only after it is sent forward again.');
}
/** A trip turned down at any stage goes straight back to whoever raised it, with the reason, to correct and resubmit. A margin exception given for the returned figures goes with it. */
async function sendBack(db: Db, actor: Actor, t: Row, reason: string | undefined, kind: 'requisition_returned' | 'trip_returned' | 'missing_returned'): Promise<Row> {
  if (!reason?.trim()) throw invalid({ reason: 'Give a reason for returning' });
  return transition(db, actor, t, 'requisition_returned', kind, { ...reopenCosts(t), cap_exception_by: null, cap_exception_at: null, cap_exception_reason: null, requisition_reviewed_by: null, trip_submitted_by: null }, reason);
}

/** D-P2-03: only an Administrator can release a cost above the base-freight cap; the LR still needs its normal review. */
export async function approveCapException(db: Db, actor: Actor, id: string, reason: string): Promise<Row> {
  requireAbility(actor, 'trip.cap.exception');
  const t = await load(db, actor, id, true);
  if (['issued', 'cancelled'].includes(t.status)) throw conflict('The exception must be approved before the LR is issued');
  if (t.status === 'requisition_returned') throw conflict('This is back with the requisitioner. The exception can be approved once it is submitted again.');
  await refuseWhileReturned(db, t.id);
  if (!reason?.trim()) throw invalid({ reason: 'Give the reason for the exception' });
  if ([t.created_by, t.requisition_submitted_by, t.trip_submitted_by].some((id) => isSelf(actor, id))) throw forbidden('You prepared this trip, so you cannot approve its exception');
  const out = await apply(db, t.id, { cap_exception_by: actor.employeeId, cap_exception_at: new Date(), cap_exception_reason: reason.trim() });
  await ev(db, actor, t.id, 'cap_exception_approved', t.status, t.status, reason);
  return out;
}
/** P2-02: a fixed LR has no per-LR price; Finance approves the vendor amount the advance is computed from. */
export async function approveFixedAmount(db: Db, actor: Actor, id: string, amount: string, note: string): Promise<Row> {
  requireAbility(actor, 'fixed.amount');
  const t = await load(db, actor, id, true);
  if (t.status !== 'issued' || !t.quote?.fixedNoLrPrice) throw conflict('Only an issued fixed LR without a per-LR price takes an approved vendor amount');
  const adv = (await db.query('select status from advances where trip_id=$1', [id])).rows[0];
  if (adv && !['draft', 'returned'].includes(adv.status)) throw conflict('The advance is already in the approval flow; the amount can no longer change');
  const p = rupeesToPaise(amount ?? ''); if (p === null || p <= 0n) throw invalid({ amount: 'Enter the approved vendor amount in rupees (up to 2 decimals)' });
  if (!note?.trim()) throw invalid({ note: 'Give the basis of the amount (contract, rental sheet, owner message)' });
  const out = await apply(db, t.id, { fixed_vendor_amount_paise: p.toString(), fixed_amount_by: actor.employeeId, fixed_amount_at: new Date(), fixed_amount_note: note.trim() });
  await ev(db, actor, t.id, 'fixed_amount_approved', t.status, t.status, note, { amountPaise: p.toString() });
  return out;
}

function separate(actor: Actor, t: Row) {
  if ([t.created_by, t.requisition_submitted_by, t.trip_submitted_by].some((id) => isSelf(actor, id))) throw forbidden('Maker and reviewer must be different people: you prepared or submitted this trip');
}
/** Each charge is a cost; `claim.<key>` is the part the client pays, present only when "billable to client" is ticked. */
function parseCharges(get: (k: string) => unknown) {
  const charges: Row = {}; const errors: Record<string, string> = {};
  const read = (k: string, label: string) => { const s = String(get(k) ?? '').trim(); if (!s) return 0n; const p = rupeesToPaise(s); if (p === null) errors[`charges.${k}`] = `${label}: enter rupees (up to 2 decimals)`; return p ?? 0n; };
  for (const c of CHARGES) {
    const amt = read(c.key, c.label); if (amt > 0n) charges[c.key] = amt.toString();
    if (get(`claim.${c.key}`) === undefined) continue; // not ticked
    const claim = read(`claim.${c.key}`, c.label);
    if (claim > 0n && amt > 0n) charges[`claim.${c.key}`] = claim.toString();
    else if (!errors[`charges.claim.${c.key}`]) errors[amt > 0n ? `charges.claim.${c.key}` : `charges.${c.key}`] = amt > 0n ? `${c.label}: enter how much is claimable from the client` : `${c.label}: enter the amount, or untick billable`;
  }
  return { charges, errors };
}
/** What the Operations Manager keys in for a non-cement trip: rupees as typed. */
export interface TripCosts { vendorCost?: string; charges?: Record<string, string>; dieselLitres?: string; pumpId?: string; noAdvance?: boolean }
/** The cost break-up is entered once, by whichever of the Manager, Head or Administrator approves first; then it is closed. */
export const costsClosed = (t: Row) => t.charges?.split === '1';
/** The approver still has to enter the vendor cost: always for non-cement, otherwise when no contract rate supplies it, or the supplied one is at or above the revenue. */
const costToKey = (q: Quote) => !!q.nonCement || (!!q.needsAdmin && !q.freightFixed) || q.blockers.some((b) => b.code === 'vendor_cost_missing');
function refuseRekey(t: Row, costs: TripCosts) { if (costsClosed(t) && costs.vendorCost !== undefined) throw conflict('The costs for this trip are already entered and closed'); }
/** A returned trip is open again, with the earlier figures still filled in. */
const reopenCosts = (t: Row): Row => { if (!costsClosed(t)) return {}; const { split: _split, ...charges } = t.charges; return { charges }; };
/** Saves the keyed cost and charges on a non-cement trip and returns it with its quote. Any earlier margin exception was for other figures. */
async function keyCosts(db: Db, actor: Actor, t: Row, costs: TripCosts, now: Date): Promise<{ t: Row; q: Quote }> {
  if (!costsClosed(t)) requireAbility(actor, 'trip.cost.view', 'Someone who may see the vendor cost has to enter it before this can be approved');
  const typed = String(costs.vendorCost ?? '').trim();
  const cost = typed ? rupeesToPaise(typed) : t.manual_vendor_cost_paise != null ? BigInt(t.manual_vendor_cost_paise) : null;
  if (cost === null || cost <= 0n) throw invalid({ vendor_cost: 'Enter the vendor cost in rupees' });
  let charges: Row = t.charges ?? {};
  if (costs.charges) {
    const parsed = parseCharges((k) => costs.charges![k]); if (Object.keys(parsed.errors).length) throw invalid(parsed.errors);
    const litres = String(costs.dieselLitres ?? '').trim();
    if (litres && !/^\d+(\.\d{1,2})?$/.test(litres)) throw invalid({ diesel_litres: 'Litres must have at most 2 decimals' });
    charges = { ...parsed.charges, split: '1' };
    if (costs.noAdvance) charges.no_advance = '1';
    if (Number(litres) > 0) { if (!costs.pumpId) throw invalid({ pump_id: 'Choose the petrol pump' }); charges.diesel_litres = litres; charges.pump_id = costs.pumpId; }
  }
  const before = await buildQuote(db, actor, t, { at: now });
  if (before.noDiesel && Number(charges.diesel_litres) > 0) throw invalid({ diesel_litres: 'This business type takes no diesel' });
  let out = await apply(db, t.id, { manual_vendor_cost_paise: cost.toString(), charges });
  if (costs.vendorCost !== undefined) await ev(db, actor, t.id, 'costs_keyed', t.status, t.status);
  let q = await buildQuote(db, actor, out, { at: now });
  const total = (x: Quote) => JSON.stringify([x.components.revenue, x.components.vendorCost, x.components.extraCost]);
  if (out.cap_exception_by && total(before) !== total(q)) { // an earlier exception was for other figures
    out = await apply(db, t.id, { cap_exception_by: null, cap_exception_at: null, cap_exception_reason: null }); q = await buildQuote(db, actor, out, { at: now });
  }
  const bad = q.blockers.find((b) => b.code === 'diesel');
  if (bad) throw invalid({ diesel_litres: bad.message });
  return { t: out, q };
}
export async function reviewRequisition(db: Db, actor: Actor, id: string, decision: 'approve' | 'return', reason?: string, now = new Date(), costs: TripCosts = {}): Promise<Row> {
  requireAbility(actor, 'trip.review');
  const t = await load(db, actor, id, true);
  await reviewerInScope(db, actor, t);
  if (t.status !== 'requisition_submitted') throw conflict('This requisition is not awaiting review');
  assignedReviewer(actor, t);
  separate(actor, t);
  if (decision === 'return') return sendBack(db, actor, t, reason, 'requisition_returned');
  if (actor.role === 'administrator') await refuseWhileReturned(db, t.id);
  refuseRekey(t, costs);
  await validateForSubmit(db, actor, t, now); // revalidate: documents or placement may have changed since submission
  const back: Row = {}; let row = t;
  if (costs.vendorCost !== undefined || costsClosed(t) || costToKey(await buildQuote(db, actor, t, { at: now }))) {
    const keyed = await keyCosts(db, actor, t, costs, now); row = keyed.t;
    if (keyed.q.needsAdmin) {
      // negative margin: the Administrator decides; approving it here is the exception
      if (actor.role !== 'administrator') {
        const out = await apply(db, row.id, { review_level: 'administrator' });
        await ev(db, actor, row.id, 'negative_margin_to_admin', row.status, row.status, 'Vendor cost is 100% of the revenue or more', { from: t.review_level, to: 'administrator' });
        await audit(db, actor, { entityType: 'trip', entityId: row.id, action: 'negative_margin_to_admin', scope: { clientId: row.client_id } });
        return out;
      }
      row = await apply(db, row.id, { cap_exception_by: actor.employeeId, cap_exception_at: now, cap_exception_reason: reason?.trim() || 'Cost approved with the requisition' });
      await ev(db, actor, row.id, 'cap_exception_approved', row.status, row.status, 'Vendor cost at or above the revenue');
      // the Administrator has decided the money; the trip goes back to its usual reviewer for the LR
      back.review_level = 'manager'; // the named manager, or any manager in scope
    }
  }
  return transition(db, actor, row, 'trip_draft', 'requisition_approved', { requisition_reviewed_by: actor.employeeId, ...back });
}
export async function submitTrip(db: Db, actor: Actor, id: string, now = new Date()): Promise<Row> {
  requireAbility(actor, 'trip.submit');
  const t = await load(db, actor, id, true);
  if (t.status !== 'trip_draft') throw conflict('This trip is not at the trip-draft stage');
  await validateForSubmit(db, actor, t, now);
  const route = { review_level: 'operations_head', review_manager_id: null }; // second approval is the Operations Head's
  return transition(db, actor, t, 'trip_submitted', 'trip_submitted', { trip_submitted_by: actor.employeeId, ...route }, null, route);
}

export async function nextSeq(db: Db, orgId: string, scope: string, start: number): Promise<number> {
  const r = await db.query(
    `insert into lr_sequences (org_id, scope, last_seq) values ($1,$2,$3)
     on conflict (org_id, scope) do update set last_seq = lr_sequences.last_seq + 1 returning last_seq`, [orgId, scope, start]);
  return r.rows[0].last_seq as number;
}
/** One system trip number and one LR per trip. The counter row lock makes concurrent issue safe; the LR never renumbers afterwards. */
async function issue(db: Db, actor: Actor, t: Row, kind: string, reason: string | null, q: Quote, now: Date): Promise<Row> {
  if (t.lr_no) throw conflict('An LR is already issued for this trip');
  const s = (await effectiveSettings(db, now)).lr_numbering;
  const year = istDate(now).slice(0, 4);
  const fy = s.sequence_mode === 'fy'; const yearly = fy || s.sequence_mode === 'calendar_year';
  const period = fy ? fyOf(istDate(now)) : year; // ADV/2026-27/0001: the counter restarts on 1 April
  const seq = await nextSeq(db, actor.orgId, yearly ? (fy ? `fy:${period}` : year) : 'all', s.start_seq);
  const tseq = await nextSeq(db, actor.orgId, yearly ? `trip:${fy ? 'fy:' : ''}${period}` : 'trip:all', 1);
  const pad = (n: number, d: number) => String(n).padStart(d, '0');
  const lr = yearly ? `${s.lr_prefix}/${period}/${pad(seq, s.digits)}` : `${s.lr_prefix}-${pad(seq, s.digits)}`;
  const no = yearly ? `TRIP/${period}/${pad(tseq, 6)}` : `TRIP-${pad(tseq, 6)}`;
  const out = await transition(db, actor, t, 'issued', kind, { trip_no: no, lr_no: lr, lr_seq: seq, issued_at: now, issued_by: actor.employeeId, quote: q, rate_line_id: q.rate!.id }, reason, { tripNo: no, lrNo: lr, quoteHash: q.hash, rate: q.rate });
  await notify(db, actor.orgId, { key: `trip.created:${t.id}`, kind: 'trip_created', title: `LR ${lr} issued`, body: `LR ${lr} (${no}) was issued for hard-copy LR ${t.hard_lr_ref ?? '(none)'}.`, link: `/trips/${t.id}`, roles: RECIPIENT_ROLES.trip_created, clientId: t.client_id, also: [t.created_by] });
  return out;
}
function quoteGate(q: Quote, seen?: string | null) {
  if (!q.ok) throw conflict(`The quote is blocked: ${q.blockers.map((b) => b.message).join(' ')}`);
  if (seen && seen !== q.hash) throw conflict('The quote changed since you reviewed it (rate, revision or charges). Review the new quote and approve again.');
}
export async function tripQuote(db: Db, actor: Actor, id: string, opts: { at?: Date; rateLineId?: string | null } = {}): Promise<Quote> {
  const t = await load(db, actor, id);
  if (t.quote) return t.quote as Quote; // issued values are immutable
  return buildQuote(db, actor, t, opts);
}
/** Final scoped review: approve issues the trip number and LR; return keeps history and sends back for correction. */
export async function reviewTrip(db: Db, actor: Actor, id: string, decision: 'approve' | 'return', o: { reason?: string; quoteHash?: string | null; rateLineId?: string | null; now?: Date; costs?: TripCosts } = {}): Promise<Row> {
  requireAbility(actor, 'trip.review');
  const now = o.now ?? new Date();
  const t = await load(db, actor, id, true);
  await reviewerInScope(db, actor, t);
  if (t.status !== 'trip_submitted') throw conflict('This trip is not awaiting final review');
  assignedReviewer(actor, t);
  separate(actor, t);
  if (t.lr_no) { // reopened by a returned advance: the LR is already issued and stays. Approving re-confirms the trip so the advance can be revised; nothing is issued again.
    if (decision === 'return') throw conflict('This LR is already issued, so the trip cannot go back to its indent. Approve to let the advance be revised.');
    await validateForSubmit(db, actor, t, now);
    return transition(db, actor, t, 'issued', 'advance_reapproved', {}, o.reason ?? null);
  }
  // Rejected or sent back at Trip Approval: back to the original indent, which is corrected and approved again before the trip can be resubmitted.
  if (decision === 'return') return sendBack(db, actor, t, o.reason, 'trip_returned');
  if (actor.role === 'administrator') await refuseWhileReturned(db, t.id);
  await validateForSubmit(db, actor, t, now);
  let row = t; const entering = o.costs?.vendorCost !== undefined;
  if (entering) { // nobody has entered them yet, so the final approver does
    refuseRekey(t, o.costs!);
    const keyed = await keyCosts(db, actor, t, o.costs!, now); row = keyed.t;
    if (keyed.q.needsAdmin) {
      if (actor.role !== 'administrator') {
        await ev(db, actor, row.id, 'negative_margin_to_admin', row.status, row.status, 'Vendor cost is 100% of the revenue or more', { from: t.review_level, to: 'administrator' });
        return apply(db, row.id, { review_level: 'administrator' });
      }
      row = await apply(db, row.id, { cap_exception_by: actor.employeeId, cap_exception_at: now, cap_exception_reason: o.reason?.trim() || 'Cost approved with the trip' });
      await ev(db, actor, row.id, 'cap_exception_approved', row.status, row.status, 'Vendor cost at or above the revenue');
    }
  }
  const q = await buildQuote(db, actor, row, { at: now, rateLineId: o.rateLineId });
  quoteGate(q, entering ? null : o.quoteHash); // entering the costs is what changes the quote
  const out = await issue(db, actor, row, 'lr_issued', o.reason ?? null, q, now);
  await autoAdvance(db, actor, actor.employeeId, out, q);
  return out;
}

/** Finance confirms that this issued LR needs no advance. Invoicing then treats the advance as cleared; requesting an advance later withdraws the confirmation. */
export async function confirmZeroAdvance(db: Db, actor: Actor, id: string, reason: string): Promise<Row> {
  requireAbility(actor, 'advance.finance');
  const t = await load(db, actor, id, true);
  if (t.status !== 'issued') throw conflict('Only an issued LR can be confirmed as needing no advance');
  if ((await db.query('select 1 from advances where trip_id=$1', [id])).rowCount) throw conflict('An advance has already been requested on this LR');
  if (!reason?.trim()) throw invalid({ reason: 'Give the reason no advance is needed' });
  const out = await apply(db, id, { advance_zero_by: actor.employeeId, advance_zero_at: new Date(), advance_zero_reason: reason.trim() });
  await ev(db, actor, id, 'zero_advance_confirmed', t.status, t.status, reason);
  await audit(db, actor, { entityType: 'trip', entityId: id, action: 'zero_advance_confirmed', reason, scope: { clientId: t.client_id } });
  return out;
}

/** Missing trip: reason -> Operations Head -> Finance final. No regular reviewer is involved and no step can be skipped. */
export async function createMissingTrip(db: Db, actor: Actor, raw: TripInput, reason: string, now = new Date()): Promise<Row> {
  requireAbility(actor, 'trip.create');
  if (!reason?.trim()) throw invalid({ missing_reason: 'Explain why the trip was not raised in advance' });
  const t = await saveRequisition(db, actor, raw);
  await validateForSubmit(db, actor, t, now, true);
  const out = await apply(db, t.id, { missing_reason: reason.trim(), vehicle_busy_reason: await busyReason(db, t) });
  return transition(db, actor, out, 'missing_head_review', 'missing_submitted', { requisition_submitted_by: actor.employeeId, trip_submitted_by: actor.employeeId }, reason);
}
export async function reviewMissingTrip(db: Db, actor: Actor, id: string, decision: 'approve' | 'return', o: { reason?: string; quoteHash?: string | null; rateLineId?: string | null; now?: Date; costs?: TripCosts } = {}): Promise<Row> {
  const now = o.now ?? new Date();
  const t = await load(db, actor, id, true);
  if (t.status === 'missing_head_review') {
    requireAbility(actor, 'trip.missing.head');
    separate(actor, t);
    if (decision === 'return') return sendBack(db, actor, t, o.reason, 'missing_returned');
    if (actor.role === 'administrator') await refuseWhileReturned(db, t.id);
    refuseRekey(t, o.costs ?? {});
    const row = o.costs?.vendorCost !== undefined || costsClosed(t) || costToKey(await buildQuote(db, actor, t, { at: now })) ? (await keyCosts(db, actor, t, o.costs ?? {}, now)).t : t; // a negative margin then holds the LR until the Administrator excepts it
    return transition(db, actor, row, 'missing_finance_review', 'missing_head_approved', { requisition_reviewed_by: actor.employeeId });
  }
  if (t.status === 'missing_finance_review') {
    requireAbility(actor, 'trip.missing.final');
    separate(actor, t);
    if (isSelf(actor, t.requisition_reviewed_by)) throw forbidden('Finance final approval must be a different person from the Operations Head approval');
    if (decision === 'return') return sendBack(db, actor, t, o.reason, 'missing_returned');
    if (actor.role === 'administrator') await refuseWhileReturned(db, t.id);
    await validateForSubmit(db, actor, t, now);
    const q = await buildQuote(db, actor, t, { at: now, rateLineId: o.rateLineId });
    quoteGate(q, o.quoteHash);
    const out = await issue(db, actor, t, 'lr_issued_missing_trip', o.reason ?? null, q, now);
    // the Finance approver cannot also be the requester: the Operations Head who approved the cost is
    await autoAdvance(db, actor, t.requisition_reviewed_by, out, q);
    return out;
  }
  throw conflict('This trip is not in the missing-trip approval path');
}

// ---------- reads ----------
const SORTS: Record<string, string> = { newest: 't.created_at desc', trip_date: 't.trip_date desc, t.created_at desc', status: 't.status, t.trip_date desc', client: 'c.name, t.trip_date desc', lr: 't.lr_no desc nulls last' };
export interface TripFilter { q?: string; status?: string; clientId?: string; stage?: string; sort?: string; page?: number; limit?: number; mine?: boolean; forMe?: boolean; vendorId?: string; from?: string; to?: string; window?: HistoryWindow }
const STAGES: Record<string, string[]> = {
  requisition: ['draft', 'requisition_submitted', 'requisition_returned'], requisition_open: ['draft', 'requisition_returned'], trip: ['trip_draft', 'trip_submitted'],
  missing: ['missing_head_review', 'missing_finance_review'], issued: ['issued'],
  todo: ['draft', 'requisition_returned'], requisition_review: ['requisition_submitted'], trip_draft: ['trip_draft'], final_review: ['trip_submitted'],
};
export async function listTrips(db: Db, actor: Actor, f: TripFilter = {}) {
  requireAbility(actor, 'trip.view');
  const w: string[] = []; const p: any[] = [];
  const add = (sql: string, v: any) => { p.push(v); w.push(sql.replace('?', `$${p.length}`)); };
  w.push(...tripScope(actor, p));
  if (f.q?.trim()) { p.push(`%${f.q.trim().toLowerCase()}%`); w.push(`(lower(t.hard_lr_ref) like $${p.length} or lower(coalesce(t.lr_no,'')) like $${p.length} or lower(coalesce(t.trip_no,'')) like $${p.length} or lower(c.name) like $${p.length} or lower(v.number) like replace($${p.length}, ' ', '') or lower(r.name) like $${p.length} or lower(t.consignee) like $${p.length})`); }
  if (f.status) add('t.status = ?', f.status);
  if (f.stage && STAGES[f.stage]) add('t.status = any(?)', STAGES[f.stage]);
  if (f.clientId) add('t.client_id = ?', f.clientId);
  if (f.mine) add('t.created_by = ?', actor.employeeId);
  if (f.forMe && !isAdmin(actor)) { // only what decisionBlock would let this person decide
    p.push(actor.employeeId); const me = `$${p.length}`;
    w.push(`not coalesce(${me}::uuid in (t.created_by, t.requisition_submitted_by, t.trip_submitted_by), false)`);
    const level = actor.role === 'operations_head' ? `t.review_level = 'operations_head' or (t.review_level = 'manager' and t.review_manager_id = ${me})`
      : `t.review_level = 'manager' and (t.review_manager_id = ${me}${actor.role === 'operations_manager' ? ' or t.review_manager_id is null' : ''})`;
    w.push(`(t.status not in ('requisition_submitted','trip_submitted') or ${level})`);
    w.push(`(t.status <> 'missing_finance_review' or t.requisition_reviewed_by is distinct from ${me})`);
  }
  if (f.vendorId) add('t.billing_vendor_id = ?', f.vendorId);
  if (f.from) add('t.trip_date >= ?', f.from); if (f.to) add('t.trip_date <= ?', f.to);
  if (f.window && !f.from && !f.to) w.push(windowSql('t.trip_date', TRIP_UNRESOLVED('t'), f.window, p));
  const where = w.length ? `where ${w.join(' and ')}` : '';
  const from = `from trips t join clients c on c.id=t.client_id join vehicles v on v.id=t.vehicle_id join routes r on r.id=t.route_id ${where}`;
  const total = Number((await db.query(`select count(*)::int n ${from}`, p)).rows[0].n);
  const limit = Math.min(f.limit ?? 25, 200); const off = ((f.page ?? 1) - 1) * limit;
  const rows = (await db.query(`select t.*, c.name client_name, v.number vehicle_number, r.name route_name ${from} order by ${SORTS[f.sort ?? 'newest'] ?? SORTS.newest} limit ${limit} offset ${off}`, p)).rows;
  const progress = await postIssueProgress(db, actor, rows.filter((r: Row) => r.status === 'issued').map((r: Row) => r.id));
  return { rows: rows.map((r: Row) => ({ ...redactTrip(actor, r), next: r.status === 'issued' ? postIssueNext(progress.get(r.id) ?? null) : nextAction(r.status, !!r.lr_no, r.review_level) }) as Row), total, limit };
}
/** Messages about the vendor cost name figures or percentages; whoever may not see it is told only that it is being handled. */
const COST_CODES = ['cost_over_cap', 'cost_over_cap_excepted', 'margin_not_positive', 'margin_excepted', 'fixed_min_margin', 'vendor_cost_missing', 'diesel'];
/** A quote without its vendor cost, charges, margin and advance: the price stays. */
function hideCost(q: Quote): Quote {
  const say = (x: Quote['blockers']) => x.filter((b) => b.code !== 'vendor_cost_missing').map((b) => (COST_CODES.includes(b.code) ? { code: 'cost_hidden', message: 'The cost of this trip needs the Administrator’s approval.' } : b));
  return { ...q, components: { ...q.components, charges: {}, extraCost: {}, recordedOnly: {}, vendorCost: '0', margin: '0' }, advance: null, advancePct: null, split: undefined, retainedInputs: undefined, blockers: say(q.blockers), warnings: q.warnings?.filter((b) => !COST_CODES.includes(b.code)), costHidden: true } as Quote;
}
/** The price is for authorised roles only, and the vendor cost, charges and margin for fewer still. */
export function redactTrip(actor: Actor, t: Row): Row {
  const cost = can(actor, 'trip.cost.view');
  if (!cost) { t = { ...t, quote: t.quote ? hideCost(t.quote) : t.quote }; delete t.manual_vendor_cost_paise; delete t.charges; delete t.fixed_vendor_amount_paise; delete t.fixed_amount_note; }
  if (can(actor, 'trip.financials.view')) return t;
  const rest = { ...t }; const quote = rest.quote; delete rest.manual_vendor_cost_paise; delete rest.charges; delete rest.quote;
  return { ...rest, quote: quote ? { rate: quote.rate ? { line_ref: quote.rate.line_ref } : null, hash: quote.hash, ok: quote.ok } : null, financialsHidden: true };
}
export async function getTrip(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'trip.view');
  const t = await load(db, actor, id);
  const events = (await db.query(`select e.*, emp.full_name actor_name from trip_events e left join employees emp on emp.id=e.actor_id where e.trip_id=$1 order by e.id`, [id])).rows;
  const names = (await db.query(`select (select name from clients where id=$1) client, (select number from vehicles where id=$2) vehicle, (select name from routes where id=$3) route, (select name from places where id=$4) origin, (select name from places where id=$5) destination, (select name from vendors where id=$6) billing_vendor, (select name from vendors where id=$7) primary_vendor, (select name from vendors where id=$8) allocating_vendor, (select name from drivers where id=$9) driver`,
    [t.client_id, t.vehicle_id, t.route_id, t.origin_place_id, t.destination_place_id, t.billing_vendor_id, t.primary_vendor_id, t.allocating_vendor_id, t.driver_id])).rows[0];
  const advance = (await db.query('select * from advances where trip_id=$1', [id])).rows[0] ?? null;
  const progress = t.status === 'issued' ? await postIssueProgress(db, actor, [id]) : null;
  return { trip: redactTrip(actor, t), events, names, advance: advance && can(actor, 'advance.view') ? advance : null, next: t.status === 'issued' ? postIssueNext(progress?.get(id) ?? null) : nextAction(t.status, !!t.lr_no, t.review_level), progress: progress?.get(id) ?? null, role: ROLE_LABEL[actor.role] };
}
/** What blocks this trip right now, keyed by the field it concerns (shown beside the field), plus the live or frozen quote. */
export async function tripBlockers(db: Db, actor: Actor, id: string, at = new Date()) {
  const t = await load(db, actor, id);
  const live = !['issued', 'cancelled'].includes(t.status);
  const fields: Record<string, string> = {};
  if (live) for (const i of await eligibilityIssues(db, actor, t, at)) { const k = FIELD_OF_ISSUE.find(([re]) => re.test(i.code))?.[1] ?? 'vehicle_id'; fields[k] = fields[k] ? `${fields[k]}; ${i.message}` : i.message; }
  const quote: Quote | null = t.quote ?? (live ? await buildQuote(db, actor, t, { at }) : null);
  return { fields, quote: quote && !can(actor, 'trip.cost.view') ? hideCost(quote) : quote };
}
/** Issued trips with every step done and only the closing left. */
export async function tripsToClose(db: Db, actor: Actor): Promise<{ id: string; lr_no: string; client: string }[]> {
  const p: any[] = []; const w = tripScope(actor, p);
  const rows = (await db.query(`select t.id, t.lr_no, c.name client from trips t join clients c on c.id=t.client_id join routes r on r.id=t.route_id join pod_records pd on pd.trip_id=t.id and pd.status='accepted'
    where t.status='issued' and exists (select 1 from invoice_lrs l join invoices i on i.id=l.invoice_id where l.trip_id=t.id and l.active and i.status='approved') and not exists (select 1 from trip_events e where e.trip_id=t.id and e.kind='closed')${w.map((x) => ` and ${x}`).join('')} order by t.lr_no`, p)).rows as { id: string; lr_no: string; client: string }[];
  const at = await postIssueProgress(db, actor, rows.map((r) => r.id));
  return rows.filter((r) => postIssueNext(at.get(r.id) ?? null).label === 'Review trip closure');
}
export async function closeTrip(db: Db, actor: Actor, id: string): Promise<Row> { requireAbility(actor, 'settlement.approve'); const t = await load(db, actor, id, true); if (t.status !== 'issued') throw conflict('Only issued trips can be closed'); const p = (await postIssueProgress(db, actor, [id])).get(id); if (!p || p.delivery === 'failed' || p.deliveryException || p.pod !== 'accepted' || (p.advance && !advanceCleared(p)) || p.invoice !== 'approved' || !p.vendorPaid) throw conflict('Complete advance, POD, invoice and vendor settlement before closing'); if (p.closed) return t; await ev(db, actor, id, 'closed', t.status, t.status, null); await audit(db, actor, { entityType: 'trip', entityId: id, action: 'close' }); return t; }
/** The person who raised a trip takes it back to correct or cancel it, at any step before the LR: without this a trip whose vehicle papers lapsed mid-way was stuck. */
export async function recallTrip(db: Db, actor: Actor, id: string, reason: string): Promise<Row> {
  requireAbility(actor, 'trip.create');
  const t = await load(db, actor, id, true);
  if (notOwner(actor, t.created_by)) throw forbidden('Only the person who raised this trip can take it back');
  if (t.lr_no || !RECALLABLE.includes(t.status)) throw conflict('A trip can be taken back only while it is being approved, before its LR is issued');
  if (!reason?.trim()) throw invalid({ reason: 'Say why you are taking it back' });
  return transition(db, actor, t, 'requisition_returned', 'recalled', { ...reopenCosts(t), cap_exception_by: null, cap_exception_at: null, cap_exception_reason: null }, reason);
}
export const RECALLABLE = ['requisition_submitted', 'trip_draft', 'trip_submitted', 'missing_head_review', 'missing_finance_review'];
export async function cancelDraft(db: Db, actor: Actor, id: string): Promise<Row> {
  requireAbility(actor, 'trip.create');
  const t = await load(db, actor, id, true);
  if (!['draft', 'requisition_returned'].includes(t.status) || notOwner(actor, t.created_by)) throw forbidden('Only your own draft can be cancelled');
  return transition(db, actor, t, 'cancelled', 'cancelled');
}

// ---------- an issued LR: Operations asks to cancel it, the Administrator decides ----------
/** Why this LR cannot be cancelled now; null when it can. Checked when it is asked for and again when it is approved. */
export async function lrCancelBlocker(db: Db, tripId: string): Promise<string | null> {
  const a = (await db.query(`select a.id, a.status, exists(select 1 from payment_allocations pa join advance_payments p on p.id=pa.payment_id where pa.advance_id=a.id and p.status='recorded') paid,
      (select b.batch_no from advance_batch_rows br join advance_batches b on b.id=br.batch_id where br.advance_id=a.id and b.status in ('draft','verified') limit 1) sheet from advances a where a.trip_id=$1 for update of a`, [tripId])).rows[0];
  if (a && (a.paid || a.status === 'paid')) return 'The advance on this LR is already paid, so it cannot be cancelled';
  if (a && ['in_batch', 'verified'].includes(a.status)) return `The advance on this LR is on payment sheet ${a.sheet ?? ''}. Finance must return that sheet first`;
  const inv = (await db.query(`select i.invoice_no from invoice_lrs l join invoices i on i.id=l.invoice_id where l.trip_id=$1 and l.active`, [tripId])).rows[0];
  if (inv) return `This LR is on client invoice ${inv.invoice_no}, so it cannot be cancelled`;
  const st = (await db.query(`select s.settlement_no from settlement_lrs l join vendor_settlements s on s.id=l.settlement_id where l.trip_id=$1 and l.active`, [tripId])).rows[0];
  if (st) return `This LR is on vendor settlement ${st.settlement_no}, so it cannot be cancelled`;
  return null;
}
const hasLiveLr = (t: Row) => !!t.lr_no && ['issued', 'trip_submitted'].includes(t.status);
export async function requestLrCancel(db: Db, actor: Actor, id: string, reason: string): Promise<Row> {
  requireAbility(actor, 'trip.create');
  const t = await load(db, actor, id, true);
  if (!hasLiveLr(t)) throw conflict('Only an issued LR can be cancelled here');
  if (!reason?.trim()) throw invalid({ reason: 'Say why this LR must be cancelled' });
  const why = await lrCancelBlocker(db, id); if (why) throw conflict(why);
  if ((await db.query(`select 1 from lr_cancellations where trip_id=$1 and status='pending'`, [id])).rowCount) throw conflict('A cancellation is already waiting for the Administrator');
  const r = (await db.query(`insert into lr_cancellations (org_id, trip_id, reason, requested_by) values ($1,$2,$3,$4) returning *`, [actor.orgId, id, reason.trim(), actor.employeeId])).rows[0];
  await ev(db, actor, id, 'cancellation_requested', t.status, t.status, reason);
  await audit(db, actor, { entityType: 'trip', entityId: id, action: 'cancellation_requested', reason, scope: { clientId: t.client_id } });
  return r;
}
export async function decideLrCancel(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject', reason = ''): Promise<Row> {
  requireAbility(actor, 'trip.cancel.approve');
  const t = await load(db, actor, id, true);
  const c = (await db.query(`select * from lr_cancellations where trip_id=$1 and status='pending' for update`, [id])).rows[0];
  if (!c) throw conflict('No cancellation is waiting for a decision on this LR');
  if (isSelf(actor, c.requested_by)) throw forbidden('A different person must decide a cancellation you asked for');
  if (decision === 'reject' && !reason.trim()) throw invalid({ reason: 'Give the reason' });
  if (decision === 'approve') { if (!hasLiveLr(t)) throw conflict('Only an issued LR can be cancelled here'); const why = await lrCancelBlocker(db, id); if (why) throw conflict(why); }
  await db.query(`update lr_cancellations set status=$2, decided_by=$3, decided_at=now(), decided_reason=$4 where id=$1`, [c.id, decision === 'approve' ? 'approved' : 'rejected', actor.employeeId, reason.trim() || null]);
  if (decision === 'reject') { await ev(db, actor, id, 'cancellation_rejected', t.status, t.status, reason); return t; }
  // what was still open on the LR closes with it; approved extras and recoveries stay owed
  const adv = (await db.query(`update advances set status='cancelled', updated_at=now() where trip_id=$1 and status <> 'cancelled' returning id`, [id])).rows[0];
  if (adv) await db.query(`insert into advance_events (org_id, advance_id, kind, from_status, to_status, actor_id, actor_role, reason) values ($1,$2,'lr_cancelled',null,'cancelled',$3,$4,$5)`, [actor.orgId, adv.id, actor.employeeId, actor.role, c.reason]);
  await db.query(`update adjustments set status='rejected', review_reason='The LR was cancelled', reviewed_by=$2, decided_at=now() where trip_id=$1 and status in ('proposed','returned')`, [id, actor.employeeId]);
  await db.query(`update corrections set status='rejected', decided_reason='The LR was cancelled', decided_by=$2, decided_at=now() where trip_id=$1 and status='pending'`, [id, actor.employeeId]);
  return transition(db, actor, t, 'cancelled', 'lr_cancelled', {}, c.reason);
}

/** An e-way bill is often extended on the road, so its date can be set after the LR is issued too. */
export async function setEwayValidity(db: Db, actor: Actor, id: string, date: string): Promise<Row> {
  requireAbility(actor, 'trip.create');
  const t = await load(db, actor, id, true);
  if (t.status !== 'issued') throw conflict('The date is changed here only on an issued LR; before that, edit the requisition');
  if (!isValidDate(date)) throw invalid({ eway_valid_date: 'Enter the date the e-way bill is valid until' });
  const out = await apply(db, id, { extra: { ...t.extra, eway_valid_date: date } });
  await ev(db, actor, id, 'eway_validity_set', t.status, t.status, null, { from: t.extra?.eway_valid_date ?? null, to: date });
  return out;
}
export { AppError };

/** Admin maintains each executive's reporting managers (Q1). Several are allowed; the creator picks one per requisition. */
export async function setReportingManager(db: Db, actor: Actor, employeeId: string, managerId: string, add: boolean): Promise<void> {
  requireAbility(actor, 'employee.manage');
  if (employeeId === managerId) throw invalid({ manager_id: 'A person cannot report to themselves' });
  if (add) {
    // A reporting manager reviews requisitions, so they must be an active person who may review trips (give the permission first if not).
    const m = await loadActor(db, managerId).catch(() => null);
    if (!m || m.status !== 'active') throw invalid({ manager_id: 'Choose an active person' });
    if (!can(m, 'trip.review')) throw invalid({ manager_id: 'This person cannot review trips yet. Tick "Approve requisitions and issue LRs" for them under their access first' });
    // No loops: the new manager must not already report (directly or further up) to this person.
    const loop = (await db.query(`with recursive up as (select manager_id from reporting_managers where employee_id=$1 union select r.manager_id from reporting_managers r join up on r.employee_id=up.manager_id) select 1 from up where manager_id=$2`, [managerId, employeeId])).rowCount;
    if (loop) throw invalid({ manager_id: 'That would make a loop: this person already sits above them' });
    await db.query('insert into reporting_managers (org_id, employee_id, manager_id, created_by) values ($1,$2,$3,$4) on conflict (employee_id, manager_id) do nothing', [actor.orgId, employeeId, managerId, actor.employeeId]);
  } else await db.query('delete from reporting_managers where employee_id=$1 and manager_id=$2', [employeeId, managerId]);
  await audit(db, actor, { entityType: 'reporting_manager', entityId: employeeId, action: add ? 'add' : 'remove', detail: { managerId } });
}
export async function listReportingManagers(db: Db) {
  return (await db.query(`select r.employee_id, e.full_name employee, r.manager_id, m.full_name manager from reporting_managers r join employees e on e.id=r.employee_id join employees m on m.id=r.manager_id order by e.full_name, m.full_name`)).rows;
}

/** The one correction an approved edit request buys on a trip: details that no price, settlement or invoice is worked out from. */
export async function correctTrip(db: Db, actor: Actor, id: string, raw: { driver_id: string; consignee: string; hard_lr_ref?: string }) {
  requireAbility(actor, 'trip.create', 'Trip details are corrected by Operations');
  const t = await load(db, actor, id, true);
  if (t.status === 'cancelled') throw conflict('A cancelled trip cannot be edited');
  const next = { driver_id: raw.driver_id || null, consignee: raw.consignee.trim(), hard_lr_ref: raw.hard_lr_ref === undefined ? t.hard_lr_ref : raw.hard_lr_ref.trim() || null };
  const e: FieldErrors = {};
  if (t.lr_no && next.hard_lr_ref !== t.hard_lr_ref) e.hard_lr_ref = 'The hard-copy LR number is fixed once the LR is issued. If it is wrong, ask to cancel the LR';
  if (!next.consignee) e.consignee = 'Consignee is required';
  if (t.driver_id && !next.driver_id) e.driver_id = 'Choose a driver';
  if (next.driver_id && next.driver_id !== t.driver_id) {
    const d = (await db.query('select status, vendor_id from drivers where id=$1', [next.driver_id])).rows[0];
    if (!d || d.status !== 'active') e.driver_id = 'Driver is not active';
    else if (d.vendor_id && d.vendor_id !== t.primary_vendor_id && d.vendor_id !== t.billing_vendor_id) e.driver_id = 'Driver belongs to a different vendor';
  }
  if (Object.keys(e).length) throw invalid(e);
  const changes = Object.fromEntries(Object.entries(next).filter(([k, v]) => (t[k] ?? null) !== v).map(([k, v]) => [k, { from: t[k] ?? null, to: v }]));
  if (!Object.keys(changes).length) throw invalid({ consignee: 'Nothing was changed' });
  if (!(await consumeEditAuthorisation(db, actor, { targetType: 'trip', targetId: id }))) throw forbidden('You need an approved edit request for this trip');
  try { await apply(db, id, next); } catch (err: any) {
    if (err.code === '23505') throw invalid({ hard_lr_ref: 'This hard-copy LR reference is already used on another trip' });
    throw err;
  }
  await ev(db, actor, id, 'edited', t.status, t.status, null, changes);
  await audit(db, actor, { entityType: 'trip', entityId: id, action: 'correct', scope: { clientId: t.client_id }, detail: { changes } });
}

/** Price, bank references and the vendor's F&F balance for one trip: what managers and the Head may read without the Finance screens. Call after getTrip (scope). */
export async function tripPayments(db: Db, actor: Actor, t: Row) {
  if (!can(actor, 'trip.payments.view')) return null;
  const utrs = (await db.query(`select p.utr, p.paid_on::text on_date, p.status, 'Advance' as what from payment_allocations pa join advances a on a.id = pa.advance_id join advance_payments p on p.id = pa.payment_id where a.trip_id = $1 and p.utr is not null
    union all select sp.utr, sp.paid_on::text, sp.status, 'F&F' from settlement_lrs sl join settlement_payments sp on sp.settlement_id = sl.settlement_id where sl.trip_id = $1 and sl.active order by 2`, [t.id])).rows as { utr: string; on_date: string; status: string; what: string }[];
  const f = (await db.query(`select s.id, s.settlement_no, s.status, (sl.vendor_cost_paise + sl.extras_paise - sl.recoveries_paise - sl.advance_bank_paise - sl.advance_diesel_paise - sl.extras_paid_paise)::text balance,
      exists (select 1 from settlement_payments p where p.settlement_id = s.id and p.leg = 'base' and p.status = 'recorded') paid from settlement_lrs sl join vendor_settlements s on s.id = sl.settlement_id where sl.trip_id = $1 and sl.active`, [t.id])).rows[0] ?? null;
  return { price: (t.quote?.components?.revenue ?? null) as string | null, utrs, fnf: (can(actor, 'trip.cost.view') ? f : null) as { id: string; settlement_no: string | null; status: string; balance: string; paid: boolean } | null };
}
