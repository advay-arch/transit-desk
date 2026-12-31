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
import { addDays, nextOpenMonth } from './delivery';
import { istDate, isValidDate, fyOf } from './time';
import { rupeesToPaise } from './money';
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
}
export interface Exclusion { trip_id: string; lr_no: string; code: string; reason: string; settlement_id?: string | null }

/** One LR's vendor-side money, from the same facts the trip settlement inputs show. */
async function lrMoney(db: Db, t: Row) {
  const adv = (await db.query('select * from advances where trip_id=$1', [t.id])).rows[0] ?? null;
  const cost = t.fixed_vendor_amount_paise != null ? big(t.fixed_vendor_amount_paise) : t.quote?.components?.vendorCost != null ? big(t.quote.components.vendorCost) + Object.values(t.quote.components.extraCost ?? {}).reduce((x: bigint, v) => x + big(v), 0n) : null; // total freight paid
  const adj = (await db.query(`select a.*, coalesce((select sum(amount_paise) from adjustment_payments x where x.adjustment_id=a.id),0)::text paid from adjustments a where a.trip_id=$1 and a.status='approved'`, [t.id])).rows;
  const ok = adj.filter((a) => !(needsAdmin(a) && !a.admin_approved_by));
  const pays = adv ? (await db.query(`select p.utr, pa.amount_paise::text amt from payment_allocations pa join advance_payments p on p.id=pa.payment_id where pa.advance_id=$1 and p.status='recorded' order by p.recorded_at`, [adv.id])).rows : [];
  return {
    cost, beneficiary: adv?.vendor_id ?? null,
    extras: ok.filter((a) => a.vendor_effect === 'charge').reduce((x, a) => x + payable(a), 0n),
    recoveries: ok.filter((a) => a.vendor_effect === 'recovery').reduce((x, a) => x + big(a.vendor_amount_paise), 0n),
    bank: pays.reduce((x, p) => x + big(p.amt), 0n), diesel: adv && adv.status === 'paid' ? big(adv.diesel_paise) : 0n,
    extrasPaid: adj.reduce((x, a) => x + big(a.paid), 0n), utrs: pays.map((p) => p.utr as string),
  };
}

/** Sorts a vendor's LRs for the month into included lines and explained exclusions. `selfId` lets an approval re-run ignore its own lines. */
async function collect(db: Db, vendorId: string, month: string, selfId: string | null) {
  const rows = (await db.query(`select t.id, t.lr_no, t.trip_date::text trip_date, t.billing_vendor_id, t.quote, t.fixed_vendor_amount_paise, p.status pod_status, p.service_month, p.eligible_month, p.rolled_from_month, p.late,
      p.qualifying_received_date::text qdate, p.due_date::text due, f.id forfeited, f.days_after_delivery fdays, f.cutoff_date::text fcutoff,
      sl.settlement_id, st.settlement_no, st.status sstatus, st.month smonth
    from trips t left join pod_records p on p.trip_id=t.id left join vendor_forfeitures f on f.trip_id=t.id
      left join settlement_lrs sl on sl.trip_id=t.id and sl.active left join vendor_settlements st on st.id=sl.settlement_id
    where t.billing_vendor_id=$1 and t.status='issued' and t.lr_no is not null
      and (coalesce(p.service_month, to_char(t.trip_date,'YYYY-MM'))=$2 or p.eligible_month=$2 or p.rolled_from_month=$2) order by t.lr_no`, [vendorId, month])).rows;
  const lines: Line[] = []; const excluded: Exclusion[] = [];
  const ex = (r: Row, code: string, reason: string) => excluded.push({ trip_id: r.id, lr_no: r.lr_no, code, reason, ...(code === 'already_settled' ? { settlement_id: r.settlement_id } : {}) });
  for (const r of rows) {
    if (r.settlement_id && r.settlement_id !== selfId) { ex(r, 'already_settled', r.sstatus === 'approved' ? `Already settled in ${r.settlement_no} (${r.smonth})` : `Already in prepared settlement ${r.settlement_no}`); continue; }
    if (r.pod_status !== 'accepted') { ex(r, 'pod_pending', `POD ${r.pod_status ? `is "${r.pod_status}"` : 'has not been recorded'}: a vendor LR is settled only after the POD is accepted`); continue; }
    if (r.forfeited) { ex(r, 'forfeited', `Day-46 forfeiture: qualifying POD came ${r.fdays} days after delivery (limit 45, cut-off ${r.fcutoff}). Excluded; any advance already paid is recovered outside this settlement`); continue; }
    if (r.eligible_month > month) {
      ex(r, 'moved_later', r.late ? `Late POD (received ${r.qdate}, due ${r.due}): eligible in ${r.eligible_month}` : `Month ${r.rolled_from_month ?? month} is closed: moved to the next open month ${r.eligible_month}`); continue;
    }
    if (r.eligible_month < month) { ex(r, 'earlier_month', `Eligible since ${r.eligible_month} and not yet settled: settle that month`); continue; }
    const inv = await invoiceBlocker(db, r.id); // client side first: an issued invoice that has posted to the client ledger. Collections stay separate.
    if (inv) { ex(r, 'invoice_pending', inv); continue; }
    const m = await lrMoney(db, r);
    if (m.cost === null) { ex(r, 'no_cost', 'No approved vendor cost on this LR'); continue; }
    const ben = m.beneficiary ? (await db.query('select name from vendors where id=$1', [m.beneficiary])).rows[0]?.name ?? null : null;
    lines.push({ trip_id: r.id, lr_no: r.lr_no, trip_date: r.trip_date, billing_vendor_id: r.billing_vendor_id, beneficiary_id: m.beneficiary, beneficiary_name: ben,
      vendor_cost_paise: m.cost, extras_paise: m.extras, recoveries_paise: m.recoveries, advance_bank_paise: m.bank, advance_diesel_paise: m.diesel, extras_paid_paise: m.extrasPaid,
      balance_paise: BigInt(m.cost) + BigInt(m.extras) - BigInt(m.recoveries) - BigInt(m.bank) - BigInt(m.diesel) - BigInt(m.extrasPaid), eligible_month: r.eligible_month, rolled_from_month: r.rolled_from_month, utrs: m.utrs });
  }
  return { lines, excluded };
}

async function onboardingOutstanding(db: Db, vendorId: string, exceptSettlement: string | null) {
  const a = big((await db.query('select coalesce(sum(amount_paise),0)::text v from vendor_onboarding_advances where vendor_id=$1 and status=\'approved\'', [vendorId])).rows[0].v);
  const r = big((await db.query(`select coalesce(sum(onboarding_recovery_paise),0)::text v from vendor_settlements where vendor_id=$1 and status in ('prepared','approved') and id is distinct from $2`, [vendorId, exceptSettlement])).rows[0].v);
  return { advanced: a, recovered: r, outstanding: a - r };
}

async function compute(db: Db, vendorId: string, month: string, onboardingRaw: string | undefined, selfId: string | null) {
  const v = (await db.query('select * from vendors where id=$1', [vendorId])).rows[0];
  if (!v) throw notFound('Vendor not found');
  const set = (await effectiveSettings(db)).advance_policy as Row;
  const { lines, excluded } = await collect(db, vendorId, month, selfId);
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
    const p = rupeesToPaise(onboardingRaw); if (p === null || p < 0n) errors.push('Onboarding recovery must be rupees, max 2 decimals'); else if (p > ob.outstanding) errors.push(`Onboarding recovery exceeds the outstanding onboarding advance (${s(ob.outstanding)} paise)`); else onb = p;
  }
  const basePayable = before - tdsPaise - onb;
  if (lines.length && basePayable < 0n) errors.push('Deductions exceed what is payable: reduce the onboarding recovery or settle later');
  let gstPaise = 0n; // GST is validated here, at billing, and nowhere earlier. A billing-only vendor issues GST bills without the "GST registered" tick.
  const billsGst = !!v.gst_billing; const gstPct: string | null = billsGst ? (set.vendor_gst_pct || null) : null;
  if (lines.length && billsGst) { if (!v.gstin) errors.push(`${v.name} issues GST bills but has no GSTIN. Add it on the vendor\u2019s page under Tax`); if (!gstPct) errors.push('The vendor GST % is not set. The Administrator sets it in Settings'); else gstPaise = taxOn(gross > 0n ? gross : 0n, gstPct); }
  const payees = [...new Set(lines.map((l) => l.beneficiary_id).filter((x): x is string => !!x))];
  if (payees.length > 1) warnings.push('LRs have different advance beneficiaries: Finance chooses the settlement beneficiary at approval');
  const beneficiary = payees.length === 1 ? payees[0] : vendorId;
  const nameOf = async (id: string) => (await db.query('select name from vendors where id=$1', [id])).rows[0]?.name as string;
  const totals = { lr_count: lines.length, cost_paise: cost, extras_paise: extras, recoveries_paise: recoveries, advance_bank_paise: bank, advance_diesel_paise: diesel, extras_paid_paise: extrasPaid,
    gross_base_paise: gross, balance_before_deductions_paise: before, tds_pct: tdsPct, tds_paise: tdsPaise, onboarding_recovery_paise: onb, base_payable_paise: basePayable, gst_pct: gstPct, gst_paise: gstPaise };
  const hash = createHash('sha256').update(JSON.stringify({ vendorId, month, beneficiary, lines: lines.map((l) => [l.trip_id, ...[l.vendor_cost_paise, l.extras_paise, l.recoveries_paise, l.advance_bank_paise, l.advance_diesel_paise, l.extras_paid_paise].map(s)]), t: [tdsPct, s(tdsPaise), s(onb), gstPct, s(gstPaise)] })).digest('hex');
  return { vendor: { id: vendorId, name: v.name as string, gstin: v.gstin as string | null, gst_billing: billsGst }, month, lines, excluded, totals, beneficiary: { id: beneficiary, name: await nameOf(beneficiary), mixed: payees.length > 1, payee_ids: payees },
    onboarding: { advanced_paise: s(ob.advanced), outstanding_paise: s(ob.outstanding) }, warnings, errors, hash,
    deferred: ['Maintenance and performance bonuses are deferred to a later phase and are not part of this settlement.'] };
}

const ser = (c: Awaited<ReturnType<typeof compute>>) => ({ ...c, lines: c.lines.map((l) => Object.fromEntries(Object.entries(l).map(([k, x]) => [k, typeof x === 'bigint' ? s(x) : x]))), totals: Object.fromEntries(Object.entries(c.totals).map(([k, x]) => [k, typeof x === 'bigint' ? s(x) : x])) });

/** Billing or Finance previews a vendor's month: eligible LRs, every exclusion with its reason, and the balance. Writes nothing. */
export async function previewSettlement(db: Db, actor: Actor, vendorId: string, month: string, onboardingRecovery?: string) {
  requireAbility(actor, 'settlement.view'); wholeOrg(actor);
  if (!MONTH.test(month)) throw invalid({ month: 'Use YYYY-MM' });
  const closed = (await db.query('select 1 from settlement_months where month=$1', [month])).rowCount === 1;
  return { ...ser(await compute(db, vendorId, month, onboardingRecovery, null)), month_closed: closed };
}

export async function prepareSettlement(db: Db, actor: Actor, i: { vendor_id: string; month: string; onboarding_recovery?: string }, now = new Date()) {
  requireAbility(actor, 'settlement.prepare'); wholeOrg(actor);
  if (!MONTH.test(i.month)) throw invalid({ month: 'Use YYYY-MM' });
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,2))', [`${actor.orgId}:${i.vendor_id}:${i.month}`]);
  if ((await db.query('select 1 from settlement_months where month=$1', [i.month])).rowCount) throw conflict(`Settlement month ${i.month} is closed; its late LRs moved to the next open month`);
  if ((await db.query(`select 1 from vendor_settlements where vendor_id=$1 and month=$2 and status='prepared'`, [i.vendor_id, i.month])).rowCount) throw conflict('A prepared settlement already exists for this vendor and month: approve or cancel it first');
  const c = await compute(db, i.vendor_id, i.month, i.onboarding_recovery, null);
  if (!c.lines.length) throw conflict('No LR is eligible for this vendor and month; see the exclusions in the preview');
  if (c.errors.length) throw invalid({ settlement: c.errors.join('; ') });
  const t = c.totals; const fy = fyOf(istDate(now));
  const no = `VS/${fy}/${String(await nextSeq(db, actor.orgId, `vs:${fy}`, 1)).padStart(4, '0')}`;
  const row = (await db.query(`insert into vendor_settlements (org_id, settlement_no, vendor_id, beneficiary_id, month, lr_count, cost_paise, extras_paise, recoveries_paise, advance_bank_paise, advance_diesel_paise, extras_paid_paise,
      onboarding_recovery_paise, tds_pct, tds_paise, gross_base_paise, balance_before_deductions_paise, base_payable_paise, gst_pct, gst_paise, snapshot, calc_hash, prepared_by)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) returning *`,
    [actor.orgId, no, i.vendor_id, c.beneficiary.id, i.month, t.lr_count, t.cost_paise, t.extras_paise, t.recoveries_paise, t.advance_bank_paise, t.advance_diesel_paise, t.extras_paid_paise, t.onboarding_recovery_paise,
      t.tds_pct, t.tds_paise, t.gross_base_paise, t.balance_before_deductions_paise, t.base_payable_paise, t.gst_pct, t.gst_paise, JSON.stringify(ser(c)), c.hash, actor.employeeId])).rows[0];
  for (const l of c.lines) await db.query(`insert into settlement_lrs (org_id, settlement_id, trip_id, beneficiary_id, billing_vendor_id, vendor_cost_paise, extras_paise, recoveries_paise, advance_bank_paise, advance_diesel_paise, extras_paid_paise) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [actor.orgId, row.id, l.trip_id, l.beneficiary_id, l.billing_vendor_id, l.vendor_cost_paise, l.extras_paise, l.recoveries_paise, l.advance_bank_paise, l.advance_diesel_paise, l.extras_paid_paise]);
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: row.id, action: 'prepare', to: 'prepared', detail: { settlement_no: no, month: i.month, lrs: t.lr_count } });
  return row;
}

export async function cancelSettlement(db: Db, actor: Actor, id: string, reason: string) {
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
  for (const l of (await db.query('select sl.trip_id, t.lr_no from settlement_lrs sl join trips t on t.id=sl.trip_id where sl.settlement_id=$1 and sl.active order by t.lr_no', [id])).rows) { // a stale preview cannot release payment
    const why = await invoiceBlocker(db, l.trip_id);
    if (why) throw conflict(`${l.lr_no} can no longer be settled: ${why}. Cancel this settlement and prepare it again.`);
  }
  const c = await compute(db, st.vendor_id, st.month, rupeeText(st.onboarding_recovery_paise), id);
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
  for (const l of lrs) await db.query(`insert into settlement_finalisations (org_id, trip_id, vendor_cost_paise, source) values ($1,$2,$3,'phase4a')`, [actor.orgId, l.trip_id, big(l.vendor_cost_paise) + big(l.extras_paise) - big(l.recoveries_paise)]);
  await db.query(`update pod_records set settlement_locked=true where trip_id = any($1)`, [lrs.map((l) => l.trip_id)]);
  await audit(db, actor, { entityType: 'vendor_settlement', entityId: id, action: 'approve', from: 'prepared', to: 'approved', detail: { frozen_hash: st.calc_hash, due_date: due, beneficiary: ben } });
  return (await db.query('select * from vendor_settlements where id=$1', [id])).rows[0];
}
const rupeeText = (paise: unknown) => { const p = big(paise); return `${p / 100n}.${String(p % 100n).padStart(2, '0')}`; };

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
  if ((await db.query('select 1 from settlement_payments where settlement_id=$1 and leg=$2', [st.id, leg])).rowCount) throw conflict(`The ${leg === 'base' ? 'non-GST' : 'GST'} payment is already recorded for this settlement`);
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
  requireAbility(actor, 'vendor.onboarding_advance');
  const a = rupeesToPaise(amount); if (a === null || a <= 0n) throw invalid({ amount: 'Enter rupees above zero' });
  if (!(await db.query('select 1 from vendors where id=$1', [vendorId])).rowCount) throw notFound('Vendor not found');
  const r = (await db.query(`insert into vendor_onboarding_advances (org_id, vendor_id, amount_paise, reference, recorded_by, status) values ($1,$2,$3,$4,$5,$6) returning *`, [actor.orgId, vendorId, a, reference.trim() || null, actor.employeeId, can(actor, 'vendor.onboarding_advance.approve') ? 'approved' : 'pending'])).rows[0];
  await audit(db, actor, { entityType: 'vendor', entityId: vendorId, action: 'onboarding_advance', detail: { amount: s(a) } });
  return r;
}

export async function decideOnboardingAdvance(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject') {
  requireAbility(actor, 'vendor.onboarding_advance.approve');
  const r = (await db.query(`select * from vendor_onboarding_advances where id=$1 for update`, [id])).rows[0];
  if (!r || r.status !== 'pending') throw conflict('This onboarding advance is not waiting for approval');
  if (isSelf(actor, r.recorded_by)) throw forbidden('A different person must approve an advance you recorded');
  const u = (await db.query('update vendor_onboarding_advances set status=$2, decided_by=$3 where id=$1 returning *', [id, decision === 'approve' ? 'approved' : 'rejected', actor.employeeId])).rows[0];
  await audit(db, actor, { entityType: 'vendor', entityId: r.vendor_id, action: `onboarding_advance_${u.status}`, detail: { amount: String(r.amount_paise) } });
  return u;
}

function status(st: Row, pays: Row[], ver: Row | null) {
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
  return { ...st, lines, payments: pays, gst_verification: ver, ...status(st, pays, ver) };
}

export async function listSettlements(db: Db, actor: Actor, window?: { asOf: string; history: boolean }) {
  requireAbility(actor, 'settlement.view'); wholeOrg(actor);
  const rows = (await db.query(`select s.*, v.name vendor_name, b.name beneficiary_name from vendor_settlements s join vendors v on v.id=s.vendor_id join vendors b on b.id=s.beneficiary_id order by s.prepared_at desc`)).rows;
  const out = []; const ids = rows.map((r) => r.id);
  const paid = (await db.query('select settlement_id, leg, amount_paise from settlement_payments where settlement_id = any($1)', [ids])).rows;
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
      (big.base_payable_paise > 0 and not exists (select 1 from settlement_payments x where x.settlement_id=big.id and x.leg='base')) as base_open,
      (big.gst_paise > 0 and not exists (select 1 from settlement_payments x where x.settlement_id=big.id and x.leg='gst')) as gst_open
    from vendor_settlements big where big.id=$1`, [st.id])).rows[0];
  const v = (await db.query('select name from vendors where id=$1', [st.vendor_id])).rows[0]?.name ?? 'vendor';
  const what = `${leg === 'base' ? 'non-GST' : 'GST'} payment of ${rupeeText(amount)} to ${v} for ${st.month}, UTR ${utr}`;
  const link = `/settlements/${st.id}`;
  if (!open.base_open && !open.gst_open) await notify(db, actor.orgId, { key: `final:${st.id}`, kind: 'final_settlement', title: `Final settlement complete: ${v} ${st.month}`, body: `The ${what}, completed the settlement. Nothing remains payable.`, link, roles: RECIPIENT_ROLES.final_settlement, also: [actor.employeeId] });
  else await notify(db, actor.orgId, { key: `payment:stl:${p.id}`, kind: 'payment_recorded', title: `Payment recorded: ${rupeeText(amount)}`, body: `Recorded ${what}.`, link, roles: RECIPIENT_ROLES.payment_recorded, also: [actor.employeeId] });
}
