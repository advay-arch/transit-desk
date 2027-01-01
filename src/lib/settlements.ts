// Phase 4A: monthly vendor settlement. Billing prepares, Finance approves and pays. No bank call is made; UTRs are typed in.
// The vendor is the GST-billing vendor; the beneficiary (Finance-selected payee) is a separate field. Maintenance and performance bonuses are deferred.
import { notify, RECIPIENT_ROLES } from './notify';
import { createHash } from 'node:crypto';
import type { Db } from './db';
import { type Actor, requireAbility, can, isSelf, isLimited } from './access';
import { audit } from './audit';
import { conflict, forbidden, invalid, notFound } from './errors';
import { effectiveSettings } from './workflow';
import { nextSeq } from './trips';
import { postLedger } from './ledger';
import { invoiceBlocker } from './clearance';
import { payable, needsAdmin } from './adjustments';
import { addDays, nextOpenMonth, LIVE_FORFEITURE } from './delivery';
import { istDate, isValidDate, fyOf } from './time';
import { formatInr, paiseToRupees, rupeesToPaise } from './money';
import { taxOn } from './tax';
import { inWindow } from './retention';

type Row = Record<string, any>;
const big = (v: unknown) => BigInt((v as string | number | bigint | null) ?? 0);
const s = (v: bigint) => v.toString();
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A settlement covers every LR of a vendor, so a role limited to some clients or a region cannot see or build a partial one. */
function wholeOrg(actor: Actor) {
  if (isLimited(actor)) throw forbidden('Vendor settlement covers all of a vendor\'s LRs; it is not available to a client- or region-scoped role');
}

export interface Line {
  trip_id: string; lr_no: string; trip_date: string; billing_vendor_id: string; beneficiary_id: string | null; beneficiary_name: string | null;
  vendor_cost_paise: bigint; extras_paise: bigint; recoveries_paise: bigint; advance_bank_paise: bigint; advance_diesel_paise: bigint; extras_paid_paise: bigint;
  balance_paise: bigint; eligible_month: string; rolled_from_month: string | null; utrs: string[];
  /** Set when goods were short at delivery: what is held back (null until typed). */
  shortage: { kind: string; note: string; paise: bigint | null } | null;
  /** Advance the vendor gave up: part of the recoveries. */
  advance_discount_paise: bigint;
}
export interface Exclusion { trip_id: string; lr_no: string; code: string; reason: string; settlement_id?: string | null }

/** One LR's vendor-side money, from the same facts the trip settlement inputs show. */
async function lrMoney(db: Db, t: Row) {
  const adv = (await db.query('select * from advances where trip_id=$1', [t.id])).rows[0] ?? null;
  const cost = t.fixed_vendor_amount_paise != null ? big(t.fixed_vendor_amount_paise) : t.quote?.components?.vendorCost != null ? big(t.quote.components.vendorCost) + Object.values(t.quote.components.extraCost ?? {}).reduce((x: bigint, v) => x + big(v), 0n) : null; // total freight paid
  const adj = (await db.query(`select a.*, coalesce((select sum(amount_paise) from adjustment_payments x where x.adjustment_id=a.id),0)::text paid from adjustments a where a.trip_id=$1 and a.status='approved'`, [t.id])).rows;
  const ok = adj.filter((a) => !(needsAdmin(a) && !a.admin_approved_by));
  const pays = adv ? (await db.query(`select p.utr, pa.amount_paise::text amt, pa.discount_paise::text disc from payment_allocations pa join advance_payments p on p.id=pa.payment_id where pa.advance_id=$1 and p.status='recorded' order by p.recorded_at`, [adv.id])).rows : [];
  return {
    cost, beneficiary: adv?.vendor_id ?? null,
    extras: ok.filter((a) => a.vendor_effect === 'charge').reduce((x, a) => x + payable(a), 0n),
    recoveries: ok.filter((a) => a.vendor_effect === 'recovery').reduce((x, a) => x + big(a.vendor_amount_paise), 0n),
    discount: pays.reduce((x, p) => x + big(p.disc), 0n),
    bank: pays.reduce((x, p) => x + big(p.amt), 0n), diesel: adv && adv.status === 'paid' ? big(adv.diesel_paise) : 0n,
    extrasPaid: adj.reduce((x, a) => x + big(a.paid), 0n), utrs: pays.map((p) => p.utr as string),
  };
}

/** Sorts a vendor's LRs for the month into included lines and explained exclusions. `selfId` lets an approval re-run ignore its own lines. */
async function collect(db: Db, vendorId: string, month: string, selfId: string | null, typed: Record<string, string> = {}) {
  const rows = (await db.query(`select t.id, t.lr_no, t.trip_date::text trip_date, t.billing_vendor_id, t.quote, t.fixed_vendor_amount_paise, p.status pod_status, p.service_month, p.eligible_month, p.rolled_from_month, p.late,
      p.qualifying_received_date::text qdate, p.due_date::text due, f.id forfeited, f.days_after_delivery fdays, f.cutoff_date::text fcutoff,
      sl.settlement_id, sl.shortage_paise::text short_held, st.settlement_no, st.status sstatus, st.month smonth, dl.exception_kind dkind, dl.exception_note dnote, dl.outcome, dl.delivered_tonnes::text dtonnes, t.tonnes::text tonnes,
      exists(select 1 from adjustments a where a.trip_id=t.id and (a.category=dl.exception_kind or (dl.outcome='partial' and a.category in ('shortage','damage'))) and a.vendor_effect='recovery' and a.status='approved') short_adjusted
    from trips t left join deliveries dl on dl.trip_id=t.id left join pod_records p on p.trip_id=t.id left join vendor_forfeitures f on f.trip_id=t.id and ${LIVE_FORFEITURE}
      left join settlement_lrs sl on sl.trip_id=t.id and sl.active left join vendor_settlements st on st.id=sl.settlement_id
    where t.billing_vendor_id=$1 and t.status='issued' and t.lr_no is not null
      and (coalesce(p.service_month, to_char(t.trip_date,'YYYY-MM'))=$2 or p.eligible_month=$2 or p.rolled_from_month=$2) order by t.lr_no`, [vendorId, month])).rows;
  const lines: Line[] = []; const excluded: Exclusion[] = [];
  const ex = (r: Row, code: string, reason: string) => excluded.push({ trip_id: r.id, lr_no: r.lr_no, code, reason, ...(code === 'already_settled' ? { settlement_id: r.settlement_id } : {}) });
  for (const r of rows) {
    if (r.settlement_id && r.settlement_id !== selfId) { ex(r, 'already_settled', r.sstatus === 'approved' ? `Already settled in ${r.settlement_no} (${r.smonth})` : `Already in prepared settlement ${r.settlement_no}`); continue; }
    if (r.pod_status !== 'accepted') { ex(r, 'pod_pending', `POD ${r.pod_status ? `is "${r.pod_status}"` : 'has not been recorded'}: a vendor LR is settled only after the POD is accepted`); continue; }
    if (r.forfeited) { ex(r, 'forfeited', `Day-46 forfeiture: qualifying POD came ${r.fdays} days after delivery (limit 45, cut-off ${r.fcutoff}). Excluded; any advance already paid is brought forward and deducted from the vendor's F&F`); continue; }
    if (r.eligible_month > month) {
      ex(r, 'moved_later', r.late ? `Late POD (received ${r.qdate}, due ${r.due}): eligible in ${r.eligible_month}` : `Month ${r.rolled_from_month ?? month} is closed: moved to the next open month ${r.eligible_month}`); continue;
    }
    if (r.eligible_month < month) { ex(r, 'earlier_month', `Eligible since ${r.eligible_month} and not yet settled: settle that month`); continue; }
    const inv = await invoiceBlocker(db, r.id); // client side first: an issued invoice that has posted to the client ledger. Collections stay separate.
    if (inv) { ex(r, 'invoice_pending', inv); continue; }
    const m = await lrMoney(db, r);
    if (m.cost === null) { ex(r, 'no_cost', 'No approved vendor cost on this LR'); continue; }
    const ben = m.beneficiary ? (await db.query('select name from vendors where id=$1', [m.beneficiary])).rows[0]?.name ?? null : null;
    // a shortage already recovered through an approved adjustment is not asked for twice
    let shortage: Line['shortage'] = null;
    if ((['shortage', 'damage'].includes(r.dkind) || r.outcome === 'partial') && !r.short_adjusted) {
      const raw = (typed[r.id] ?? '').trim(); const paise = r.settlement_id ? big(r.short_held) : raw ? rupeesToPaise(raw) : null;
      const part = r.outcome === 'partial' && r.dtonnes ? `${Number(r.dtonnes)} of ${Number(r.tonnes)} tonnes delivered` : '';
      shortage = { kind: ['shortage', 'damage'].includes(r.dkind) ? r.dkind : 'part delivery', note: [part, r.dnote].filter(Boolean).join(': '), paise };
    }
    const held = shortage?.paise ?? 0n;
    lines.push({ shortage, trip_id: r.id, lr_no: r.lr_no, trip_date: r.trip_date, billing_vendor_id: r.billing_vendor_id, beneficiary_id: m.beneficiary, beneficiary_name: ben,
      vendor_cost_paise: m.cost, extras_paise: m.extras, recoveries_paise: m.recoveries + held + m.discount, advance_discount_paise: m.discount, advance_bank_paise: m.bank, advance_diesel_paise: m.diesel, extras_paid_paise: m.extrasPaid,
      balance_paise: BigInt(m.cost) + BigInt(m.extras) - BigInt(m.recoveries) - held - BigInt(m.discount) - BigInt(m.bank) - BigInt(m.diesel) - BigInt(m.extrasPaid), eligible_month: r.eligible_month, rolled_from_month: r.rolled_from_month, utrs: m.utrs });
  }
  return { lines, excluded };
}

async function onboardingOutstanding(db: Db, vendorId: string, exceptSettlement: string | null) {
  const a = big((await db.query('select coalesce(sum(amount_paise),0)::text v from vendor_onboarding_advances where vendor_id=$1 and status=\'approved\'', [vendorId])).rows[0].v);
  const r = big((await db.query(`select coalesce(sum(onboarding_recovery_paise),0)::text v from vendor_settlements where vendor_id=$1 and status in ('prepared','approved') and id is distinct from $2`, [vendorId, exceptSettlement])).rows[0].v);
  return { advanced: a, recovered: r, outstanding: a - r };
}

export type CarryKind = 'recovery' | 'forfeited_advance';
export const CARRY_LABEL: Record<CarryKind, string> = { recovery: 'Recovery approved after its F&F', forfeited_advance: 'Advance paid, F&F forfeited (45-day rule)' };
export interface Carry { trip_id: string; lr_no: string; kind: CarryKind; vendor_id: string; vendor_name: string; outstanding: bigint; postponed_until: string | null; postpone_reason: string | null; in_settlement: string | null;
  /** Paid back directly and waiting for a second person: already left out of `outstanding`. */ collecting: { id: string; amount: bigint; received_on: string; reference: string; recorded_by: string; recorder: string } | null }
/**
 * What a vendor still owes from earlier LRs, oldest first. Two things never reach their own LR's F&F: a recovery approved after that F&F was approved, and an advance
 * (or recovery) on an LR that has no F&F because it was forfeited or cancelled. Less whatever a prepared or approved settlement already took. Negative = taken, but no longer owed.
 */
export async function vendorCarries(db: Db, vendorId: string | null, exceptSettlement: string | null = null, today = istDate(new Date())): Promise<Carry[]> {
  const rows = (await db.query(`select t.id, t.lr_no, t.status, t.billing_vendor_id vendor_id, v.name vendor_name, sl.id sl_id, st.status sstatus,
      coalesce((select sum(a.vendor_amount_paise) from adjustments a where a.trip_id=t.id and a.status='approved' and a.vendor_effect='recovery'),0)::text recov,
      coalesce(sl.recoveries_paise - sl.shortage_paise - sl.advance_discount_paise, 0)::text frozen,
      exists (select 1 from vendor_forfeitures f where f.trip_id=t.id and ${LIVE_FORFEITURE}) forfeited,
      (coalesce((select sum(pa.amount_paise) from advances x join payment_allocations pa on pa.advance_id=x.id join advance_payments p on p.id=pa.payment_id where x.trip_id=t.id and p.status='recorded'),0)
        + coalesce((select x.diesel_paise from advances x where x.trip_id=t.id and x.status='paid'),0))::text advanced,
      coalesce((select sum(c.amount_paise) from settlement_carries c join vendor_settlements s on s.id=c.settlement_id where c.trip_id=t.id and c.kind='recovery' and s.status in ('prepared','approved') and s.id is distinct from $2),0)::text took_r,
      coalesce((select sum(c.amount_paise) from settlement_carries c join vendor_settlements s on s.id=c.settlement_id where c.trip_id=t.id and c.kind='forfeited_advance' and s.status in ('prepared','approved') and s.id is distinct from $2),0)::text took_f
    from trips t join vendors v on v.id=t.billing_vendor_id left join settlement_lrs sl on sl.trip_id=t.id and sl.active left join vendor_settlements st on st.id=sl.settlement_id
    where ($1::uuid is null or t.billing_vendor_id=$1) and t.lr_no is not null and (exists (select 1 from adjustments a where a.trip_id=t.id and a.status='approved' and a.vendor_effect='recovery')
      or exists (select 1 from vendor_forfeitures f where f.trip_id=t.id) or exists (select 1 from settlement_carries c where c.trip_id=t.id) or exists (select 1 from carry_collections k where k.trip_id=t.id))
    order by t.trip_date, t.lr_no`, [vendorId, exceptSettlement])).rows;
  const out: Carry[] = [];
  const held = (await db.query(`select distinct on (trip_id, kind) trip_id, kind, until_date::text until, reason from carry_postponements where trip_id = any($1) order by trip_id, kind, id desc`, [rows.map((r) => r.id)])).rows;
  const taking = (await db.query(`select c.trip_id, c.kind, s.settlement_no from settlement_carries c join vendor_settlements s on s.id=c.settlement_id where s.status='prepared' and c.trip_id = any($1)`, [rows.map((r) => r.id)])).rows;
  const got = (await db.query(`select k.*, k.received_on::text received_on, e.full_name recorder from carry_collections k join employees e on e.id=k.recorded_by where k.status in ('pending','approved') and k.trip_id = any($1)`, [rows.map((r) => r.id)])).rows;
  for (const r of rows) {
    const noFnf = !r.sl_id && (r.forfeited || r.status === 'cancelled'); // this LR will never have an F&F of its own
    const due: Record<CarryKind, bigint> = { recovery: r.sstatus === 'approved' ? big(r.recov) - big(r.frozen) : noFnf ? big(r.recov) : 0n, forfeited_advance: noFnf ? big(r.advanced) : 0n };
    for (const kind of ['forfeited_advance', 'recovery'] as const) {
      const mine = got.filter((x) => x.trip_id === r.id && x.kind === kind); const wait = mine.find((x) => x.status === 'pending');
      const outstanding = due[kind] - big(kind === 'recovery' ? r.took_r : r.took_f) - mine.reduce((x, y) => x + big(y.amount_paise), 0n); if (outstanding === 0n && !wait) continue;
      const p = held.find((x) => x.trip_id === r.id && x.kind === kind); const on = !!p?.until && p.until > today;
      out.push({ trip_id: r.id, lr_no: r.lr_no, kind, vendor_id: r.vendor_id, vendor_name: r.vendor_name, outstanding, postponed_until: on ? p.until : null, postpone_reason: on ? p.reason : null,
        in_settlement: taking.find((x) => x.trip_id === r.id && x.kind === kind)?.settlement_no ?? null,
        collecting: wait ? { id: wait.id, amount: big(wait.amount_paise), received_on: wait.received_on, reference: wait.reference, recorded_by: wait.recorded_by, recorder: wait.recorder } : null });
    }
  }
  return out;
}
/** Everything brought forward that no settlement has taken yet, for Finance's list. */
export async function listCarries(db: Db, actor: Actor) { requireAbility(actor, 'settlement.view'); wholeOrg(actor); return vendorCarries(db, null); }
/** Finance or the Administrator puts a deduction off until a date, or (no date) brings it back. */
export async function postponeCarry(db: Db, actor: Actor, tripId: string, kind: string, until: string | null, reason: string, now = new Date()): Promise<void> {
  requireAbility(actor, 'settlement.approve'); wholeOrg(actor);
  const t = (await db.query('select billing_vendor_id from trips where id=$1', [tripId])).rows[0]; if (!t) throw notFound('LR not found');
  await vendorLock(db, actor, t.billing_vendor_id);
  const c = (await vendorCarries(db, t.billing_vendor_id)).find((x) => x.trip_id === tripId && x.kind === kind);
  const taking = (await db.query(`select s.settlement_no from settlement_carries c join vendor_settlements s on s.id=c.settlement_id where s.status='prepared' and c.trip_id=$1 and c.kind=$2`, [tripId, kind])).rows[0];
  if (taking) throw conflict(`This deduction is already in prepared settlement ${taking.settlement_no}. Cancel that first`);
  if (!c || c.outstanding <= 0n) throw conflict('Nothing is waiting to be deducted for this LR');
  if (until !== null && (!isValidDate(until) || until <= istDate(now))) throw invalid({ until: 'Enter a date after today' });
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  await db.query('insert into carry_postponements (org_id, trip_id, kind, until_date, reason, created_by) values ($1,$2,$3,$4,$5,$6)', [actor.orgId, tripId, kind, until, reason.trim(), actor.employeeId]);
  await audit(db, actor, { entityType: 'trip', entityId: tripId, action: until ? 'deduction_postponed' : 'deduction_resumed', reason, detail: { kind, until, amount: s(c.outstanding) } });
}
/** The vendor paid some or all of it back directly. It stops being deducted at once; a different person then confirms the money arrived. */
export async function recordCarryCollected(db: Db, actor: Actor, tripId: string, kind: string, i: { amount?: string; received_on?: string; reference?: string }, now = new Date()): Promise<void> {
  requireAbility(actor, 'settlement.pay'); wholeOrg(actor);
  const t = (await db.query('select billing_vendor_id from trips where id=$1', [tripId])).rows[0]; if (!t) throw notFound('LR not found');
  await vendorLock(db, actor, t.billing_vendor_id);
  const c = (await vendorCarries(db, t.billing_vendor_id)).find((x) => x.trip_id === tripId && x.kind === kind);
  if (c?.in_settlement) throw conflict(`This deduction is already in prepared settlement ${c.in_settlement}. Cancel that first`);
  if (c?.collecting) throw conflict('An amount paid back for this LR is already waiting to be confirmed');
  if (!c || c.outstanding <= 0n) throw conflict('Nothing is waiting to be deducted for this LR');
  const e: Record<string, string> = {}; const p = rupeesToPaise(i.amount ?? '');
  if (p === null || p <= 0n) e.amount = 'Enter rupees above zero (max 2 decimals)'; else if (p > c.outstanding) e.amount = `More than is owed (${rupeeText(c.outstanding)})`;
  if (!isValidDate(i.received_on ?? '') || i.received_on! > istDate(now)) e.received_on = 'Enter a valid date that is not in the future';
  if (!(i.reference ?? '').trim()) e.reference = 'Enter the UTR or cash voucher number';
  if (Object.keys(e).length) throw invalid(e);
  await db.query('insert into carry_collections (org_id, trip_id, kind, amount_paise, received_on, reference, recorded_by) values ($1,$2,$3,$4,$5,$6,$7)', [actor.orgId, tripId, kind, p, i.received_on, i.reference!.trim(), actor.employeeId]);
  await audit(db, actor, { entityType: 'trip', entityId: tripId, action: 'deduction_paid_back', detail: { kind, amount: s(p!), reference: i.reference!.trim() } });
}
export async function decideCarryCollected(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject'): Promise<void> {
  requireAbility(actor, 'settlement.approve'); wholeOrg(actor);
  const k = (await db.query('select k.*, t.billing_vendor_id from carry_collections k join trips t on t.id=k.trip_id where k.id=$1 for update of k', [id])).rows[0];
  if (!k || k.status !== 'pending') throw conflict('This is not waiting to be confirmed');
  if (isSelf(actor, k.recorded_by)) throw forbidden('A different person must confirm money you recorded');
  await db.query('update carry_collections set status=$2, decided_by=$3, decided_at=now() where id=$1', [id, decision === 'approve' ? 'approved' : 'rejected', actor.employeeId]);
  if (decision === 'approve') {
    const post = (type: 'vendor_recovery' | 'vendor_refund', amount: bigint) => postLedger(db, actor, { party: 'vendor', partyId: k.billing_vendor_id, type, amount, key: `carrycol:${id}:${type}`, tripId: k.trip_id });
    if (k.kind === 'forfeited_advance') await post('vendor_recovery', -big(k.amount_paise)); // a late recovery posted when it was approved; this one reaches the vendor's account here
    await post('vendor_refund', big(k.amount_paise));
  }
  await audit(db, actor, { entityType: 'trip', entityId: k.trip_id, action: `deduction_paid_back_${decision === 'approve' ? 'confirmed' : 'turned_down'}`, detail: { kind: k.kind, amount: String(k.amount_paise) } });
}
/** One vendor's settlements are worked out one at a time: they share the onboarding advance and what is brought forward. */
const vendorLock = (db: Db, actor: Actor, vendorId: string) => db.query('select pg_advisory_xact_lock(hashtextextended($1,2))', [`${actor.orgId}:${vendorId}`]);

async function compute(db: Db, vendorId: string, month: string, onboardingRaw: string | undefined, selfId: string | null, shortages?: Record<string, string>) {
  const v = (await db.query('select * from vendors where id=$1', [vendorId])).rows[0];
  if (!v) throw notFound('Vendor not found');
  const set = (await effectiveSettings(db)).advance_policy as Row;
  const { lines, excluded } = await collect(db, vendorId, month, selfId, shortages);
  const sum = (k: keyof Line) => lines.reduce((x, l) => x + (l[k] as bigint), 0n);
  const cost = sum('vendor_cost_paise'), extras = sum('extras_paise'), recoveries = sum('recoveries_paise'), bank = sum('advance_bank_paise'), diesel = sum('advance_diesel_paise'), extrasPaid = sum('extras_paid_paise');
  const gross = cost + extras - recoveries; const before = gross - bank - diesel - extrasPaid;
  const warnings: string[] = []; const errors: string[] = [];
  if (v.placement_status !== 'approved') errors.push('This vendor is not approved. An Operations Head, Finance Head or the Administrator approves them on the vendor\u2019s page; then try again');
  let tdsPaise = 0n; const tdsPct: string | null = v.tds_pct === null ? null : String(v.tds_pct);
  if (lines.length) {
    if (tdsPct === null) errors.push('The Vendor Master has no TDS rate. Set it (0 if none applies) before preparing');
    else tdsPaise = taxOn(gross > 0n ? gross : 0n, tdsPct);
  }
  let onb = 0n;
  const ob = await onboardingOutstanding(db, vendorId, selfId);
  if (onboardingRaw !== undefined && onboardingRaw.trim() !== '') {
    const p = rupeesToPaise(onboardingRaw); if (p === null || p < 0n) errors.push('Onboarding recovery must be rupees, max 2 decimals'); else if (p > ob.outstanding) errors.push(`Onboarding recovery exceeds the outstanding onboarding advance of ${rupeeText(ob.outstanding)}`); else onb = p;
  }
  const available = before - tdsPaise - onb;
  const carries: { trip_id: string; lr_no: string; kind: CarryKind; amount: bigint }[] = [];
  const waiting = lines.length ? await vendorCarries(db, vendorId, selfId) : [];
  if (selfId) { // an approval re-run keeps what was prepared, as long as it is still owed
    for (const c of (await db.query('select c.trip_id, t.lr_no, c.kind, c.amount_paise::text amt from settlement_carries c join trips t on t.id=c.trip_id where c.settlement_id=$1 order by c.created_at, t.lr_no', [selfId])).rows) {
      const owed = waiting.find((w) => w.trip_id === c.trip_id && w.kind === c.kind)?.outstanding ?? 0n; const amount = big(c.amt);
      if (amount > 0n ? owed < amount : owed > amount) errors.push(`The amount brought forward from ${c.lr_no} has changed. Cancel this settlement and prepare it again`);
      carries.push({ trip_id: c.trip_id, lr_no: c.lr_no, kind: c.kind, amount });
    }
  } else {
    let room = available;
    for (const w of waiting.filter((x) => x.outstanding < 0n)) { carries.push({ trip_id: w.trip_id, lr_no: w.lr_no, kind: w.kind, amount: w.outstanding }); room -= w.outstanding; }
    for (const w of waiting) { // oldest first, never below zero: the rest waits for the next F&F
      if (w.outstanding <= 0n || w.postponed_until || room <= 0n) continue;
      const amount = w.outstanding < room ? w.outstanding : room; room -= amount;
      carries.push({ trip_id: w.trip_id, lr_no: w.lr_no, kind: w.kind, amount });
    }
  }
  const forward = carries.reduce((x, c) => x + c.amount, 0n);
  const basePayable = available - forward;
  if (lines.length && basePayable < 0n) errors.push('Deductions exceed what is payable: reduce the onboarding recovery or shortage deduction, or settle later');
  let gstPaise = 0n; // GST is validated here, at billing, and nowhere earlier. A billing-only vendor issues GST bills without the "GST registered" tick.
  const billsGst = !!v.gst_billing; const gstPct: string | null = billsGst ? (set.vendor_gst_pct || null) : null;
  if (lines.length && billsGst) { if (!v.gstin) errors.push(`${v.name} issues GST bills but has no GSTIN. Add it on the vendor\u2019s page under Tax`); if (!gstPct) errors.push('The vendor GST % is not set. The Administrator sets it in Settings'); else gstPaise = taxOn(gross > 0n ? gross : 0n, gstPct); }
  if (lines.length) for (const x of (await db.query(`select distinct t.lr_no from adjustments a join trips t on t.id=a.trip_id where a.trip_id = any($1) and a.vendor_effect <> 'none' and (a.status in ('proposed','returned') or (a.status='approved' and a.vendor_effect='charge' and a.client_effect <> 'charge' and a.admin_approved_by is null)) order by 1`, [lines.map((l) => l.trip_id)])).rows)
    warnings.push(`${x.lr_no} has a vendor charge or recovery still waiting for approval. It is not in this F&F; decide it first to include it`);
  const payees = [...new Set(lines.map((l) => l.beneficiary_id).filter((x): x is string => !!x))];
  if (payees.length > 1) warnings.push('LRs have different advance beneficiaries: Finance chooses the settlement beneficiary at approval');
  const beneficiary = payees.length === 1 ? payees[0] : vendorId;
  const nameOf = async (id: string) => (await db.query('select name from vendors where id=$1', [id])).rows[0]?.name as string;
  const totals = { lr_count: lines.length, cost_paise: cost, extras_paise: extras, recoveries_paise: recoveries, advance_bank_paise: bank, advance_diesel_paise: diesel, extras_paid_paise: extrasPaid,
    gross_base_paise: gross, balance_before_deductions_paise: before, tds_pct: tdsPct, tds_paise: tdsPaise, onboarding_recovery_paise: onb, brought_forward_paise: forward, base_payable_paise: basePayable, gst_pct: gstPct, gst_paise: gstPaise };
  const hash = createHash('sha256').update(JSON.stringify({ vendorId, month, beneficiary, lines: lines.map((l) => [l.trip_id, ...[l.vendor_cost_paise, l.extras_paise, l.recoveries_paise, l.advance_bank_paise, l.advance_diesel_paise, l.extras_paid_paise].map(s)]), t: [tdsPct, s(tdsPaise), s(onb), gstPct, s(gstPaise)], ...(carries.length ? { carries: carries.map((c) => [c.trip_id, c.kind, s(c.amount)]).sort() } : {}) })).digest('hex');
  return { vendor: { id: vendorId, name: v.name as string, gstin: v.gstin as string | null, gst_billing: billsGst }, month, lines, excluded, totals, beneficiary: { id: beneficiary, name: await nameOf(beneficiary), mixed: payees.length > 1, payee_ids: payees },
    onboarding: { advanced_paise: s(ob.advanced), outstanding_paise: s(ob.outstanding) }, warnings, errors, hash, carries, waiting,
    deferred: ['Maintenance and performance bonuses are deferred to a later phase and are not part of this settlement.'] };
}

const ser = (c: Awaited<ReturnType<typeof compute>>) => ({ ...c, carries: c.carries.map((x) => ({ ...x, amount: s(x.amount) })), waiting: c.waiting.map((x) => ({ ...x, outstanding: s(x.outstanding), collecting: x.collecting && { ...x.collecting, amount: s(x.collecting.amount) } })), lines: c.lines.map((l) => Object.fromEntries(Object.entries(l).map(([k, x]) => [k, typeof x === 'bigint' ? s(x) : k === 'shortage' && x ? { kind: l.shortage!.kind, note: l.shortage!.note, paise: l.shortage!.paise === null ? null : s(l.shortage!.paise) } : x]))), totals: Object.fromEntries(Object.entries(c.totals).map(([k, x]) => [k, typeof x === 'bigint' ? s(x) : x])) });

/** A late POD moves an LR to a later month, so that month's F&F waits until the month begins. */
const monthAhead = (month: string, now: Date) => month > istDate(now).slice(0, 7);

/** Billing or Finance previews a vendor's month: eligible LRs, every exclusion with its reason, and the balance. Writes nothing. */
export async function previewSettlement(db: Db, actor: Actor, vendorId: string, month: string, onboardingRecovery?: string) {
  requireAbility(actor, 'settlement.view'); wholeOrg(actor);
  if (!MONTH.test(month)) throw invalid({ month: 'Use YYYY-MM' });
  const closed = (await db.query('select 1 from settlement_months where month=$1', [month])).rowCount === 1;
  return { ...ser(await compute(db, vendorId, month, onboardingRecovery, null)), month_closed: closed, month_ahead: monthAhead(month, new Date()) };
}

export async function prepareSettlement(db: Db, actor: Actor, i: { vendor_id: string; month: string; onboarding_recovery?: string; shortages?: Record<string, string> }, now = new Date()) {
  requireAbility(actor, 'settlement.prepare'); wholeOrg(actor);
  if (!MONTH.test(i.month)) throw invalid({ month: 'Use YYYY-MM' });
  if (monthAhead(i.month, now)) throw conflict(`${i.month} has not started. Prepare its vendor F&F from ${i.month}-01`);
  await vendorLock(db, actor, i.vendor_id);
  if ((await db.query('select 1 from settlement_months where month=$1', [i.month])).rowCount) throw conflict(`Settlement month ${i.month} is closed; its late LRs moved to the next open month`);
  if ((await db.query(`select 1 from vendor_settlements where vendor_id=$1 and month=$2 and status='prepared'`, [i.vendor_id, i.month])).rowCount) throw conflict('A prepared settlement already exists for this vendor and month: approve or cancel it first');
  const c = await compute(db, i.vendor_id, i.month, i.onboarding_recovery, null, i.shortages);
  const unasked = c.lines.filter((l) => l.shortage && l.shortage.paise === null);
  if (unasked.length) throw invalid(Object.fromEntries(unasked.map((l) => [`shortage.${l.trip_id}`, `Enter the ${l.shortage!.kind} deduction for ${l.lr_no} in rupees (0 if none)`])), `Enter the shortage or damage deduction for ${unasked.map((l) => l.lr_no).join(', ')} (0 if none)`);
  if (!c.lines.length) throw conflict('No LR is eligible for this vendor and month; see the exclusions in the preview');
  if (c.errors.length) throw invalid({ settlement: c.errors.join('; ') });
  const t = c.totals; const fy = fyOf(istDate(now));
  const no = `VS/${fy}/${String(await nextSeq(db, actor.orgId, `vs:${fy}`, 1)).padStart(4, '0')}`;
  const row = (await db.query(`insert into vendor_settlements (org_id, settlement_no, vendor_id, beneficiary_id, month, lr_count, cost_paise, extras_paise, recoveries_paise, advance_bank_paise, advance_diesel_paise, extras_paid_paise,
      onboarding_recovery_paise, tds_pct, tds_paise, gross_base_paise, balance_before_deductions_paise, base_payable_paise, gst_pct, gst_paise, snapshot, calc_hash, prepared_by, brought_forward_paise)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24) returning *`,
    [actor.orgId, no, i.vendor_id, c.beneficiary.id, i.month, t.lr_count, t.cost_paise, t.extras_paise, t.recoveries_paise, t.advance_bank_paise, t.advance_diesel_paise, t.extras_paid_paise, t.onboarding_recovery_paise,
      t.tds_pct, t.tds_paise, t.gross_base_paise, t.balance_before_deductions_paise, t.base_payable_paise, t.gst_pct, t.gst_paise, JSON.stringify(ser(c)), c.hash, actor.employeeId, t.brought_forward_paise])).rows[0];
  for (const x of c.carries) await db.query('insert into settlement_carries (org_id, settlement_id, trip_id, kind, amount_paise) values ($1,$2,$3,$4,$5)', [actor.orgId, row.id, x.trip_id, x.kind, x.amount]);
  for (const l of c.lines) await db.query(`insert into settlement_lrs (org_id, settlement_id, trip_id, beneficiary_id, billing_vendor_id, vendor_cost_paise, extras_paise, recoveries_paise, advance_bank_paise, advance_diesel_paise, extras_paid_paise, shortage_paise, advance_discount_paise) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [actor.orgId, row.id, l.trip_id, l.beneficiary_id, l.billing_vendor_id, l.vendor_cost_paise, l.extras_paise, l.recoveries_paise, l.advance_bank_paise, l.advance_diesel_paise, l.extras_paid_paise, l.shortage?.paise ?? 0n, l.advance_discount_paise]);
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: row.id, action: 'prepare', to: 'prepared', detail: { settlement_no: no, month: i.month, lrs: t.lr_count } });
  return row;
}

export async function cancelSettlement(db: Db, actor: Actor, id: string, reason: string) {
  wholeOrg(actor);
  const st = (await db.query('select * from vendor_settlements where id=$1 for update', [id])).rows[0];
  if (!st) throw notFound('Settlement not found');
  if (st.prepared_by === actor.employeeId) requireAbility(actor, 'settlement.prepare'); else requireAbility(actor, 'settlement.approve');
  if (st.status !== 'prepared') throw conflict(st.status === 'approved' ? 'An approved settlement is frozen and cannot be cancelled' : 'Already cancelled');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  await db.query(`update settlement_lrs set active=false where settlement_id=$1`, [id]);
  await db.query(`update vendor_settlements set status='cancelled', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 where id=$1`, [id, actor.employeeId, reason.trim()]);
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: id, action: 'cancel', from: 'prepared', to: 'cancelled', reason });
}

/** Finance approves: the calculation is recomputed from live facts and must equal what Billing prepared. Then it is frozen, the ledger posts once, and gross margin gets its finalised cost. */
export async function approveSettlement(db: Db, actor: Actor, id: string, o: { beneficiary_id?: string; reason?: string } = {}, now = new Date()) {
  requireAbility(actor, 'settlement.approve'); wholeOrg(actor);
  const st = (await db.query('select * from vendor_settlements where id=$1 for update', [id])).rows[0];
  if (!st) throw notFound('Settlement not found');
  if (st.status === 'approved') throw conflict('This settlement is already approved');
  if (st.status !== 'prepared') throw conflict('This settlement was cancelled');
  if (isSelf(actor, st.prepared_by)) throw forbidden('A different person must approve a settlement you prepared');
  if (monthAhead(st.month, now)) throw conflict(`${st.month} has not started. Approve this vendor F&F from ${st.month}-01, or cancel it`); // prepared before this rule
  for (const l of (await db.query('select sl.trip_id, t.lr_no from settlement_lrs sl join trips t on t.id=sl.trip_id where sl.settlement_id=$1 and sl.active order by t.lr_no', [id])).rows) { // a stale preview cannot release payment
    const why = await invoiceBlocker(db, l.trip_id);
    if (why) throw conflict(`${l.lr_no} can no longer be settled: ${why}. Cancel this settlement and prepare it again.`);
  }
  const c = await compute(db, st.vendor_id, st.month, paiseToRupees(big(st.onboarding_recovery_paise)), id);
  if (c.errors.length) throw invalid({ settlement: c.errors.join('; ') });
  if (c.hash !== st.calc_hash) throw conflict('Inputs changed since this settlement was prepared (a payment, extra, POD or vendor setting moved). Cancel it and prepare again');
  let ben: string = st.beneficiary_id;
  if (c.beneficiary.mixed && !o.beneficiary_id) throw invalid({ beneficiary_id: 'The LRs have different advance beneficiaries: choose the settlement beneficiary' });
  if (o.beneficiary_id && o.beneficiary_id !== ben) {
    if (!(o.reason ?? '').trim()) throw invalid({ reason: 'Give the reason for the beneficiary' });
    if (!(await db.query(`select 1 from vendors where id=$1 and status='active'`, [o.beneficiary_id])).rowCount) throw invalid({ beneficiary_id: 'Choose an active vendor' });
    ben = o.beneficiary_id;
  }
  const dueDays = Number(((await effectiveSettings(db)).advance_policy as Row).settlement_due_days || 0);
  const due = addDays(istDate(now), dueDays);
  await db.query(`update vendor_settlements set status='approved', approved_by=$2, approved_at=now(), frozen_hash=calc_hash, due_date=$3, beneficiary_id=$4, beneficiary_reason=$5 where id=$1`, [id, actor.employeeId, due, ben, (o.reason ?? '').trim() || null]);
  const key = (k: string) => `stl:${id}:${k}`; const post = (type: any, amount: bigint, k: string) => amount === 0n ? Promise.resolve(false) : postLedger(db, actor, { party: 'vendor', partyId: st.vendor_id, type, amount, key: key(k), settlementId: id });
  await post('vendor_settlement', big(st.cost_paise), 'cost');
  await post('vendor_advance_applied', -(big(st.advance_bank_paise) + big(st.advance_diesel_paise)), 'adv');
  await post('vendor_tds', -big(st.tds_paise), 'tds');
  await post('vendor_onboarding_recovery', -big(st.onboarding_recovery_paise), 'onb');
  const lrs = (await db.query('select * from settlement_lrs where settlement_id=$1 and active', [id])).rows;
  await post('vendor_recovery', (lrs as Row[]).reduce((x, l) => x - big(l.shortage_paise) - big(l.advance_discount_paise), 0n), 'short'); // adjustment recoveries post when approved; this one is decided here
  // a late recovery posted when it was approved; an advance on a forfeited LR reaches the vendor's account here
  await post('vendor_recovery', -c.carries.filter((x) => x.kind === 'forfeited_advance').reduce((x, y) => x + y.amount, 0n), 'forf');
  for (const l of lrs) await db.query(`insert into settlement_finalisations (org_id, trip_id, vendor_cost_paise, source) values ($1,$2,$3,'phase4a')`, [actor.orgId, l.trip_id, big(l.vendor_cost_paise) + big(l.extras_paise) - big(l.recoveries_paise) - big(l.shortage_paise) - big(l.advance_discount_paise)]);
  await db.query(`update pod_records set settlement_locked=true where trip_id = any($1)`, [lrs.map((l) => l.trip_id)]);
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: id, action: 'approve', from: 'prepared', to: 'approved', detail: { frozen_hash: st.calc_hash, due_date: due, beneficiary: ben } });
  return (await db.query('select * from vendor_settlements where id=$1', [id])).rows[0];
}
const rupeeText = (paise: unknown) => formatInr(big(paise));

async function loadApproved(db: Db, id: string) {
  const st = (await db.query('select * from vendor_settlements where id=$1 for update', [id])).rows[0];
  if (!st) throw notFound('Settlement not found');
  if (st.status !== 'approved') throw conflict('Only an approved settlement can be paid');
  if (st.hold_reason) throw conflict(`This settlement is on hold: ${st.hold_reason}`);
  return st;
}
function checkPayment(i: { utr?: string; paidOn?: string }, now: Date) {
  const e: Record<string, string> = {}; const utr = (i.utr ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{8,30}$/.test(utr)) e.utr = 'Enter the UTR: 8 to 30 letters and digits';
  const d = i.paidOn ?? ''; if (!isValidDate(d) || d > istDate(now)) e.paid_on = 'Enter a valid date that is not in the future';
  if (Object.keys(e).length) throw invalid(e);
  return utr;
}
async function recordLeg(db: Db, actor: Actor, st: Row, leg: 'base' | 'gst', amount: bigint, i: { utr?: string; paidOn?: string }, now: Date) {
  const utr = checkPayment(i, now);
  if (i.paidOn! < istDate(new Date(st.approved_at))) throw invalid({ paid_on: 'The payment date cannot be before the settlement was approved' });
  if ((await db.query('select 1 from settlement_payments where settlement_id=$1 and leg=$2 and status=\'recorded\'', [st.id, leg])).rowCount) throw conflict(`The ${leg === 'base' ? 'non-GST' : 'GST'} payment is already recorded for this settlement`);
  if ((await db.query(`select 1 from settlement_payments where upper(utr)=$1 union all select 1 from advance_payments where upper(utr)=$1 and status='recorded'`, [utr])).rowCount) throw conflict('This UTR is already recorded against another payment');
  const p = (await db.query(`insert into settlement_payments (org_id, settlement_id, leg, amount_paise, beneficiary_id, utr, paid_on, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [actor.orgId, st.id, leg, amount, st.beneficiary_id, utr, i.paidOn, actor.employeeId])).rows[0];
  await postLedger(db, actor, { party: 'vendor', partyId: st.vendor_id, type: 'vendor_payment', amount: -amount, key: `stlpay:${p.id}`, settlementId: st.id });
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: st.id, action: `pay_${leg}`, detail: { utr, amount: s(amount), beneficiary: st.beneficiary_id } });
  await notifySettlementPayment(db, actor, st, p, leg, utr, amount);
  return p;
}
function fullAmount(raw: string | undefined, expected: bigint) {
  const a = rupeesToPaise(raw ?? ''); if (a === null) throw invalid({ amount: 'Enter the amount in rupees (max 2 decimals)' });
  if (a !== expected) throw invalid({ amount: `Pay the full amount only (${rupeeText(expected)}); partial payments are not allowed` });
  return a;
}

/** The bank sent a settlement payment back. Whoever pays reports it; the payment stays recorded until a different person confirms. */
export async function reportPaymentReturn(db: Db, actor: Actor, paymentId: string, reason: string) {
  requireAbility(actor, 'settlement.pay'); wholeOrg(actor);
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  const p = (await db.query(`update settlement_payments set return_requested_by=$2, return_requested_at=now(), return_reason=$3 where id=$1 and status='recorded' and return_requested_by is null returning *`, [paymentId, actor.employeeId, reason.trim()])).rows[0];
  if (!p) throw conflict('This payment is not recorded, or its return is already waiting for confirmation');
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: p.settlement_id, action: 'payment_return_reported', reason, detail: { utr: p.utr } });
  return p;
}
export async function decidePaymentReturn(db: Db, actor: Actor, paymentId: string, decision: 'approve' | 'reject') {
  requireAbility(actor, 'settlement.approve'); wholeOrg(actor);
  const p = (await db.query(`select p.*, s.vendor_id from settlement_payments p join vendor_settlements s on s.id=p.settlement_id where p.id=$1 and p.status='recorded' and p.return_requested_by is not null for update of p, s`, [paymentId])).rows[0];
  if (!p) throw conflict('No return is waiting for a decision on this payment');
  if (isSelf(actor, p.return_requested_by)) throw forbidden('A different person must confirm a return you reported');
  if (decision === 'reject') await db.query('update settlement_payments set return_requested_by=null, return_requested_at=null, return_reason=null where id=$1', [paymentId]);
  else {
    await db.query(`update settlement_payments set status='returned', returned_by=$2, returned_at=now() where id=$1`, [paymentId, actor.employeeId]);
    await db.query(`update bank_batch_lines set active=false where settlement_id=$1 and leg=$2 and active and batch_id in (select id from bank_batches where status='released')`, [p.settlement_id, p.leg]); // free for a new bank batch
    await postLedger(db, actor, { party: 'vendor', partyId: p.vendor_id, type: 'vendor_payment', amount: big(p.amount_paise), key: `stlpay:${p.id}:returned`, settlementId: p.settlement_id });
  }
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: p.settlement_id, action: decision === 'approve' ? 'payment_returned' : 'payment_return_rejected', reason: p.return_reason, detail: { utr: p.utr, leg: p.leg } });
  return p;
}

/** The non-GST (base) payment. Finance may record it before the vendor invoice is verified in GSTR-2B. */
export async function recordBasePayment(db: Db, actor: Actor, id: string, i: { utr?: string; paidOn?: string; amount?: string }, now = new Date()) {
  requireAbility(actor, 'settlement.pay'); wholeOrg(actor);
  const st = await loadApproved(db, id);
  if (big(st.base_payable_paise) === 0n) throw conflict('Nothing is payable on the non-GST portion');
  return recordLeg(db, actor, st, 'base', fullAmount(i.amount, big(st.base_payable_paise)), i, now);
}

/** Finance records that the vendor invoice appears in GSTR-2B. This is a typed attestation; nothing is fetched from the GST portal. */
export async function verifyVendorGst(db: Db, actor: Actor, id: string, i: { vendor_invoice_no?: string; vendor_invoice_date?: string; vendor_gstin?: string; gstr2b_period?: string; gst_amount?: string; note?: string }) {
  requireAbility(actor, 'settlement.approve' /* releases the GST payment: an approval, not the payment */); wholeOrg(actor);
  const st = (await db.query('select * from vendor_settlements where id=$1 for update', [id])).rows[0];
  if (!st) throw notFound('Settlement not found'); if (st.status !== 'approved') throw conflict('Only an approved settlement has a GST portion to verify');
  if (big(st.gst_paise) === 0n) throw conflict('This settlement has no GST portion');
  if ((await db.query('select 1 from settlement_gst_verifications where settlement_id=$1', [id])).rowCount) throw conflict('GST is already verified for this settlement');
  const v = (await db.query('select gstin from vendors where id=$1', [st.vendor_id])).rows[0];
  const e: Record<string, string> = {};
  if (!(i.vendor_invoice_no ?? '').trim()) e.vendor_invoice_no = 'Enter the vendor invoice number';
  if (!isValidDate(i.vendor_invoice_date ?? '')) e.vendor_invoice_date = 'Enter the vendor invoice date';
  if ((i.vendor_gstin ?? '').trim().toUpperCase() !== String(v.gstin ?? '').toUpperCase()) e.vendor_gstin = 'The GSTIN must match the Vendor Master';
  if (!MONTH.test(i.gstr2b_period ?? '')) e.gstr2b_period = 'Enter the GSTR-2B period as YYYY-MM';
  if (!e.vendor_invoice_no) {
    const dup = (await db.query(`select s.settlement_no from settlement_gst_verifications g join vendor_settlements s on s.id=g.settlement_id where s.vendor_id=$1 and upper(g.vendor_invoice_no)=upper($2) limit 1`, [st.vendor_id, i.vendor_invoice_no!.trim()])).rows[0];
    if (dup) e.vendor_invoice_no = `This vendor invoice was already used for ${dup.settlement_no}`; // the same input GST cannot be claimed twice
  }
  const amt = rupeesToPaise(i.gst_amount ?? ''); if (amt === null || amt !== big(st.gst_paise)) e.gst_amount = `The GST on the vendor invoice must equal the settlement GST (${rupeeText(st.gst_paise)})`;
  if (Object.keys(e).length) throw invalid(e);
  const r = (await db.query(`insert into settlement_gst_verifications (org_id, settlement_id, vendor_invoice_no, vendor_invoice_date, vendor_gstin, gstr2b_period, gst_paise, note, verified_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [actor.orgId, id, i.vendor_invoice_no!.trim(), i.vendor_invoice_date, v.gstin, i.gstr2b_period, st.gst_paise, (i.note ?? '').trim() || null, actor.employeeId])).rows[0];
  await postLedger(db, actor, { party: 'vendor', partyId: st.vendor_id, type: 'vendor_gst', amount: big(st.gst_paise), key: `stl:${id}:gst`, settlementId: id });
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: id, action: 'verify_gst', detail: { gstr2b_period: i.gstr2b_period, invoice: i.vendor_invoice_no } });
  return r;
}

/** The GST payment is refused until the vendor invoice is verified in GSTR-2B. */
export async function recordGstPayment(db: Db, actor: Actor, id: string, i: { utr?: string; paidOn?: string; amount?: string }, now = new Date()) {
  requireAbility(actor, 'settlement.pay'); wholeOrg(actor);
  const st = await loadApproved(db, id);
  if (big(st.gst_paise) === 0n) throw conflict('This settlement has no GST portion');
  if (!(await db.query('select 1 from settlement_gst_verifications where settlement_id=$1', [id])).rowCount) throw conflict('GST is payable only after Finance verifies the vendor invoice in GSTR-2B');
  return recordLeg(db, actor, st, 'gst', fullAmount(i.amount, big(st.gst_paise)), i, now);
}

export async function placeHold(db: Db, actor: Actor, id: string, reason: string) {
  requireAbility(actor, 'settlement.hold'); wholeOrg(actor);
  const st = (await db.query('select * from vendor_settlements where id=$1 for update', [id])).rows[0];
  if (!st) throw notFound('Settlement not found'); if (st.status !== 'approved') throw conflict('Only an approved settlement can be held');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason for the hold' }); if (st.hold_reason) throw conflict('Already on hold');
  await db.query('update vendor_settlements set hold_reason=$2, held_by=$3, held_at=now() where id=$1', [id, reason.trim(), actor.employeeId]);
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: id, action: 'hold', reason });
}
export async function releaseHold(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'settlement.hold'); wholeOrg(actor);
  const st = (await db.query('select * from vendor_settlements where id=$1 for update', [id])).rows[0];
  if (!st) throw notFound('Settlement not found'); if (!st.hold_reason) throw conflict('This settlement is not on hold');
  await db.query('update vendor_settlements set hold_reason=null, held_by=null, held_at=null where id=$1', [id]);
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: id, action: 'release_hold' });
}

/** Finance closes a settlement month once it has ended. Accepted LRs still unsettled in it move to the next open month; later PODs roll the same way. */
export async function closeSettlementMonth(db: Db, actor: Actor, month: string, now = new Date()) {
  requireAbility(actor, 'settlement.month_close'); wholeOrg(actor);
  if (!MONTH.test(month)) throw invalid({ month: 'Use YYYY-MM' });
  if (month >= istDate(now).slice(0, 7)) throw conflict('A month can be closed only after it has ended');
  if ((await db.query('select 1 from settlement_months where month=$1', [month])).rowCount) throw conflict('This month is already closed');
  if ((await db.query(`select 1 from vendor_settlements where month=$1 and status='prepared'`, [month])).rowCount) throw conflict('A prepared settlement is still open for this month: approve or cancel it first');
  await db.query('insert into settlement_months (org_id, month, closed_by) values ($1,$2,$3)', [actor.orgId, month, actor.employeeId]);
  const next = await nextOpenMonth(db, actor.orgId, month);
  const moved = await db.query(`update pod_records p set eligible_month=$2, rolled_from_month=$1, updated_at=now() where p.status='accepted' and p.eligible_month=$1 and not exists (select 1 from settlement_lrs l where l.trip_id=p.trip_id and l.active) returning trip_id`, [month, next]);
  await audit(db, actor, { entityType: 'settlement_month', entityId: month, action: 'close', detail: { moved: moved.rowCount, to: next } });
  return { month, moved: moved.rowCount ?? 0, next };
}

/** Finance records an onboarding advance given to a vendor; later settlements may recover it. */
export async function recordOnboardingAdvance(db: Db, actor: Actor, vendorId: string, amount: string, reference: string) {
  requireAbility(actor, 'vendor.onboarding_advance'); wholeOrg(actor);
  const a = rupeesToPaise(amount); if (a === null || a <= 0n) throw invalid({ amount: 'Enter rupees above zero' });
  if (!(await db.query('select 1 from vendors where id=$1', [vendorId])).rowCount) throw notFound('Vendor not found');
  if (!reference.trim()) throw invalid({ reference: 'Enter the bank or voucher reference' });
  const r = (await db.query(`insert into vendor_onboarding_advances (org_id, vendor_id, amount_paise, reference, recorded_by, status) values ($1,$2,$3,$4,$5,$6) returning *`, [actor.orgId, vendorId, a, reference.trim() || null, actor.employeeId, can(actor, 'vendor.onboarding_advance.approve') ? 'approved' : 'pending'])).rows[0];
  await audit(db, actor, { entityType: 'vendor', entityId: vendorId, action: 'onboarding_advance', detail: { amount: s(a) } });
  return r;
}

export async function decideOnboardingAdvance(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject') {
  requireAbility(actor, 'vendor.onboarding_advance.approve'); wholeOrg(actor);
  const r = (await db.query(`select * from vendor_onboarding_advances where id=$1 for update`, [id])).rows[0];
  if (!r || r.status !== 'pending') throw conflict('This onboarding advance is not waiting for approval');
  if (isSelf(actor, r.recorded_by)) throw forbidden('A different person must approve an advance you recorded');
  const u = (await db.query('update vendor_onboarding_advances set status=$2, decided_by=$3 where id=$1 returning *', [id, decision === 'approve' ? 'approved' : 'rejected', actor.employeeId])).rows[0];
  await audit(db, actor, { entityType: 'vendor', entityId: r.vendor_id, action: `onboarding_advance_${u.status}`, detail: { amount: String(r.amount_paise) } });
  return u;
}

function status(st: Row, all: Row[], ver: Row | null) {
  const pays = all.filter((p) => p.status === 'recorded'); // a returned payment leaves its amount payable again
  const base = pays.find((p) => p.leg === 'base'), gst = pays.find((p) => p.leg === 'gst');
  const baseDue = big(st.base_payable_paise) - (base ? big(base.amount_paise) : 0n);
  const gstTotal = big(st.gst_paise); const gstDue = gstTotal - (gst ? big(gst.amount_paise) : 0n);
  const gstPayable = ver ? gstDue : 0n; // not payable until verified
  const payment = st.status !== 'approved' ? st.status : baseDue === 0n && gstDue === 0n ? 'paid' : baseDue === 0n && gstTotal > 0n && !ver ? 'gst_awaiting_verification' : baseDue === 0n ? 'gst_payable' : base || gst ? 'part_paid' : 'unpaid';
  return { payment_status: payment, base_outstanding_paise: s(baseDue), gst_outstanding_paise: s(gstDue), gst_payable_now_paise: s(gstPayable), outstanding_paise: s(baseDue + gstDue), payable_now_paise: s(baseDue + gstPayable) };
}

export async function getSettlement(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'settlement.view'); wholeOrg(actor);
  const st = (await db.query(`select s.*, v.name vendor_name, b.name beneficiary_name from vendor_settlements s join vendors v on v.id=s.vendor_id join vendors b on b.id=s.beneficiary_id where s.id=$1`, [id])).rows[0];
  if (!st) throw notFound('Settlement not found');
  const lines = (await db.query(`select l.*, t.lr_no from settlement_lrs l join trips t on t.id=l.trip_id where l.settlement_id=$1 order by t.lr_no`, [id])).rows;
  const pays = (await db.query('select * from settlement_payments where settlement_id=$1 order by recorded_at', [id])).rows;
  const ver = (await db.query('select * from settlement_gst_verifications where settlement_id=$1', [id])).rows[0] ?? null;
  const carries = (await db.query('select c.trip_id, c.kind, c.amount_paise, t.lr_no from settlement_carries c join trips t on t.id=c.trip_id where c.settlement_id=$1 order by t.trip_date, t.lr_no', [id])).rows;
  return { ...st, lines, carries, payments: pays, gst_verification: ver, ...status(st, pays, ver) };
}

export async function listSettlements(db: Db, actor: Actor, window?: { asOf: string; history: boolean }) {
  requireAbility(actor, 'settlement.view'); wholeOrg(actor);
  const rows = (await db.query(`select s.*, v.name vendor_name, b.name beneficiary_name from vendor_settlements s join vendors v on v.id=s.vendor_id join vendors b on b.id=s.beneficiary_id order by s.prepared_at desc`)).rows;
  const out = []; const ids = rows.map((r) => r.id);
  const paid = (await db.query('select settlement_id, leg, amount_paise, status from settlement_payments where settlement_id = any($1)', [ids])).rows;
  const verified = new Set((await db.query('select settlement_id from settlement_gst_verifications where settlement_id = any($1)', [ids])).rows.map((r) => r.settlement_id));
  for (const st of rows) {
    const pays = paid.filter((p) => p.settlement_id === st.id);
    const ver = verified.has(st.id) ? {} : null;
    const x = { ...st, snapshot: undefined, ...status(st, pays, ver) };
    if (window && !inWindow(`${st.month}-01`, st.status === 'prepared' || (st.status === 'approved' && x.payment_status !== 'paid'), window.asOf, window.history)) continue;
    out.push(x);
  }
  return out;
}

/** Approved settlements past their due date with money still payable, for the dashboard popup. GST counts only once verified. */
export async function overdueVendorBalances(db: Db, actor: Actor, asOf: string) {
  requireAbility(actor, 'overdue.vendor');
  const all = await listSettlements(db, actor);
  const days = (d: string) => Math.round((Date.parse(`${asOf}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`)) / 86400000);
  return all.filter((r) => r.status === 'approved' && r.due_date && String(r.due_date).slice(0, 10) < asOf && big(r.payable_now_paise) > 0n)
    .map((r) => ({ id: r.id, settlement_no: r.settlement_no, vendor: r.vendor_name, beneficiary: r.beneficiary_name, month: r.month, due_date: String(r.due_date).slice(0, 10), days_overdue: days(String(r.due_date).slice(0, 10)),
      overdue_paise: r.payable_now_paise as string, outstanding_paise: r.outstanding_paise as string, on_hold: !!r.hold_reason, hold_reason: r.hold_reason as string | null, payment_status: r.payment_status as string }))
    .sort((a, b) => b.days_overdue - a.days_overdue);
}

/** A leg that leaves nothing open (base paid, and GST paid or none) sends ONE combined "final settlement" notice instead of a payment notice. */
async function notifySettlementPayment(db: Db, actor: Actor, st: Row, p: Row, leg: 'base' | 'gst', utr: string, amount: bigint) {
  const open = (await db.query(`select
      (big.base_payable_paise > 0 and not exists (select 1 from settlement_payments x where x.settlement_id=big.id and x.leg='base' and x.status='recorded')) as base_open,
      (big.gst_paise > 0 and not exists (select 1 from settlement_payments x where x.settlement_id=big.id and x.leg='gst' and x.status='recorded')) as gst_open
      , exists (select 1 from settlement_payments x where x.settlement_id=big.id and x.status='returned') as again
    from vendor_settlements big where big.id=$1`, [st.id])).rows[0];
  const v = (await db.query('select name from vendors where id=$1', [st.vendor_id])).rows[0]?.name ?? 'vendor';
  const what = `${leg === 'base' ? 'non-GST' : 'GST'} payment of ${rupeeText(amount)} to ${v} for ${st.month}, UTR ${utr}`;
  const link = `/settlements/${st.id}`;
  if (!open.base_open && !open.gst_open) await notify(db, actor.orgId, { key: open.again ? `final:${st.id}:${p.id}` : `final:${st.id}`, kind: 'final_settlement', title: `Final settlement complete: ${v} ${st.month}`, body: `The ${what}, completed the settlement. Nothing remains payable.`, link, roles: RECIPIENT_ROLES.final_settlement, also: [actor.employeeId] });
  else await notify(db, actor.orgId, { key: `payment:stl:${p.id}`, kind: 'payment_recorded', title: `Payment recorded: ${rupeeText(amount)}`, body: `Recorded ${what}.`, link, roles: RECIPIENT_ROLES.payment_recorded, also: [actor.employeeId] });
}
