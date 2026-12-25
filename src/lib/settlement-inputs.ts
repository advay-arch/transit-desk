// Read-only inputs Phase 4 needs for one trip: beneficiary, paid advance, UTR, approved extras and eligibility.
// It computes no settlement. "Balance before other deductions" is a labelled arithmetic of these inputs only.
import type { Db } from './db';
import { type Actor, requireAbility } from './access';
import { loadTrip } from './trips';
import { tripScope } from './scope';
import { listAdjustments } from './adjustments';
import { eligibilityHandoff } from './delivery';

const big = (v: unknown) => BigInt((v as string | number | bigint | null) ?? 0);

export async function tripSettlementInputs(db: Db, actor: Actor, tripId: string) {
  requireAbility(actor, 'report.vendor_payments');
  const t = await loadTrip(db, actor, tripId);
  const adv = (await db.query(`select a.*, pv.name payee_name, bv.name billing_vendor_name from advances a join vendors pv on pv.id=a.vendor_id left join vendors bv on bv.id=$2 where a.trip_id=$1`, [tripId, t.billing_vendor_id])).rows[0] ?? null;
  const payments = adv ? (await db.query(`select p.utr, p.paid_on, pa.amount_paise::text amount_paise, p.kind, p.status, p.linked_existing, b.batch_no from payment_allocations pa join advance_payments p on p.id=pa.payment_id join advance_batches b on b.id=p.batch_id where pa.advance_id=$1 order by p.recorded_at`, [adv.id])).rows : [];
  const adj = await listAdjustments(db, actor, tripId);
  const elig = (await eligibilityHandoff(db, actor)).find((r) => r.trip_id === tripId) ?? null;
  const vendorAmount = adv ? big(adv.basis_amount_paise) : big(t.quote?.components?.vendorCost);
  const approved = adj.filter((a) => a.status === 'approved' && !a.awaiting_admin);
  const extrasPayable = approved.filter((a) => a.vendor_effect === 'charge').reduce((s, a) => s + big(a.vendor_cost_paise), 0n);
  const extrasPaid = adj.reduce((s, a) => s + big(a.paid_paise), 0n);
  const recoveries = approved.filter((a) => a.vendor_effect === 'recovery').reduce((s, a) => s + big(a.vendor_amount_paise), 0n);
  const bankPaid = payments.filter((p) => p.status === 'recorded').reduce((s, p) => s + big(p.amount_paise), 0n);
  const dieselIssued = adv && adv.status === 'paid' ? big(adv.diesel_paise) : 0n;
  const advancePaid = bankPaid + dieselIssued;
  return {
    trip: { id: t.id, lr_no: t.lr_no, trip_no: t.trip_no, hard_lr_ref: t.hard_lr_ref, trip_date: t.trip_date, contract_type: t.quote?.contractType ?? null },
    beneficiary: adv ? { vendor_id: adv.vendor_id, name: adv.payee_name, gst_billing_vendor_id: t.billing_vendor_id, gst_billing_vendor: adv.billing_vendor_name, chosen_by_finance: !!adv.payee_set_by, reason: adv.payee_reason } : null,
    advance: adv ? { id: adv.id, status: adv.status, pct: adv.pct, basis: adv.basis, basis_amount_paise: adv.basis_amount_paise, total_paise: adv.total_paise, bank_paise: adv.bank_paise, diesel_paise: adv.diesel_paise, diesel_discount_paise: adv.diesel_discount_paise } : null,
    payments,
    extras: adj.map((a) => ({ id: a.id, category: a.category, status: a.status, vendor_effect: a.vendor_effect, payable_paise: a.vendor_cost_paise, paid_paise: a.paid_paise, awaiting_admin: a.awaiting_admin, verification_basis: a.verification_basis })),
    eligibility: elig && { eligible_month: elig.eligible_month, service_month: elig.service_month, qualifying_received_date: elig.qualifying_received_date, vendor_fnf_forfeited: elig.vendor_fnf_forfeited, forfeiture_reason: elig.forfeiture_reason },
    expected_vendor_balance_inputs: {
      vendor_amount_paise: vendorAmount.toString(), approved_extras_payable_paise: extrasPayable.toString(), approved_recoveries_paise: recoveries.toString(),
      advance_paid_paise: advancePaid.toString(), advance_bank_paid_paise: bankPaid.toString(), advance_diesel_issued_paise: dieselIssued.toString(), extras_paid_paise: extrasPaid.toString(),
      balance_before_other_deductions_paise: (vendorAmount + extrasPayable - recoveries - advancePaid - extrasPaid).toString(),
      note: 'Inputs for Phase 4 only: not a settlement. Excludes F&F forfeiture, TDS, reimbursable actuals and any other deduction.',
    },
  };
}

/** Vendor payment report: every advance payment with its beneficiary, UTR and LRs. Its own grant (report.vendor_payments) and the caller's data scope apply. */
export async function vendorPaymentsReport(db: Db, actor: Actor) {
  requireAbility(actor, 'report.vendor_payments');
  const p: unknown[] = []; const w = tripScope(actor, p);
  return (await db.query(`select p.id, p.utr, p.paid_on, p.kind, p.status, p.linked_existing, p.amount_paise::text amount_paise, v.name beneficiary, b.batch_no, t.lr_no, t.id trip_id, pa.amount_paise::text allocated_paise
      from payment_allocations pa join advance_payments p on p.id=pa.payment_id join advance_batches b on b.id=p.batch_id join vendors v on v.id=p.vendor_id
      join advances a on a.id=pa.advance_id join trips t on t.id=a.trip_id join routes r on r.id=t.route_id ${w.length ? 'where ' + w.join(' and ') : ''} order by p.paid_on desc, t.lr_no`, p)).rows;
}
