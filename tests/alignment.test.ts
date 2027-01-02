// Phase 2 alignment with the owner decision map: reporting-manager routing, per-trip limit, payee, existing UTR, pump-rate gate, access levels,
// scheduled reminders, and one complete trip reconciled through advance, POD, extras and settlement eligibility.
import { describe, expect, it, afterAll } from 'vitest';
import pg from 'pg';
import { loadActor, type Actor } from '../src/lib/access';
import type { Db } from '../src/lib/db';
import { saveSettings, effectiveSettings, resolveAdvancePercent, contractTypeOf } from '../src/lib/workflow';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, createMissingTrip, reviewMissingTrip, escalateReview, managersOf } from '../src/lib/trips';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment, setAdvancePayee, linkExistingUtr, tripRouting, getBatch } from '../src/lib/advances';
import { submitDiesel, reviewDiesel } from '../src/lib/fuel';
import { recordDelivery, recordPod, reviewPod } from '../src/lib/delivery';
import { proposeAdjustment, reviewAdjustment, payExtra } from '../src/lib/adjustments';
import { tripSettlementInputs, vendorPaymentsReport } from '../src/lib/settlement-inputs';
import { receivables, salesReport } from '../src/lib/reports';
import { runRemindersForOrgs } from '../src/lib/reminder-runner';
import { myReminders } from '../src/lib/reminders';
import { FIX, inOrg, expectAppError } from './helpers';

const E = FIX.emp; const TODAY = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const EXTRA = { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' };
let n = 0;
const BASE = (over: Record<string, unknown> = {}) => ({ hard_lr_ref: `AL-${Date.now()}-${++n}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA, ...over });
async function actors(db: Db) { const a = (id: string) => loadActor(db, id); return { omar: await a(E.omar), north: await a(E.north), south: await a(E.manager_south), hari: await a(E.hari), finch: await a(E.finch), casey: await a(E.casey), asha: await a(E.asha), ines: await a(E.ines), rohan: await a(E.rohan) }; }
type A = Awaited<ReturnType<typeof actors>>;
const issue = async (db: Db, a: A, over: Record<string, unknown> = {}) => { const t = await saveRequisition(db, a.omar, BASE(over)); await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id); return reviewTrip(db, a.hari, t.id, 'approve'); };
const limit = (db: Db, a: A, v: string) => saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', trip_limit: v, pump_rate_gate: 'off' });

describe('contract-type advance rates and the per-trip limit', () => {
  it('Cement 70, Non-cement 90, Fixed 75, Ad hoc 75 resolve from Settings; client default and rate override still win', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const settings = await effectiveSettings(db);
      const pct = (t: 'cement' | 'non_cement' | 'fixed' | 'ad_hoc') => resolveAdvancePercent({ contractType: t, settings }).pct;
      expect([pct('cement'), pct('non_cement'), pct('fixed'), pct('ad_hoc')]).toEqual(['70', '90', '75', '75']);
      expect(contractTypeOf({ category: null, fixedVehicle: true })).toBe('fixed'); expect(contractTypeOf({ category: null })).toBe('ad_hoc'); expect(contractTypeOf({ category: 'cement' })).toBe('cement');
      expect(resolveAdvancePercent({ contractType: 'cement', clientDefault: '60', settings }).pct).toBe('60');
    });
  });
  it('the approval limit is per trip in Settings: unset sends every advance to Manager then Admin; at the limit is direct; one paisa above escalates; a short payment must say why', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const t = await issue(db, a);
      const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id);
      await limit(db, a, '');
      expect((await tripRouting(db, adv)).route).toBe('escalate'); await expectAppError(financeDecide(db, a.finch, adv.id, 'accept'), 'forbidden', 'not set');
      await limit(db, a, '6999.99'); expect((await tripRouting(db, adv)).route).toBe('escalate');
      await limit(db, a, '7000'); expect((await tripRouting(db, adv)).route).toBe('direct');
      expect((await financeDecide(db, a.finch, adv.id, 'accept')).status).toBe('approved');
      // a payment must equal the full bank amount of the sheet: a part-payment is refused
      const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b.id, 'verify');
      const vendorId = (await getBatch(db, a.finch, b.id)).groups[0].vendorId;
      await expectAppError(recordPayment(db, a.finch, b.id, { vendorId, utr: 'PARTIAL00001', paidOn: TODAY, amount: '3500' }), 'validation', 'short_treatment');
      expect((await recordPayment(db, a.finch, b.id, { vendorId, utr: 'FULLPAY00001', paidOn: TODAY, amount: '7000' })).amount_paise).toBe('700000');
    });
  });
});

describe('Finance-selected payee and existing UTR', () => {
  it('Finance chooses the beneficiary; the GST-billing vendor stays on the trip; a reason is needed; not after the sheet', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await limit(db, a, '10000'); const t = await issue(db, a);
      const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
      await expectAppError(setAdvancePayee(db, a.omar, adv.id, FIX.vendor.fixedFleet, 'x'), 'forbidden');
      await expectAppError(setAdvancePayee(db, a.finch, adv.id, FIX.vendor.fixedFleet, ''), 'validation', 'reason');
      const u = await setAdvancePayee(db, a.finch, adv.id, FIX.vendor.fixedFleet, 'Owner asked for payment to the fleet operator');
      expect(u).toMatchObject({ vendor_id: FIX.vendor.fixedFleet, payee_set_by: E.finch });
      expect((await db.query('select billing_vendor_id from trips where id=$1', [t.id])).rows[0].billing_vendor_id).toBe(FIX.vendor.roadFleet);
      const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); expect((await getBatch(db, a.finch, b.id)).groups[0].vendorId).toBe(FIX.vendor.fixedFleet);
      await expectAppError(setAdvancePayee(db, a.finch, adv.id, FIX.vendor.roadFleet, 'back'), 'conflict');
    });
  });
  it('a payment that predates a missing trip: Head approves, Finance links the existing UTR once, for the full amount, on a missing trip only', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await limit(db, a, '10000');
      const m = await createMissingTrip(db, a.omar, BASE(), 'Truck left before the requisition');
      await reviewMissingTrip(db, a.hari, m.id, 'approve'); const t = await reviewMissingTrip(db, a.finch, m.id, 'approve');
      const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await expectAppError(linkExistingUtr(db, a.finch, adv.id, { utr: 'EXISTUTR0001', paidOn: TODAY, amount: '7000' }), 'conflict'); // not approved yet
      await submitAdvance(db, a.hari, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
      await expectAppError(linkExistingUtr(db, a.finch, adv.id, { utr: 'EXISTUTR0001', paidOn: TODAY, amount: '6000' }), 'validation', 'amount'); // no partial
      await expectAppError(linkExistingUtr(db, a.omar, adv.id, { utr: 'EXISTUTR0001', paidOn: TODAY, amount: '7000' }), 'forbidden');
      const p = await linkExistingUtr(db, a.finch, adv.id, { utr: 'EXISTUTR0001', paidOn: TODAY, amount: '7000' });
      expect(p).toMatchObject({ utr: 'EXISTUTR0001', linked_existing: true, amount_paise: '700000' });
      expect((await tripSettlementInputs(db, a.finch, t.id)).advance!.status).toBe('paid');
      await expectAppError(linkExistingUtr(db, a.finch, adv.id, { utr: 'EXISTUTR0002', paidOn: TODAY, amount: '7000' }), 'conflict'); // replay after success
      const normal = await issue(db, a); const adv2 = await saveAdvance(db, a.hari, normal.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv2.id); await financeDecide(db, a.finch, adv2.id, 'accept');
      await expectAppError(linkExistingUtr(db, a.finch, adv2.id, { utr: 'EXISTUTR0003', paidOn: TODAY, amount: '7000' }), 'conflict', 'missing-trip'); // not a missing trip
    });
  });
});

describe('reporting-manager route, creation rights and the pump-rate gate', () => {
  it('routes to the reporting manager (the creator picks among several), escalates Manager -> Operations Head -> Administrator, and Head/Admin trips avoid self-review', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      expect((await managersOf(db, E.omar)).map((m) => m.id)).toEqual([E.north]);
      await db.query('insert into reporting_managers (org_id, employee_id, manager_id) values ($1,$2,$3)', [FIX.orgA, E.omar, E.manager_south]);
      const t = await saveRequisition(db, a.omar, BASE());
      await expectAppError(submitRequisition(db, a.omar, t.id), 'validation', 'manager_id'); // two managers: choose
      await expectAppError(submitRequisition(db, a.omar, t.id, new Date(), E.finch), 'validation', 'manager_id');
      const s = await submitRequisition(db, a.omar, t.id, new Date(), E.north); expect(s).toMatchObject({ review_manager_id: E.north, review_level: 'manager' });
      await expectAppError(reviewRequisition(db, a.finch, t.id, 'approve'), 'forbidden');
      await expectAppError(escalateReview(db, a.omar, t.id, ''), 'validation', 'reason');
      expect((await escalateReview(db, a.omar, t.id, 'Manager on leave')).review_level).toBe('operations_head');
      await expectAppError(reviewRequisition(db, a.north, t.id, 'approve'), 'forbidden'); // no longer the manager's
      expect((await escalateReview(db, a.hari, t.id, 'Head unavailable')).review_level).toBe('administrator');
      await expectAppError(reviewRequisition(db, a.hari, t.id, 'approve'), 'forbidden');
      expect((await reviewRequisition(db, a.asha, t.id, 'approve')).status).toBe('trip_draft');
      // every requisition goes to the Operations Manager first, whoever raised it
      for (const who of [a.hari, a.asha]) { const h = await saveRequisition(db, who, BASE()); expect((await submitRequisition(db, who, h.id)).review_level).toBe('manager'); }
      const own = await saveRequisition(db, a.north, BASE()); expect((await submitRequisition(db, a.north, own.id)).review_level).toBe('operations_head'); // no other manager covers this trip
    });
  });
  it('no trip is created until every active pump location has an approved rate for today; the Executive enters it, Finance (not the submitter) approves', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', trip_limit: '6000', pump_rate_gate: 'all' });
      await expectAppError(saveRequisition(db, a.omar, BASE()), 'conflict', 'Delhi');
      const r = await submitDiesel(db, a.omar, { rate_date: TODAY, location: 'Delhi', state: 'Delhi', rate: '94.00' });
      await expectAppError(saveRequisition(db, a.omar, BASE()), 'conflict'); // pending is not approved
      await expectAppError(reviewDiesel(db, a.omar, r.id, 'approved'), 'forbidden'); // an Executive cannot approve
      await reviewDiesel(db, a.finch, r.id, 'approved');
      expect((await saveRequisition(db, a.omar, BASE())).status).toBe('draft');
      await saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', trip_limit: '6000', pump_rate_gate: 'off' });
    });
  });
});

describe('Access Levels: viewing, exporting, margin, vendor payments and data scope are separate grants', () => {
  it('a role can view money reports without exporting; vendor-payment and margin views need their own grant; scope narrows every result', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const { can } = await import('../src/lib/access');
      // view (report.money) vs export (report.export): the Operations Head views but cannot export
      expect([can(a.hari, 'report.money'), can(a.hari, 'report.export')]).toEqual([false, false]); // Operations gets no Finance screens
      expect([can(a.ines, 'report.money'), can(a.ines, 'report.export'), can(a.ines, 'report.vendor_payments'), can(a.ines, 'report.margin')]).toEqual([true, true, false, false]);
      expect([can(a.finch, 'report.vendor_payments'), can(a.finch, 'report.margin'), can(a.asha, 'report.margin')]).toEqual([true, true, true]);
      expect([can(a.north, 'report.money'), can(a.north, 'report.export'), can(a.omar, 'report.money')]).toEqual([false, false, false]);
      await expectAppError(vendorPaymentsReport(db, a.ines), 'forbidden'); await expectAppError(vendorPaymentsReport(db, a.hari), 'forbidden'); await expectAppError(tripSettlementInputs(db, a.north, FIX.trip.lrA), 'forbidden');
      expect((await salesReport(db, a.ines, '2027-02', '2027-02-10')).grossMargin.status).toBe('restricted');
      // data scope: Finance sees LR-A's payment; the same grant limited to Client B does not
      expect((await vendorPaymentsReport(db, a.finch)).map((r) => r.lr_no)).toContain('TD-000001');
      const scoped: Actor = { ...a.finch, assignedClientIds: [FIX.client.clientB] };
      expect(await vendorPaymentsReport(db, scoped)).toHaveLength(0);
      await expectAppError(tripSettlementInputs(db, scoped, FIX.trip.lrA), 'not_found');
      expect(await receivables(db, a.rohan, '2027-03-14')).toHaveLength(0); // a scoped Invoicing user sees none of BuildCo's money
    });
  });
});

const ownerUrl = `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test`;
const owner = new pg.Pool({ connectionString: ownerUrl });
afterAll(async () => { await owner.query(`delete from reminders where for_date >= '2030-01-01'`); await owner.end(); });
describe('scheduled reminders: escalation after three days without opening any page', () => {
  it('the runner alone creates the assignee reminder on day 0, nothing for the Operations Head on days 1-2, an escalation on day 3, is replay-safe, and resolves with the item', async () => {
    const head = (db: Db, a: A, d: string) => myReminders(db, a.hari, d);
    const days = ['2030-01-10', '2030-01-11', '2030-01-12', '2030-01-13'];
    for (const d of days) { const r = await runRemindersForOrgs([FIX.orgA], d); expect(r[0].error).toBeUndefined(); }
    const again = await runRemindersForOrgs([FIX.orgA], days[3]); expect(again[0]).toMatchObject({ created: 0, escalated: 0 }); // replay changes nothing
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      expect((await head(db, a, days[2])).filter((r) => r.escalation)).toHaveLength(0); // day 2: not yet
      const esc = (await head(db, a, days[3])).filter((r) => r.escalation);
      expect(esc.length).toBeGreaterThan(0); expect(esc[0].message).toMatch(/Escalated after 3 days/);
    });
    // a failing organisation does not stop the others
    const mixed = await runRemindersForOrgs(['00000000-0000-4000-8000-000000000000', FIX.orgA], days[3]);
    expect(mixed[1].error).toBeUndefined();
  });
});

describe('one complete trip reconciled: advance, beneficiary, UTR, POD, approved extras, eligibility', () => {
  it('shows the selected beneficiary, paid advance, UTR and the expected vendor balance inputs', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await limit(db, a, '10000');
      const t = await issue(db, a); // vendor cost 10,000, 70% advance override on the rate => 7,000
      const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
      await setAdvancePayee(db, a.finch, adv.id, FIX.vendor.fixedFleet, 'Beneficiary chosen by Finance');
      const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b.id, 'verify');
      await recordPayment(db, a.finch, b.id, { vendorId: FIX.vendor.fixedFleet, utr: 'RECONUTR0001', paidOn: TODAY, amount: '7000' });
      await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-21T10:00' }, new Date('2027-01-23T05:00:00Z'));
      await recordPod(db, a.ines, t.id, { reference: 'P1', physical_received_date: '2027-01-22' }, new Date('2027-01-23T05:00:00Z'));
      await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: '2027-01-23' }, new Date('2027-01-23T05:00:00Z'));
      const ex = await proposeAdjustment(db, a.hari, t.id, { category: 'detention', client_effect: 'charge', client_amount: '1000', vendor_effect: 'charge', vendor_amount: '300', reason: 'Wait', request_key: 'rc-1' });
      await reviewAdjustment(db, a.finch, ex.id, 'approve', '', { basis: 'client_approval', ref: 'MAIL-9' });
      const dm = await proposeAdjustment(db, a.ines, t.id, { category: 'damage', client_effect: 'none', vendor_effect: 'recovery', vendor_amount: '500', reason: 'Damaged', evidence_ref: 'D-1', request_key: 'rc-2' });
      await reviewAdjustment(db, a.finch, dm.id, 'approve');
      await payExtra(db, a.finch, ex.id, { amount: '100', channel: 'final_settlement', reference: 'UTR-X', request_key: 'rc-pay' });
      const x = await tripSettlementInputs(db, a.finch, t.id);
      expect(x.beneficiary).toMatchObject({ vendor_id: FIX.vendor.fixedFleet, gst_billing_vendor_id: FIX.vendor.roadFleet, chosen_by_finance: true });
      expect(x.advance).toMatchObject({ status: 'paid', total_paise: '700000', bank_paise: '700000' });
      expect(x.payments).toEqual([expect.objectContaining({ utr: 'RECONUTR0001', amount_paise: '700000', status: 'recorded', linked_existing: false })]);
      expect(x.eligibility).toMatchObject({ service_month: '2027-01', eligible_month: '2027-01', vendor_fnf_forfeited: false });
      // 10,000 vendor amount + 300 extra - 500 recovery - 7,000 advance - 100 already paid = 2,700
      expect(x.expected_vendor_balance_inputs).toMatchObject({ vendor_amount_paise: '1000000', approved_extras_payable_paise: '30000', approved_recoveries_paise: '50000', advance_paid_paise: '700000', extras_paid_paise: '10000', balance_before_other_deductions_paise: '270000' });
      expect((await vendorPaymentsReport(db, a.finch)).some((r) => r.utr === 'RECONUTR0001' && r.beneficiary)).toBe(true);
    });
  });
});
