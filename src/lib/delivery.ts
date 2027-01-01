// Phase 3: delivery milestone, POD (soft/hard), final-settlement eligibility, restricted corrections.
import type { Db } from './db';
import { type Actor, requireAbility, isSelf } from './access';
import { conflict, forbidden, invalid, notFound } from './errors';
import { audit } from './audit';
import { effectiveSettings } from './workflow';
import { isValidDate, istDate, istLocalToUtc } from './time';
import { loadTrip, type Row } from './trips';
import { tripScope } from './scope';

export const POD_LABEL: Record<string, string> = { missing: 'Missing', submitted: 'Submitted for review', insufficient: 'Insufficient', rejected: 'Rejected', accepted: 'Accepted' };

export async function ev(db: Db, actor: Actor, entityType: string, entityId: string, kind: string, o: { reason?: string | null; detail?: Record<string, unknown>; effectiveDate?: string | null } = {}) {
  await db.query(`insert into p3_events (org_id, entity_type, entity_id, kind, actor_id, actor_role, reason, detail, effective_date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [actor.orgId, entityType, entityId, kind, actor.employeeId, actor.role, o.reason ?? null, JSON.stringify(o.detail ?? {}), o.effectiveDate ?? null]);
}
export async function events(db: Db, entityType: string, entityId: string) {
  return (await db.query(`select e.*, m.full_name actor_name from p3_events e left join employees m on m.id = e.actor_id where e.entity_type=$1 and e.entity_id=$2 order by e.id`, [entityType, entityId])).rows;
}

export const addDays = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400000);
export const monthOf = (d: string) => d.slice(0, 7);

async function issuedTrip(db: Db, actor: Actor, tripId: string, lock = false): Promise<Row> {
  const t = await loadTrip(db, actor, tripId, lock);
  if (t.status !== 'issued') throw conflict('Delivery and POD are recorded only on an issued LR');
  return t;
}

export const POD_MAX_DAYS = 7;      // owner decision P3-02: up to 7 days after delivery
export const FORFEIT_DAYS = 45;     // owner decision P3-04: day 45 qualifies, day 46 does not

/** Effective POD policy. Mode: the Client Master decides (soft or hard). Window: client, then route, then the default setting, never more than 7 calendar days. */
export async function resolvePodPolicy(db: Db, t: Row, now = new Date()) {
  const c = (await db.query('select pod_mode, pod_days, revision from clients where id=$1', [t.client_id])).rows[0];
  const r = (await db.query('select transit_days, revision from routes where id=$1', [t.route_id])).rows[0];
  const s = (await effectiveSettings(db, now)).pod_invoicing;
  const mode: 'soft' | 'hard' = c.pod_mode === 'hard' ? 'hard' : 'soft';
  let tat: number | null = null; let source: string | null = null;
  if (c.pod_days !== null) { tat = c.pod_days; source = 'client'; } else if (s.default_pod_days !== null) { tat = s.default_pod_days; source = 'default'; }
  if (tat !== null && tat > POD_MAX_DAYS) { tat = POD_MAX_DAYS; source = `${source} (capped at ${POD_MAX_DAYS})`; }
  return { mode, tat, source, revision: `client r${c.revision} / route r${r.revision}`, commitmentDays: (t.transit_days ?? r.transit_days) as number | null };
}

/** Nearest next settlement month that is still open. Phase 4 closes months; Phase 3 only reads them. */
export async function nextOpenMonth(db: Db, orgId: string, month: string): Promise<string> {
  const closed = new Set((await db.query('select month from settlement_months where org_id=$1', [orgId])).rows.map((r) => r.month as string));
  let m = month;
  while (closed.has(m)) { const [y, mo] = m.split('-').map(Number); m = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; }
  return m;
}

async function ensurePod(db: Db, actor: Actor, t: Row, delivery: Row | null, now: Date): Promise<Row> {
  const pol = await resolvePodPolicy(db, t, now);
  // Actual delivery drives the live due date. Without it the dates are a FORECAST (trip date + route Delivery TAT), or the trip date when the route has none.
  const baseDate: string = delivery ? delivery.delivery_date : pol.commitmentDays !== null ? addDays(t.trip_date, pol.commitmentDays) : t.trip_date;
  const baseSource = delivery ? 'delivery' : pol.commitmentDays !== null ? 'forecast' : 'trip_date';
  const due = pol.tat === null ? null : addDays(baseDate, pol.tat);
  const cutoff = delivery ? addDays(delivery.delivery_date, FORFEIT_DAYS) : null;
  const ex = (await db.query('select * from pod_records where trip_id=$1', [t.id])).rows[0];
  if (ex) {
    if (ex.status !== 'accepted') await db.query(`update pod_records set mode=$2, tat_days=$3, tat_source=$4, base_date=$5, base_source=$6, due_date=$7, policy_revision=$8, delivery_missing=$9, cutoff_date=$10, updated_at=now() where id=$1`, [ex.id, pol.mode, pol.tat, pol.source, baseDate, baseSource, due, pol.revision, !delivery, cutoff]);
    return (await db.query('select * from pod_records where id=$1', [ex.id])).rows[0];
  }
  return (await db.query(`insert into pod_records (org_id, trip_id, mode, tat_days, tat_source, base_date, base_source, due_date, policy_revision, service_month, delivery_missing, cutoff_date) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [actor.orgId, t.id, pol.mode, pol.tat, pol.source, baseDate, baseSource, due, pol.revision, monthOf(t.trip_date), !delivery, cutoff])).rows[0];
}

export interface DeliveryInput { delivered_at?: string; outcome?: string; delivered_tonnes?: string; exception_kind?: string; exception_note?: string }
function exceptionErrors(outcome: string, kind: string | null, note: string) {
  const e: Record<string, string> = {};
  if (!['delivered', 'partial', 'failed'].includes(outcome)) e.outcome = 'Choose delivered, partial or failed';
  if (kind && !['shortage', 'damage', 'other'].includes(kind)) e.exception_kind = 'Choose shortage, damage or other';
  if ((outcome !== 'delivered' || kind) && !note) e.exception_note = 'Describe the exception';
  return e;
}
/** A partial delivery says how much arrived: the bill is based on it. Any other outcome carries no quantity. */
function partialTonnes(outcome: string, raw: string | undefined, t: Row): { tonnes: string | null; error: Record<string, string> } {
  if (outcome !== 'partial') return { tonnes: null, error: {} };
  const v = (raw ?? '').trim();
  const ok = /^\d{1,7}(\.\d{1,3})?$/.test(v) && Number(v) > 0 && Number(v) < Number(t.tonnes);
  return ok ? { tonnes: v, error: {} } : { tonnes: null, error: { delivered_tonnes: `Enter the tonnes delivered: above 0 and below the ${Number(t.tonnes)} loaded` } };
}
/** A forfeiture counts only while it matches the current delivery and POD dates; older facts stay as history. */
/** True when this person recorded the delivery problem, so someone else must clear it. */
async function ownException(db: Db, actor: Actor, tripId: string, d: Row): Promise<boolean> {
  const by = (await db.query(`select actor_id from p3_events where entity_type='trip' and entity_id=$1 and kind='exception_recorded' order by id desc limit 1`, [tripId])).rows[0]?.actor_id ?? d.recorded_by;
  return isSelf(actor, by) || (d.outcome !== 'delivered' && isSelf(actor, d.recorded_by));
}
export const LIVE_FORFEITURE = `exists (select 1 from deliveries fd join pod_records fp on fp.trip_id=fd.trip_id where fd.trip_id=f.trip_id and fd.delivery_date=f.delivery_date and fp.qualifying_received_date=f.qualifying_date)`;
export async function recordDelivery(db: Db, actor: Actor, tripId: string, input: DeliveryInput, now = new Date()): Promise<Row> {
  requireAbility(actor, 'delivery.record');
  const t = await issuedTrip(db, actor, tripId, true);
  const e: Record<string, string> = {};
  let at: Date | null;
  try { at = input.delivered_at ? istLocalToUtc(input.delivered_at) : null; } catch { at = null; }
  if (!at) e.delivered_at = 'Enter the actual delivery date and time (IST)';
  else if (at.getTime() > now.getTime()) e.delivered_at = 'Delivery cannot be in the future';
  else if (istDate(at) < t.trip_date) e.delivered_at = `Delivery cannot be before the trip date (${t.trip_date})`;
  const outcome = input.outcome || 'delivered';
  const kind = input.exception_kind || null; const note = (input.exception_note ?? '').trim();
  const part = partialTonnes(outcome, input.delivered_tonnes, t);
  Object.assign(e, exceptionErrors(outcome, kind, note), part.error);
  if (Object.keys(e).length) throw invalid(e);
  if ((await db.query('select 1 from deliveries where trip_id=$1', [tripId])).rowCount) throw conflict('A delivery is already recorded. Use a correction request.');
  const route = (await db.query('select transit_days from routes where id=$1', [t.route_id])).rows[0];
  const d = (await db.query(`insert into deliveries (org_id, trip_id, delivered_at, delivery_date, outcome, exception_kind, exception_note, commitment_days, recorded_by, delivered_tonnes) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
    [actor.orgId, tripId, at, istDate(at!), outcome, kind, note || null, t.transit_days ?? route.transit_days, actor.employeeId, part.tonnes])).rows[0];
  const pod = await ensurePod(db, actor, t, d, now);
  if (pod.status === 'accepted') await redate(db, actor, t, pod, d.delivery_date);
  await ev(db, actor, 'trip', tripId, 'delivery_recorded', { detail: { delivered_at: at!.toISOString(), outcome, exception_kind: kind }, effectiveDate: d.delivery_date });
  await audit(db, actor, { entityType: 'delivery', entityId: d.id, action: 'record', detail: { tripId } });
  return d;
}

/** Releases a delivery exception so billing can proceed (independent of whoever recorded it). */
export async function clearException(db: Db, actor: Actor, tripId: string, reason: string): Promise<void> {
  requireAbility(actor, 'pod.review');
  const t = await issuedTrip(db, actor, tripId, true);
  const d = (await db.query('select * from deliveries where trip_id=$1 for update', [tripId])).rows[0];
  if (!d || (d.outcome === 'delivered' && !d.exception_kind)) throw conflict('This LR has no delivery exception');
  if (d.outcome === 'failed') throw conflict('A failed delivery cannot be cleared. Once the goods are delivered, request a delivery correction with the new outcome.');
  if (await ownException(db, actor, tripId, d)) throw forbidden('A different person must clear a delivery exception you recorded');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason the exception is cleared' });
  await db.query(`update deliveries set exception_cleared_by=$2, exception_cleared_reason=$3, exception_cleared_at=now(), revision=revision+1, updated_at=now() where id=$1`, [d.id, actor.employeeId, reason.trim()]);
  await ev(db, actor, 'trip', t.id, 'delivery_exception_cleared', { reason: reason.trim() });
}

export async function getDelivery(db: Db, actor: Actor, tripId: string) {
  const t = await loadTrip(db, actor, tripId);
  const d = (await db.query('select * from deliveries where trip_id=$1', [tripId])).rows[0] ?? null;
  const pod = (await db.query('select * from pod_records where trip_id=$1', [tripId])).rows[0] ?? null;
  const proofs = Number((await db.query(`select count(*)::int n from attachments where owner_type='trip' and owner_id=$1 and kind='pod'`, [tripId])).rows[0].n);
  const tat = d ? daysBetween(t.trip_date, d.delivery_date) : null;
  const forfeiture = (await db.query(`select f.* from vendor_forfeitures f where f.trip_id=$1 and ${LIVE_FORFEITURE}`, [tripId])).rows[0] ?? null;
  const ownProblem = !!d && !d.exception_cleared_at && (!!d.exception_kind || d.outcome !== 'delivered') && await ownException(db, actor, tripId, d);
  return { trip: t, delivery: d, ownProblem, pod, proofs, forfeiture, deliveryTatDays: tat, commitmentDays: d?.commitment_days ?? null,
    lateVsCommitment: d && d.commitment_days !== null ? tat! > d.commitment_days : null, events: await events(db, 'trip', tripId) };
}

export interface PodInput { reference?: string; received_date?: string; soft_copy?: boolean; physical_received_date?: string; follow_up_comment?: string; next_action?: string; next_action_date?: string; exception_kind?: string; exception_note?: string }
/** Records what has been received. The status is derived: soft needs reference + date + an uploaded proof; hard needs recorded physical receipt (a soft proof alone is insufficient). */
export async function recordPod(db: Db, actor: Actor, tripId: string, input: PodInput, now = new Date()): Promise<Row> {
  requireAbility(actor, 'pod.record');
  const t = await issuedTrip(db, actor, tripId, true);
  const delivery = (await db.query('select * from deliveries where trip_id=$1', [tripId])).rows[0] ?? null;
  if (delivery?.outcome === 'failed') throw conflict('This delivery failed, so there is no proof of delivery. Request a delivery correction once the goods are delivered.');
  let pod = await ensurePod(db, actor, t, delivery, now);
  if (pod.status === 'accepted') throw conflict('This POD is accepted. Use a correction request to change it.');
  const today = istDate(now); const e: Record<string, string> = {};
  const date = (k: 'received_date' | 'physical_received_date', label: string) => { const v = (input[k] ?? '').trim(); if (!v) return null; if (!isValidDate(v)) e[k] = `${label}: use a valid date`; else if (v > today) e[k] = `${label} cannot be in the future`; else if (v < t.trip_date) e[k] = `${label} cannot be before the trip date`; else if (delivery && v < delivery.delivery_date) e[k] = `${label} cannot be before the delivery (${delivery.delivery_date})`; return v; };
  const received = date('received_date', 'Received date'); const physical = date('physical_received_date', 'Physical receipt date');
  const reference = (input.reference ?? '').trim() || null;
  const proofs = Number((await db.query(`select count(*)::int n from attachments where owner_type='trip' and owner_id=$1 and kind='pod'`, [tripId])).rows[0].n);
  if (input.soft_copy && proofs === 0) e.soft_copy = 'Upload the soft-copy proof first; the box can be ticked only after a successful private upload';
  if (input.next_action_date && !isValidDate(input.next_action_date)) e.next_action_date = 'Use a valid date';
  // a shortage or damage is often found only when the signed POD comes back
  const kind = input.exception_kind || null, note = (input.exception_note ?? '').trim();
  const found = !!delivery && input.exception_kind !== undefined && (kind !== delivery.exception_kind || note !== (delivery.exception_note ?? ''));
  if (found && delivery.exception_kind) e.exception_kind = 'An exception is already recorded. Request a delivery correction to change it; a different person decides.'; // or its recorder could wipe it here, skipping clearance and the F&F deduction
  else if (found) Object.assign(e, exceptionErrors(delivery.outcome, kind, note));
  if (Object.keys(e).length) throw invalid(e);
  if (found) {
    await db.query(`update deliveries set exception_kind=$2, exception_note=$3, exception_cleared_by=null, exception_cleared_reason=null, exception_cleared_at=null, revision=revision+1, updated_at=now() where id=$1`, [delivery.id, kind, note || null]);
    await ev(db, actor, 'trip', tripId, 'exception_recorded', { reason: note || null, detail: { from: delivery.exception_kind, to: kind } });
  }
  const soft = !!input.soft_copy;
  let status: string;
  if (pod.mode === 'soft') status = reference && received && soft ? 'submitted' : 'missing';
  else status = reference && physical ? 'submitted' : soft && proofs > 0 ? 'insufficient' : 'missing';
  pod = (await db.query(`update pod_records set reference=$2, received_date=$3, soft_copy=$4, physical_received_date=$5, physical_verifier=$6, status=$7, recorded_by=$8, review_reason=null,
      follow_up_owner=coalesce(follow_up_owner,$8), follow_up_comment=coalesce($9, follow_up_comment), next_action=coalesce($10, next_action), next_action_date=coalesce($11::date, next_action_date), updated_at=now() where id=$1 returning *`,
    [pod.id, reference, received, soft, physical, physical ? actor.employeeId : null, status, actor.employeeId, input.follow_up_comment?.trim() || null, input.next_action?.trim() || null, input.next_action_date || null])).rows[0];
  await ev(db, actor, 'trip', tripId, 'pod_recorded', { detail: { status, mode: pod.mode, reference, received, physical, soft, proofs } });
  return pod;
}

/** Late, eligible month and the 45-day vendor forfeiture all follow from the delivery and receipt dates, so a corrected date works them out again. Only an ACTUAL delivery date starts the 45-day clock. */
async function timing(db: Db, actor: Actor, t: Row, pod: Row, qualifying: string, delivered: string | null) {
  const late = qualifying > pod.due_date; const candidate: string = late ? monthOf(qualifying) : pod.service_month;
  const eligible = await nextOpenMonth(db, actor.orgId, candidate);
  const cutoff = delivered ? addDays(delivered, FORFEIT_DAYS) : null; const forfeited = !!cutoff && qualifying > cutoff;
  if (forfeited) {
    const days = daysBetween(delivered!, qualifying);
    await db.query(`insert into vendor_forfeitures (org_id, trip_id, vendor_id, delivery_date, cutoff_date, qualifying_date, days_after_delivery, reason, evidence_ref, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      on conflict do nothing`,
      [actor.orgId, t.id, t.billing_vendor_id ?? null, delivered, cutoff, qualifying, days, `Qualifying POD received ${days} days after actual delivery; the limit is ${FORFEIT_DAYS} days`, pod.reference ?? null, actor.employeeId]);
  }
  return { late, eligible, candidate, forfeited };
}

/** An accepted POD whose delivery date was corrected, or recorded only afterwards. */
async function redate(db: Db, actor: Actor, t: Row, pod: Row, delivered: string) {
  const q: string = pod.qualifying_received_date;
  if (q < delivered) throw invalid({ delivered_at: `The POD was received on ${q}, so the delivery cannot be later. Correct the POD first.` });
  const due = pod.tat_days === null ? pod.due_date : addDays(delivered, pod.tat_days);
  const { late, eligible, candidate } = await timing(db, actor, t, { ...pod, due_date: due }, q, delivered);
  await db.query(`update pod_records set base_date=$2, base_source='delivery', due_date=$3, cutoff_date=$4, late=$5, eligible_month=$6, rolled_from_month=$7, delivery_missing=false, updated_at=now() where id=$1`,
    [pod.id, delivered, due, addDays(delivered, FORFEIT_DAYS), late, eligible, eligible !== candidate ? candidate : null]);
}

/** Accept, reject or mark insufficient (P3-03: the Billing Executive records and accepts). Acceptance computes the settlement-eligibility month. */
export async function reviewPod(db: Db, actor: Actor, tripId: string, decision: 'accept' | 'reject' | 'insufficient', reason = '', opts: { acceptedDate?: string } = {}, now = new Date()): Promise<Row> {
  requireAbility(actor, 'pod.review');
  const t = await issuedTrip(db, actor, tripId, true);
  const pod = (await db.query('select * from pod_records where trip_id=$1 for update', [tripId])).rows[0];
  if (!pod) throw notFound('No POD has been recorded for this LR');
  if (pod.status === 'accepted') throw conflict('This POD is already accepted');
  if (!['submitted', 'insufficient'].includes(pod.status)) throw conflict(`A POD that is "${POD_LABEL[pod.status].toLowerCase()}" cannot be reviewed yet`);
  if (decision !== 'accept' && !reason.trim()) throw invalid({ reason: 'Give the reason' });
  if (decision === 'accept') {
    if (pod.status !== 'submitted') throw conflict('Only a submitted POD can be accepted');
    if (pod.due_date === null) throw conflict('POD policy is missing (no TAT at client, route or default level). Billing is held until it is set.');
    const qualifying: string = pod.mode === 'hard' ? pod.physical_received_date : pod.received_date;
    const today = istDate(now); const acc = opts.acceptedDate ?? today;
    if (!isValidDate(acc) || acc > today) throw invalid({ accepted_date: 'Acceptance date cannot be in the future' });
    if (acc < qualifying) throw invalid({ accepted_date: 'Acceptance cannot be before the qualifying receipt date' });
    const delivery = (await db.query('select delivery_date from deliveries where trip_id=$1', [tripId])).rows[0] ?? null;
    const { late, eligible, candidate, forfeited } = await timing(db, actor, t, pod, qualifying, delivery?.delivery_date ?? null);
    const r = (await db.query(`update pod_records set status='accepted', accepted_date=$2, reviewed_by=$3, review_reason=$4, qualifying_received_date=$5, late=$6, eligible_month=$7, rolled_from_month=$8, delivery_missing=$9, updated_at=now() where id=$1 returning *`,
      [pod.id, acc, actor.employeeId, reason.trim() || null, qualifying, late, eligible, eligible !== candidate ? candidate : null, !delivery])).rows[0];
    await ev(db, actor, 'trip', tripId, 'pod_accepted', { reason: reason.trim() || null, effectiveDate: acc, detail: { qualifying, due: pod.due_date, late, serviceMonth: pod.service_month, eligibleMonth: eligible, rolledFrom: eligible !== candidate ? candidate : null, deliveryMissing: !delivery, vendorForfeited: forfeited, dateDifference: monthOf(acc) !== monthOf(qualifying) } });
    return r;
  }
  const status = decision === 'reject' ? 'rejected' : 'insufficient';
  const r = (await db.query(`update pod_records set status=$2, reviewed_by=$3, review_reason=$4, updated_at=now() where id=$1 returning *`, [pod.id, status, actor.employeeId, reason.trim()])).rows[0];
  await ev(db, actor, 'trip', tripId, `pod_${status}`, { reason: reason.trim() });
  return r;
}

/** Restricted correction: someone proposes the change and a different person decides. History and original evidence are kept. */
export async function requestCorrection(db: Db, actor: Actor, tripId: string, target: 'delivery' | 'pod', proposed: Record<string, string>, reason: string, now = new Date()): Promise<Row> {
  requireAbility(actor, 'correction.request');
  const t = await issuedTrip(db, actor, tripId);
  if (target === 'delivery') { // refuse a time the approver could never approve
    const x = proposed.delivered_at ?? ''; const at = x ? istLocalToUtc(x) : null;
    if (!at || Number.isNaN(at.getTime()) || at.getTime() > now.getTime() || istDate(at) < t.trip_date) throw invalid({ delivered_at: 'Enter the corrected delivery time: not in the future and not before the trip date' });
    if (proposed.outcome !== undefined) { const bad = exceptionErrors(proposed.outcome, proposed.exception_kind || null, (proposed.exception_note ?? '').trim()); Object.assign(bad, partialTonnes(proposed.outcome, proposed.delivered_tonnes, t).error); if (Object.keys(bad).length) throw invalid(bad); }
  }
  if (!reason.trim()) throw invalid({ reason: 'Give the reason for the correction' });
  if (target === 'delivery' && !(await db.query('select 1 from deliveries where trip_id=$1', [tripId])).rowCount) throw conflict('No delivery is recorded yet; record it normally');
  if (target === 'pod' && (await db.query(`select status from pod_records where trip_id=$1`, [tripId])).rows[0]?.status !== 'accepted') throw conflict('Only an accepted POD needs a correction request');
  const c = (await db.query(`insert into corrections (org_id, trip_id, target, proposed, reason, requested_by) values ($1,$2,$3,$4,$5,$6) returning *`, [actor.orgId, tripId, target, JSON.stringify(proposed), reason.trim(), actor.employeeId])).rows[0];
  await ev(db, actor, 'trip', tripId, `${target}_correction_requested`, { reason: reason.trim(), detail: proposed });
  return c;
}
export async function decideCorrection(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject', reason = '', now = new Date()): Promise<Row> {
  requireAbility(actor, 'correction.decide');
  const c = (await db.query('select * from corrections where id=$1 for update', [id])).rows[0];
  if (!c) throw notFound('Correction not found');
  const t = await issuedTrip(db, actor, c.trip_id, true);
  if (c.status !== 'pending') throw conflict('This correction is already decided');
  if (isSelf(actor, c.requested_by)) throw forbidden('A different person must decide your correction request');
  if (decision === 'reject' && !reason.trim()) throw invalid({ reason: 'Give the reason' });
  if (decision === 'approve') {
    if ((await db.query('select 1 from settlement_lrs where trip_id=$1 and active', [c.trip_id])).rowCount) throw conflict('This LR is in a vendor settlement; cancel the prepared settlement first (an approved one is frozen)');
    if (c.target === 'delivery') {
      const at = istLocalToUtc(c.proposed.delivered_at);
      if (at.getTime() > now.getTime() || istDate(at) < t.trip_date) throw invalid({ delivered_at: 'Corrected delivery time is not valid' });
      const old = (await db.query('select * from deliveries where trip_id=$1 for update', [c.trip_id])).rows[0];
      await db.query(`update deliveries set delivered_at=$2, delivery_date=$3, revision=revision+1, updated_at=now() where id=$1`, [old.id, at, istDate(at)]);
      const x = c.proposed;
      const tonnes = x.outcome === undefined ? old.delivered_tonnes : x.outcome === 'partial' ? x.delivered_tonnes || null : null;
      if (x.outcome !== undefined && (Number(tonnes ?? 0) !== Number(old.delivered_tonnes ?? 0) || (x.outcome === 'partial') !== (old.outcome === 'partial'))) { // what is billed follows the quantity
        if ((await db.query(`select 1 from invoice_lrs where trip_id=$1 and active`, [c.trip_id])).rowCount) throw conflict('This LR is on an active client invoice, and the delivered quantity changes what it bills. Reject the invoice first, or correct an approved one with a note');
        await db.query(`update deliveries set delivered_tonnes=$2, partial_bill_paise=null, partial_bill_by=null, partial_bill_note=null, exception_cleared_by=null, exception_cleared_reason=null, exception_cleared_at=null where id=$1`, [old.id, tonnes]);
      }
      if (x.outcome !== undefined && (x.outcome !== old.outcome || (x.exception_kind || null) !== old.exception_kind || (x.exception_note ?? '').trim() !== (old.exception_note ?? '')))
        await db.query(`update deliveries set outcome=$2, exception_kind=$3, exception_note=$4, exception_cleared_by=null, exception_cleared_reason=null, exception_cleared_at=null where id=$1`, [old.id, x.outcome, x.exception_kind || null, (x.exception_note ?? '').trim() || null]);
      const delivery = (await db.query('select * from deliveries where id=$1', [old.id])).rows[0];
      const pod = (await db.query('select * from pod_records where trip_id=$1', [c.trip_id])).rows[0];
      if (delivery.outcome === 'failed' && pod?.status === 'accepted') throw conflict('The POD for this LR is accepted, so the delivery cannot be marked failed. Correct the POD first.');
      if (pod?.settlement_locked) await ev(db, actor, 'trip', c.trip_id, 'exception_locked_settlement', { detail: { target: 'delivery', month: pod.eligible_month } });
      if (pod && pod.status !== 'accepted') await ensurePod(db, actor, t, delivery, now);
      else if (pod) await redate(db, actor, t, pod, delivery.delivery_date);
    } else {
      const pod = (await db.query('select * from pod_records where trip_id=$1 for update', [c.trip_id])).rows[0];
      if (pod.settlement_locked) await ev(db, actor, 'trip', c.trip_id, 'exception_locked_settlement', { detail: { target: 'pod', month: pod.eligible_month } });
      if ((await db.query(`select 1 from invoice_lrs where trip_id=$1 and active`, [c.trip_id])).rowCount) throw conflict('This LR is on an active invoice; reject or release the invoice first');
      await db.query(`update pod_records set status='submitted', accepted_date=null, eligible_month=null, qualifying_received_date=null, late=null, reviewed_by=null, review_reason=$2, updated_at=now() where id=$1`, [pod.id, `Reopened by correction: ${c.reason}`]);
    }
  }
  const r = (await db.query(`update corrections set status=$2, decided_by=$3, decided_reason=$4, decided_at=now() where id=$1 returning *`, [id, decision === 'approve' ? 'approved' : 'rejected', actor.employeeId, reason.trim() || null])).rows[0];
  await ev(db, actor, 'trip', c.trip_id, `${c.target}_correction_${r.status}`, { reason: reason.trim() || null, detail: c.proposed });
  return r;
}

/** Settlement-eligibility handoff for Phase 4: service month, qualifying receipt, acceptance and eligible month per LR. Scoped; nothing is posted here. */
export async function eligibilityHandoff(db: Db, actor: Actor, month?: string) {
  requireAbility(actor, 'report.counts');
  const p: unknown[] = []; const w = tripScope(actor, p); w.push("p.status='accepted'");
  if (month) { p.push(month); w.push(`p.eligible_month = $${p.length}`); }
  return (await db.query(`select t.id trip_id, t.lr_no, t.hard_lr_ref, t.billing_vendor_id, p.service_month, p.qualifying_received_date, p.accepted_date, p.eligible_month, p.rolled_from_month, p.late, p.due_date, p.cutoff_date, p.delivery_missing, p.settlement_locked,
      (to_char(p.accepted_date,'YYYY-MM') <> to_char(p.qualifying_received_date,'YYYY-MM')) date_difference,
      f.id is not null vendor_fnf_forfeited, f.reason forfeiture_reason, f.days_after_delivery forfeiture_days, f.evidence_ref forfeiture_evidence
    from pod_records p join trips t on t.id = p.trip_id join routes r on r.id = t.route_id left join vendor_forfeitures f on f.trip_id = t.id and ${LIVE_FORFEITURE} where ${w.join(' and ')} order by t.lr_no`, p)).rows;
}
