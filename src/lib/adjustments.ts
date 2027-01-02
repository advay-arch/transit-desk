// Phase 3: post-delivery adjustments. Client and vendor treatment stay separate; the issued LR is never changed.
import type { Db } from './db';
import { type Actor, can, requireAbility, isSelf, notOwner } from './access';
import { conflict, forbidden, invalid, notFound } from './errors';
import { rupeesToPaise } from './money';
import { clearException, ev, events } from './delivery';
import { postLedger } from './ledger';
import { loadTrip, type Row } from './trips';

export const CATEGORIES: [string, string][] = [['loading', 'Loading'], ['unloading', 'Unloading'], ['fastag_toll', 'FASTag / toll'], ['detention', 'Detention'], ['bhatta', 'Driver bhatta'], ['diesel', 'Diesel'], ['damage', 'Damage'], ['shortage', 'Shortage'], ['other', 'Other']];
export const ADJ_LABEL: Record<string, string> = { proposed: 'Awaiting Finance review', approved: 'Approved', rejected: 'Rejected', returned: 'Returned to proposer' };

export interface AdjustmentInput {
  category?: string; client_effect?: string; client_amount?: string; vendor_effect?: string; vendor_amount?: string; payer?: string; liable?: string;
  actual?: string; reason?: string; evidence_ref?: string; is_additional?: boolean; advance_linked?: boolean; request_key?: string;
}

async function clean(db: Db, actor: Actor, t: Row, i: AdjustmentInput) {
  const e: Record<string, string> = {};
  const category = i.category ?? ''; if (!CATEGORIES.some(([k]) => k === category)) e.category = 'Choose a category';
  const ce = i.client_effect || 'none', ve = i.vendor_effect || 'none';
  if (!['none', 'charge', 'credit'].includes(ce)) e.client_effect = 'Choose none, charge or credit';
  if (!['none', 'charge', 'recovery'].includes(ve)) e.vendor_effect = 'Choose none, charge or recovery';
  if (ve === 'charge' && !can(actor, 'trip.cost.view')) e.vendor_effect = 'Invoicing does not enter vendor costs. The Operations Manager or Operations Head enters a charge by the vendor';
  if (ce === 'none' && ve === 'none') e.client_effect = 'Enter a client side, a vendor side, or both';
  const amt = (k: 'client_amount' | 'vendor_amount', effect: string) => {
    if (effect === 'none') return 0n;
    const p = rupeesToPaise(i[k] ?? ''); if (p === null || p <= 0n) { e[k] = 'Enter an amount above zero (max 2 decimals)'; return 0n; } return p;
  };
  const ca = amt('client_amount', ce), va = amt('vendor_amount', ve);
  const actual = (i.actual ?? '').trim() ? rupeesToPaise(i.actual!) : null; if ((i.actual ?? '').trim() && actual === null) e.actual = 'Enter the actual amount (max 2 decimals)';
  if (!(i.reason ?? '').trim()) e.reason = 'Give the reason';
  if (['damage', 'shortage'].includes(category) && !(i.evidence_ref ?? '').trim()) e.evidence_ref = 'Damage and shortage need a supporting reference';
  if (i.payer && !['company', 'vendor', 'client', 'driver'].includes(i.payer)) e.payer = 'Choose who pays upfront';
  if (i.liable && !['client', 'vendor', 'company'].includes(i.liable)) e.liable = 'Choose who owes it';
  // never count the unloading already priced into the LR twice
  const included = BigInt(t.quote?.components?.charges?.unloading ?? 0);
  if (category === 'unloading' && ce === 'charge' && included > 0n && !i.is_additional) e.category = `Unloading of ${Number(included) / 100} is already in this LR's revenue. Tick "separate extra amount" only for an additional approved charge.`;
  // F&F already held back a figure for this loss: a second recovery must be meant
  const held = ve === 'recovery' && ['shortage', 'damage'].includes(category) ? (await db.query(`select shortage_paise::text p from settlement_lrs where trip_id=$1 and active and shortage_paise > 0`, [t.id])).rows[0] : null;
  if (held && !i.is_additional) e.category = `The vendor F&F already held back ₹${Number(held.p) / 100} for this. Tick "separate extra amount" only to recover more.`;
  if (i.advance_linked && !(await db.query('select 1 from advances where trip_id=$1', [t.id])).rowCount) e.advance_linked = 'This LR has no advance to pay it with; leave it for final settlement';
  if (Object.keys(e).length) throw invalid(e);
  return { category, ce, ve, ca, va, actual, payer: i.payer || null, liable: i.liable || null, reason: i.reason!.trim(), evidence: (i.evidence_ref ?? '').trim() || null, additional: !!i.is_additional, advanceLinked: !!i.advance_linked };
}

export async function proposeAdjustment(db: Db, actor: Actor, tripId: string, input: AdjustmentInput): Promise<Row> {
  requireAbility(actor, 'adjustment.propose');
  const t = await loadTrip(db, actor, tripId, true);
  if (t.status !== 'issued') throw conflict('Adjustments are proposed on an issued LR');
  const key = `adj:${tripId}:${input.request_key ?? crypto.randomUUID()}`;
  const prior = (await db.query('select * from adjustments where org_id=$1 and event_key=$2', [actor.orgId, key])).rows[0];
  if (prior) return { ...prior, replayed: true };
  const c = await clean(db, actor, t, input);
  return insertProposal(db, actor, tripId, c, key);
}
async function insertProposal(db: Db, actor: Actor, tripId: string, c: Awaited<ReturnType<typeof clean>>, key: string): Promise<Row> {
  const quoted = c.ca > 0n ? c.ca : c.va;
  const r = (await db.query(`insert into adjustments (org_id, trip_id, category, client_effect, client_amount_paise, vendor_effect, vendor_amount_paise, payer, liable, quoted_paise, actual_paise, advance_linked, is_additional, reason, evidence_ref, event_key, proposed_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) returning *`,
    [actor.orgId, tripId, c.category, c.ce, c.ca, c.ve, c.va, c.payer, c.liable, quoted, c.actual, c.advanceLinked, c.additional, c.reason, c.evidence, key, actor.employeeId])).rows[0];
  await ev(db, actor, 'adjustment', r.id, 'proposed', { reason: c.reason, detail: { tripId, category: c.category, client: `${c.ce}:${c.ca}`, vendor: `${c.ve}:${c.va}` } });
  return r;
}

/** Clearing a shortage or damage asks whether the client is deducting for it. A yes proposes a client credit for Finance; what the vendor bears is decided apart, in the vendor F&F, so the two can differ. */
export async function clearDeliveryException(db: Db, actor: Actor, tripId: string, reason: string, client: { deducting?: string; amount?: string } = {}): Promise<Row | null> {
  const t = await loadTrip(db, actor, tripId, true);
  const d = (await db.query('select id, revision, exception_kind, exception_note from deliveries where trip_id=$1', [tripId])).rows[0];
  const asked = ['shortage', 'damage'].includes(d?.exception_kind) && !d.exception_cleared_at;
  if (asked && !['yes', 'no'].includes(client.deducting ?? '')) throw invalid({ client_deducting: 'Say whether the client is deducting for this' });
  const yes = asked && client.deducting === 'yes';
  const amount = yes ? rupeesToPaise(client.amount ?? '') : null;
  if (yes && (amount === null || amount <= 0n)) throw invalid({ client_amount: 'Enter what the client is deducting, in rupees' });
  await clearException(db, actor, tripId, reason);
  if (!yes) return null;
  const pod = (await db.query('select reference from pod_records where trip_id=$1', [tripId])).rows[0];
  const c = await clean(db, actor, t, { category: d.exception_kind, client_effect: 'credit', client_amount: client.amount, reason: `Client deducts for ${d.exception_kind}: ${d.exception_note ?? reason.trim()}`, evidence_ref: pod?.reference || d.exception_note || reason });
  return insertProposal(db, actor, tripId, c, `adj:${tripId}:clear:${d.id}:${d.revision}`);
}

export async function reviewAdjustment(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject' | 'return', reason = '', v: { basis?: string; ref?: string } = {}): Promise<Row> {
  requireAbility(actor, 'adjustment.review');
  const a = (await db.query('select * from adjustments where id=$1 for update', [id])).rows[0];
  if (!a) throw notFound('Adjustment not found');
  await loadTrip(db, actor, a.trip_id);
  if (a.status !== 'proposed') throw conflict(`This adjustment is already ${a.status}`);
  if (isSelf(actor, a.proposed_by)) throw forbidden('A different person must review an adjustment you proposed');
  if (decision !== 'approve' && !reason.trim()) throw invalid({ reason: 'Give the reason' });
  const charge = a.client_effect === 'charge' || a.vendor_effect === 'charge';
  if (decision === 'approve' && charge && (!['contract', 'client_approval'].includes(v.basis ?? '') || !(v.ref ?? '').trim())) throw invalid({ basis: 'Finance verifies a charge against the contract or the client approval: choose which, and give the reference' });
  const status = decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'returned';
  const approved = decision === 'approve' ? (a.actual_paise ?? a.quoted_paise) : null;
  const r = (await db.query(`update adjustments set status=$2, reviewed_by=$3, review_reason=$4, approved_paise=$5, decided_at=now(), verification_basis=$6, verification_ref=$7 where id=$1 returning *`, [id, status, actor.employeeId, reason.trim() || null, approved, decision === 'approve' && charge ? v.basis : null, decision === 'approve' && charge ? v.ref!.trim() : null])).rows[0];
  await ev(db, actor, 'adjustment', id, status, { reason: reason.trim() || null, detail: charge ? { basis: v.basis, ref: v.ref } : {} });
  if (decision === 'approve' && !needsAdmin(r)) await postVendorSide(db, actor, r);
  return r;
}

/** A vendor charge the client will not reimburse needs the Administrator before it can post or be paid (P3-05). */
export const needsAdmin = (a: Row) => a.vendor_effect === 'charge' && a.client_effect !== 'charge';
/** What the company owes the vendor for this extra: the actual when known, else the quoted vendor amount. */
export const payable = (a: Row): bigint => (a.vendor_effect === 'charge' ? BigInt(a.actual_paise ?? a.vendor_amount_paise) : 0n);

async function postVendorSide(db: Db, actor: Actor, a: Row) {
  if (a.vendor_effect === 'none') return;
  const trip = (await db.query('select billing_vendor_id from trips where id=$1', [a.trip_id])).rows[0];
  const amt = a.vendor_effect === 'charge' ? payable(a) : BigInt(a.vendor_amount_paise);
  await postLedger(db, actor, { party: 'vendor', partyId: trip.billing_vendor_id, type: a.vendor_effect === 'charge' ? 'vendor_charge' : 'vendor_recovery', amount: a.vendor_effect === 'charge' ? amt : -amt, key: `adj:${a.id}:vendor`, tripId: a.trip_id, adjustmentId: a.id });
}

/** Admin approves a vendor extra the client will not reimburse. Payment and the vendor ledger entry wait for this. */
export async function approveExtra(db: Db, actor: Actor, id: string, reason: string): Promise<Row> {
  requireAbility(actor, 'adjustment.admin');
  const a = (await db.query('select * from adjustments where id=$1 for update', [id])).rows[0];
  if (!a) throw notFound('Adjustment not found'); await loadTrip(db, actor, a.trip_id);
  if (a.status !== 'approved' || !needsAdmin(a)) throw conflict('Only a Finance-verified vendor extra that the client will not reimburse needs Admin approval');
  if (a.admin_approved_by) throw conflict('Already approved by an Administrator');
  if (isSelf(actor, a.proposed_by)) throw forbidden('A different person must approve an extra you proposed');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason the company will bear this cost' });
  const r = (await db.query(`update adjustments set admin_approved_by=$2, admin_approved_at=now(), admin_reason=$3 where id=$1 returning *`, [id, actor.employeeId, reason.trim()])).rows[0];
  await ev(db, actor, 'adjustment', id, 'admin_approved', { reason: reason.trim() });
  await postVendorSide(db, actor, r);
  return r;
}

/** Records a payment of an approved extra, at advance time or at final settlement. No bank call is made. The sum of payments never exceeds the payable amount, and a retry with the same key changes nothing. */
export async function payExtra(db: Db, actor: Actor, id: string, i: { amount?: string; channel?: string; reference?: string; request_key?: string }): Promise<Row> {
  requireAbility(actor, 'adjustment.pay');
  const e: Record<string, string> = {};
  const key = (i.request_key ?? '').trim(); if (!key) e.request_key = 'A request key is required so a retry cannot pay twice';
  const amt = rupeesToPaise(i.amount ?? ''); if (amt === null || amt <= 0n) e.amount = 'Enter an amount above zero (max 2 decimals)';
  if (!['advance', 'final_settlement'].includes(i.channel ?? '')) e.channel = 'Choose advance or final settlement';
  if (Object.keys(e).length) throw invalid(e);
  const a = (await db.query('select * from adjustments where id=$1 for update', [id])).rows[0];
  if (!a) throw notFound('Adjustment not found'); await loadTrip(db, actor, a.trip_id);
  const prior = (await db.query('select * from adjustment_payments where org_id=$1 and request_key=$2', [actor.orgId, key])).rows[0];
  if (prior) { if (prior.adjustment_id !== id || BigInt(prior.amount_paise) !== amt) throw conflict('This request key was already used for a different payment'); return { ...prior, replayed: true }; }
  if (a.status !== 'approved' || a.vendor_effect !== 'charge') throw conflict('Only an approved vendor charge can be paid');
  if (needsAdmin(a) && !a.admin_approved_by) throw conflict('An Administrator must approve this extra before it is paid: the client will not reimburse it');
  const inFnf = (await db.query(`select s.settlement_no from settlement_lrs sl join vendor_settlements s on s.id=sl.settlement_id where sl.trip_id=$1 and sl.active and s.prepared_at > $2`, [a.trip_id, a.admin_approved_at ?? a.decided_at])).rows[0];
  if (inFnf) throw conflict(`This extra is already part of vendor F&F ${inFnf.settlement_no}, so paying it here would pay it twice`);
  if (i.channel === 'advance' && !a.advance_linked) throw invalid({ channel: 'This extra was not marked to be paid with the advance' });
  const paid = BigInt((await db.query('select coalesce(sum(amount_paise),0)::text s from adjustment_payments where adjustment_id=$1', [id])).rows[0].s);
  if (paid + amt! > payable(a)) throw invalid({ amount: `Payments would exceed the approved amount (already paid ${Number(paid) / 100}, payable ${Number(payable(a)) / 100})` });
  const r = (await db.query(`insert into adjustment_payments (org_id, adjustment_id, amount_paise, channel, reference, request_key, paid_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`, [actor.orgId, id, amt, i.channel, (i.reference ?? '').trim() || null, key, actor.employeeId])).rows[0];
  const trip = (await db.query('select billing_vendor_id from trips where id=$1', [a.trip_id])).rows[0];
  await postLedger(db, actor, { party: 'vendor', partyId: trip.billing_vendor_id, type: 'extra_payment', amount: -amt!, key: `pay:${r.id}`, tripId: a.trip_id, adjustmentId: id });
  await ev(db, actor, 'adjustment', id, 'paid', { detail: { amount: amt!.toString(), channel: i.channel, reference: i.reference ?? null } });
  return r;
}

/** The proposer revises a returned adjustment; it goes back to Finance with its history. */
export async function resubmitAdjustment(db: Db, actor: Actor, id: string, input: AdjustmentInput): Promise<Row> {
  requireAbility(actor, 'adjustment.propose');
  const a = (await db.query('select * from adjustments where id=$1 for update', [id])).rows[0];
  if (!a) throw notFound('Adjustment not found');
  const t = await loadTrip(db, actor, a.trip_id);
  if (!['returned', 'rejected'].includes(a.status)) throw conflict('Only a returned or rejected adjustment can be revised');
  if (t.status === 'cancelled') throw conflict('This LR is cancelled, so its charges are closed');
  if (notOwner(actor, a.proposed_by)) throw forbidden('Only the person who proposed it can revise it');
  const c = await clean(db, actor, t, input);
  const r = (await db.query(`update adjustments set category=$2, client_effect=$3, client_amount_paise=$4, vendor_effect=$5, vendor_amount_paise=$6, payer=$7, liable=$8, quoted_paise=$9, actual_paise=$10, advance_linked=$11, is_additional=$12, reason=$13, evidence_ref=$14, status='proposed', review_reason=null, reviewed_by=null where id=$1 returning *`,
    [id, c.category, c.ce, c.ca, c.ve, c.va, c.payer, c.liable, c.ca > 0n ? c.ca : c.va, c.actual, c.advanceLinked, c.additional, c.reason, c.evidence])).rows[0];
  await ev(db, actor, 'adjustment', id, 'resubmitted', { reason: c.reason });
  return r;
}

/** Records what was actually recovered/received against an approved adjustment. A shortfall stays visible as a mismatch until resolved; nothing is waived automatically. */
export async function reconcileAdjustment(db: Db, actor: Actor, id: string, recovered: string): Promise<Row> {
  requireAbility(actor, 'adjustment.review');
  const a = (await db.query('select * from adjustments where id=$1 for update', [id])).rows[0];
  if (!a) throw notFound('Adjustment not found'); await loadTrip(db, actor, a.trip_id);
  if (a.status !== 'approved') throw conflict('Only an approved adjustment can be reconciled');
  const p = rupeesToPaise(recovered); if (p === null) throw invalid({ recovered: 'Enter the amount recovered (max 2 decimals)' });
  if (p > BigInt(a.approved_paise)) throw invalid({ recovered: 'Recovered cannot exceed the approved amount' });
  const r = (await db.query(`update adjustments set recovered_paise=$2, reconciled_paise=$2 where id=$1 returning *`, [id, p])).rows[0];
  await ev(db, actor, 'adjustment', id, 'reconciled', { detail: { approved: a.approved_paise, recovered: p.toString(), mismatch: (BigInt(a.approved_paise) - p).toString() } });
  return r;
}

export const mismatch = (a: Row): bigint | null => (a.status === 'approved' && a.reconciled_paise !== null ? BigInt(a.approved_paise) - BigInt(a.reconciled_paise) : null);

export async function listAdjustments(db: Db, actor: Actor, tripId: string) {
  await loadTrip(db, actor, tripId);
  const rows = (await db.query(`select a.*, p.full_name proposer, r.full_name reviewer, coalesce((select sum(amount_paise) from adjustment_payments x where x.adjustment_id=a.id),0)::text paid_paise,
      exists(select 1 from settlement_lrs sl join vendor_settlements s on s.id=sl.settlement_id where sl.trip_id=a.trip_id and sl.active and s.prepared_at > coalesce(a.admin_approved_at, a.decided_at)) in_fnf,
      (select e.reason from p3_events e where e.entity_type='adjustment' and e.entity_id=a.id and e.kind='left_unbilled' order by e.id desc limit 1) unbilled_reason,
      (select n.note_no from notes n where n.adjustment_id=a.id and n.status<>'rejected' limit 1) note_no,
      (select i.id from invoice_lrs l join invoices i on i.id=l.invoice_id where l.trip_id=a.trip_id and l.active and i.status='approved' limit 1) billed_invoice from adjustments a left join employees p on p.id=a.proposed_by left join employees r on r.id=a.reviewed_by where a.trip_id=$1 order by a.created_at`, [tripId])).rows;
  // cost, expected recovery and margin impact are shown together so Finance and Admin see what the extra does to the trip
  return rows.map((a) => ({ ...a, mismatch_paise: mismatch(a)?.toString() ?? null, vendor_cost_paise: payable(a).toString(), expected_recovery_paise: a.client_effect === 'charge' ? String(a.client_amount_paise) : '0',
    margin_impact_paise: ((a.client_effect === 'charge' ? BigInt(a.client_amount_paise) : a.client_effect === 'credit' ? -BigInt(a.client_amount_paise) : 0n) - (a.vendor_effect === 'charge' ? payable(a) : a.vendor_effect === 'recovery' ? -BigInt(a.vendor_amount_paise) : 0n)).toString(),
    needs_admin: needsAdmin(a), awaiting_admin: needsAdmin(a) && a.status === 'approved' && !a.admin_approved_by }));
}
export async function adjustmentEvents(db: Db, id: string) { return events(db, 'adjustment', id); }
