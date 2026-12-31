// Phase 4A monthly vendor settlement: preview and exclusions, balance, maker-checker, frozen approval, split non-GST / GST payments, ledger, margin feed, overdue.
import { describe, expect, it } from 'vitest';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment, setAdvancePayee } from '../src/lib/advances';
import { addDays } from '../src/lib/delivery';
import { recordDelivery, recordPod, reviewPod } from '../src/lib/delivery';
import { proposeAdjustment, reviewAdjustment, payExtra } from '../src/lib/adjustments';
import { tripSettlementInputs } from '../src/lib/settlement-inputs';
import { listLedger } from '../src/lib/ledger';
import { previewSettlement, prepareSettlement, approveSettlement, cancelSettlement, recordBasePayment, verifyVendorGst, recordGstPayment, placeHold, releaseHold, closeSettlementMonth, recordOnboardingAdvance, decideOnboardingAdvance, getSettlement, overdueVendorBalances } from '../src/lib/settlements';
import { FIX, inOrg, expectAppError } from './helpers';
import { V, D_, TODAY, actors, settings, issue, advanced, pod, prep, invoiceLr } from './settlement-helpers';

describe('preview: eligible LRs and a reason for every exclusion', () => {
  it('pending POD, late POD moved on, day 45 versus day 46, and already settled are each explained', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const ok = await issue(db, a, '2027-01-09'); await pod(db, a, ok.id, '2027-01-09', '2027-01-10');
      const open = await issue(db, a, '2027-01-09'); await recordDelivery(db, a.ines, open.id, { delivered_at: '2027-01-09T10:00' }, D_('2027-01-10'));
      const del = '2027-01-10';
      const d45 = await issue(db, a, '2027-01-09'); await pod(db, a, d45.id, del, addDays(del, 45));
      const d46 = await issue(db, a, '2027-01-09'); await pod(db, a, d46.id, del, addDays(del, 46));
      const jan = await previewSettlement(db, a.ines, V.roadFleet, '2027-01');
      expect(jan.lines.map((l: any) => l.lr_no)).toEqual([ok.lr_no]);
      const why = (id: string) => jan.excluded.find((x: any) => x.trip_id === id);
      expect(why(open.id)).toMatchObject({ code: 'pod_pending' });
      expect(why(d45.id)).toMatchObject({ code: 'moved_later' }); expect(why(d45.id)!.reason).toMatch(/Late POD.*eligible in 2027-02/);
      expect(why(d46.id)).toMatchObject({ code: 'forfeited' }); expect(why(d46.id)!.reason).toMatch(/Day-46 forfeiture.*46 days/);
      // day 45 qualifies and settles in the next month; day 46 never does
      const feb = await previewSettlement(db, a.ines, V.roadFleet, '2027-02');
      expect(feb.lines.map((l: any) => l.trip_id)).toEqual([d45.id]); expect(feb.excluded.map((x: any) => x.trip_id)).toContain(d46.id);
      // once settled, the LR shows where
      const st = await prep(db, a); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      const again = await previewSettlement(db, a.ines, V.roadFleet, '2027-01');
      expect(again.lines).toHaveLength(0); expect(again.excluded.find((x: any) => x.trip_id === ok.id)).toMatchObject({ code: 'already_settled' });
      expect(again.excluded.find((x: any) => x.trip_id === ok.id)!.reason).toContain(st.settlement_no);
    });
  });
});

describe('RECONUTR0001: the ₹7,000 advance and the ₹2,700 balance before other deductions', () => {
  it('prepares, freezes on approval, keeps beneficiary and GST-billing vendor apart, posts the ledger once and feeds margin', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a); const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.omar, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
      await setAdvancePayee(db, a.finch, adv.id, V.fixedFleet, 'Beneficiary chosen by Finance');
      const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b.id, 'verify');
      await recordPayment(db, a.finch, b.id, { vendorId: V.fixedFleet, utr: 'RECONUTR0001', paidOn: TODAY, amount: '7000' });
      await pod(db, a, t.id, '2027-01-21', '2027-01-22', '2027-01-23');
      const ex = await proposeAdjustment(db, a.ines, t.id, { category: 'detention', client_effect: 'charge', client_amount: '1000', vendor_effect: 'charge', vendor_amount: '300', reason: 'Wait', request_key: 'st-1' });
      await reviewAdjustment(db, a.finch, ex.id, 'approve', '', { basis: 'client_approval', ref: 'MAIL-9' });
      const dm = await proposeAdjustment(db, a.ines, t.id, { category: 'damage', client_effect: 'none', vendor_effect: 'recovery', vendor_amount: '500', reason: 'Damaged', evidence_ref: 'D-1', request_key: 'st-2' });
      await reviewAdjustment(db, a.finch, dm.id, 'approve');
      await payExtra(db, a.finch, ex.id, { amount: '100', channel: 'final_settlement', reference: 'UTR-X', request_key: 'st-pay' });
      const onb = await recordOnboardingAdvance(db, { ...a.finch, role: 'finance_executive' as const, employeeId: a.casey.employeeId, overrides: {} }, V.roadFleet, '1000', 'ONB-1');
      await expectAppError(prep(db, a, '2027-01', { onboarding_recovery: '500' }), 'validation'); // not recoverable until approved
      await decideOnboardingAdvance(db, a.finch, onb.id, 'approve');
      await expectAppError(prep(db, a, '2027-01', { onboarding_recovery: '1500' }), 'validation', /exceeds the outstanding onboarding/);
      const st = await prep(db, a, '2027-01', { onboarding_recovery: '500' });
      expect(st).toMatchObject({ vendor_id: V.roadFleet, beneficiary_id: V.fixedFleet, lr_count: 1, status: 'prepared' });
      // the same facts as the trip view: 10,000 + 300 - 500 - 7,000 - 100 = 2,700 before any other deduction
      const inputs = await tripSettlementInputs(db, a.finch, t.id);
      expect(inputs.expected_vendor_balance_inputs.balance_before_other_deductions_paise).toBe('270000');
      const s = await getSettlement(db, a.ines, st.id);
      expect(s.lines[0]).toMatchObject({ vendor_cost_paise: '1000000', extras_paise: '30000', recoveries_paise: '50000', advance_bank_paise: '700000', advance_diesel_paise: '0', extras_paid_paise: '10000' });
      expect(s.snapshot.lines[0].utrs).toEqual(['RECONUTR0001']);
      expect(s).toMatchObject({ gross_base_paise: '980000', balance_before_deductions_paise: '270000', tds_pct: '2.00', tds_paise: '19600', onboarding_recovery_paise: '50000', base_payable_paise: '200400', gst_pct: '18', gst_paise: '176400' });
      // maker-checker and the right role
      await expectAppError(approveSettlement(db, a.ines, st.id), 'forbidden');
      await expectAppError(prepareSettlement(db, a.north, { vendor_id: V.roadFleet, month: '2027-01' }), 'forbidden');
      const ap = await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      expect(ap).toMatchObject({ status: 'approved', beneficiary_id: V.fixedFleet, vendor_id: V.roadFleet, frozen_hash: st.calc_hash }); expect(String(ap.due_date).slice(0, 10)).toBe('2027-02-09');
      // duplicate approval, duplicate settlement and a second live line for the same LR are all refused
      await expectAppError(approveSettlement(db, a.casey, st.id), 'conflict', /already approved/);
      await expectAppError(prep(db, a), 'conflict', /No LR is eligible/);
      await db.query('savepoint sp');
      await expect(db.query(`insert into settlement_lrs (org_id, settlement_id, trip_id, billing_vendor_id, vendor_cost_paise, extras_paise, recoveries_paise, advance_bank_paise, advance_diesel_paise, extras_paid_paise) values ($1,$2,$3,$4,1,0,0,0,0,0)`, [FIX.orgA, st.id, t.id, V.roadFleet])).rejects.toThrow(/settlement_lrs_trip_uq/);
      await db.query('rollback to sp');
      // the approved calculation is frozen at the database
      await db.query('savepoint sp2');
      await expect(db.query('update vendor_settlements set base_payable_paise = 1 where id = $1', [st.id])).rejects.toThrow(/frozen/);
      await db.query('rollback to sp2');
      await expectAppError(cancelSettlement(db, a.finch, st.id, 'x'), 'conflict', /frozen/);
      // ledger posts once: cost, advance applied, TDS, onboarding recovery (extras were already posted when approved)
      const led = (await listLedger(db, 'vendor', V.roadFleet)).filter((l) => l.entry_type.startsWith('vendor_') && !['vendor_charge', 'vendor_recovery'].includes(l.entry_type));
      expect(led.map((l) => [l.entry_type, l.amount]).sort()).toEqual([['vendor_advance_applied', '-700000'], ['vendor_onboarding_recovery', '-50000'], ['vendor_settlement', '1000000'], ['vendor_tds', '-19600']]);
      const all = await listLedger(db, 'vendor', V.roadFleet);
      expect(all.reduce((x, l) => x + BigInt(l.amount), 0n)).toBe(200400n); // outstanding base amount, before GST
      // finalised vendor cost for margin: cost + extras - recoveries
      expect((await db.query('select vendor_cost_paise::text c, source from settlement_finalisations where trip_id=$1', [t.id])).rows).toEqual([{ c: '980000', source: 'phase4a' }]);
      expect((await db.query('select settlement_locked from pod_records where trip_id=$1', [t.id])).rows[0].settlement_locked).toBe(true);
    });
  });
});

describe('several LRs for one vendor, payments and the GST gate', () => {
  it('one settlement carries both LRs; the non-GST payment goes first; GST is refused until verified in GSTR-2B, then paid with its own UTR; holds and overdue', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t1 = await advanced(db, a, 'ONE00001'); await pod(db, a, t1.id, '2027-01-21', '2027-01-22');
      const t2 = await advanced(db, a, 'TWO00002'); await pod(db, a, t2.id, '2027-01-24', '2027-01-25');
      const st = await prep(db, a);
      expect(st.lr_count).toBe(2);
      expect(st).toMatchObject({ cost_paise: '2000000', advance_bank_paise: '1400000', gross_base_paise: '2000000', balance_before_deductions_paise: '600000', tds_paise: '40000', base_payable_paise: '560000', gst_paise: '360000' });
      await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      await expectAppError(recordBasePayment(db, a.ines, st.id, { utr: 'SETTLE00000001', paidOn: TODAY, amount: '5600' }), 'forbidden');
      await expectAppError(recordBasePayment(db, a.finch, st.id, { utr: 'SETTLE00000001', paidOn: TODAY, amount: '2000' }), 'validation', /full amount/);
      await expectAppError(recordBasePayment(db, a.finch, st.id, { utr: 'STLUTRONE00001', paidOn: TODAY, amount: '5600' }), 'conflict', /already recorded against another payment/);
      // GST blocked before verification, while the non-GST part can already be paid
      await expectAppError(recordGstPayment(db, a.finch, st.id, { utr: 'SETTLE00000002', paidOn: TODAY, amount: '3600' }), 'conflict', /GSTR-2B/);
      await placeHold(db, a.finch, st.id, 'Vendor invoice query');
      await expectAppError(recordBasePayment(db, a.finch, st.id, { utr: 'SETTLE00000001', paidOn: TODAY, amount: '5600' }), 'conflict', /on hold/);
      expect((await overdueVendorBalances(db, a.finch, '2027-03-01'))[0]).toMatchObject({ settlement_no: st.settlement_no, overdue_paise: '560000', on_hold: true, days_overdue: 20 });
      await releaseHold(db, a.finch, st.id);
      await recordBasePayment(db, a.finch, st.id, { utr: 'SETTLE00000001', paidOn: TODAY, amount: '5600' });
      await expectAppError(recordBasePayment(db, a.finch, st.id, { utr: 'SETTLE00000009', paidOn: TODAY, amount: '5600' }), 'conflict', /already recorded for this settlement/);
      let s = await getSettlement(db, a.finch, st.id);
      expect(s).toMatchObject({ payment_status: 'gst_awaiting_verification', base_outstanding_paise: '0', gst_outstanding_paise: '360000', gst_payable_now_paise: '0', payable_now_paise: '0' });
      expect(await overdueVendorBalances(db, a.finch, '2027-03-01')).toHaveLength(0); // unverified GST is not yet payable, so not overdue
      await expectAppError(verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-1', vendor_invoice_date: '2027-02-03', vendor_gstin: 'WRONG', gstr2b_period: '2027-02', gst_amount: '3600' }), 'validation', 'vendor_gstin');
      await expectAppError(verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-1', vendor_invoice_date: '2027-02-03', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: '3000' }), 'validation', 'gst_amount');
      await verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-1', vendor_invoice_date: '2027-02-03', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: '3600' });
      expect((await overdueVendorBalances(db, a.finch, '2027-03-01'))[0]).toMatchObject({ overdue_paise: '360000', on_hold: false }); // now payable and past due
      await recordGstPayment(db, a.finch, st.id, { utr: 'SETTLE00000002', paidOn: TODAY, amount: '3600' });
      s = await getSettlement(db, a.finch, st.id);
      expect(s).toMatchObject({ payment_status: 'paid', outstanding_paise: '0' }); expect(s.payments.map((p: any) => [p.leg, p.utr, p.beneficiary_id])).toEqual([['base', 'SETTLE00000001', V.roadFleet], ['gst', 'SETTLE00000002', V.roadFleet]]);
      expect((await listLedger(db, 'vendor', V.roadFleet)).reduce((x, l) => x + BigInt(l.amount), 0n)).toBe(0n); // base paid; GST posted and paid
    });
  });
  it('a changed input after preparation blocks approval; a cancelled draft frees its LRs; the vendor TDS rate must be in the Vendor Master', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await advanced(db, a, 'CHG00001'); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
      const st = await prep(db, a);
      const ex = await proposeAdjustment(db, a.ines, t.id, { category: 'detention', client_effect: 'charge', client_amount: '500', vendor_effect: 'charge', vendor_amount: '200', reason: 'Wait', request_key: 'st-chg' });
      await reviewAdjustment(db, a.finch, ex.id, 'approve', '', { basis: 'client_approval', ref: 'M-1' });
      await expectAppError(approveSettlement(db, a.finch, st.id), 'conflict', /Inputs changed/);
      await cancelSettlement(db, a.ines, st.id, 'Re-prepare with the new extra');
      const again = await prep(db, a); expect(again.cost_paise).toBe('1000000'); expect(again.extras_paise).toBe('20000');
      await cancelSettlement(db, a.finch, again.id, 'Test');
      await db.query('update vendors set tds_pct = null where id = $1', [V.roadFleet]);
      await expectAppError(prep(db, a), 'validation', /no TDS rate/);
    });
  });
  it('GST % must be configured for a GST-billing vendor; a scoped or non-grantee role cannot see settlements', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a, '');
      const t = await advanced(db, a, 'ACC00001'); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
      await expectAppError(prep(db, a), 'validation', /vendor GST %/);
      await expectAppError(previewSettlement(db, a.rohan, V.roadFleet, '2027-01'), 'forbidden');
      await expectAppError(previewSettlement(db, a.hari, V.roadFleet, '2027-01'), 'forbidden');
      await expectAppError(previewSettlement(db, a.north, V.roadFleet, '2027-01'), 'forbidden');
      expect((await previewSettlement(db, a.asha, V.roadFleet, '2027-01')).lines).toHaveLength(1);
    });
  });
});

describe('closed-month rollover', () => {
  it('a month closes only after it ends; a POD accepted afterwards (and an accepted unsettled LR) moves to the next open month; the closed month cannot be settled', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const early = await advanced(db, a, 'ROL00001'); await pod(db, a, early.id, '2027-01-21', '2027-01-22'); // accepted in January, still unsettled
      const late = await advanced(db, a, 'ROL00002'); await recordDelivery(db, a.ines, late.id, { delivered_at: '2027-01-28T10:00' }, D_('2027-01-30'));
      await recordPod(db, a.ines, late.id, { reference: 'P', physical_received_date: '2027-01-30' }, D_('2027-01-30'));
      await expectAppError(closeSettlementMonth(db, a.finch, '2027-01', D_('2027-01-31')), 'conflict', /after it has ended/);
      await expectAppError(closeSettlementMonth(db, a.ines, '2027-01', D_('2027-02-05')), 'forbidden');
      const c = await closeSettlementMonth(db, a.finch, '2027-01', D_('2027-02-05')); expect(c).toMatchObject({ moved: 1, next: '2027-02' });
      await expectAppError(closeSettlementMonth(db, a.finch, '2027-01', D_('2027-02-05')), 'conflict', /already closed/);
      // the POD was received on time in January but accepted after the close: eligible in February, rolled from January
      const r = await reviewPod(db, a.ines, late.id, 'accept', '', { acceptedDate: '2027-02-06' }, D_('2027-02-06'));
      expect(r).toMatchObject({ eligible_month: '2027-02', rolled_from_month: '2027-01', late: false });
      await invoiceLr(db, a, late.id, '2027-02-06');
      const jan = await previewSettlement(db, a.ines, V.roadFleet, '2027-01');
      expect(jan.month_closed).toBe(true); expect(jan.lines).toHaveLength(0);
      expect(jan.excluded.filter((x: any) => [early.id, late.id].includes(x.trip_id)).map((x: any) => x.code)).toEqual(['moved_later', 'moved_later']);
      expect(jan.excluded.find((x: any) => x.trip_id === late.id)!.reason).toMatch(/closed: moved to the next open month 2027-02/);
      await expectAppError(prep(db, a), 'conflict', /closed/);
      const feb = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-02' }, D_('2027-03-01'));
      expect(feb.lr_count).toBe(2); // both of this test's LRs; no fixture LR has an accepted POD
    });
  });
});
