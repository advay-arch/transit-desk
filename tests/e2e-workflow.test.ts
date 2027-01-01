import { describe, expect, it } from 'vitest';
import { ABILITIES, SELECTABLE_ROLES, loadActor, type Actor, type Role } from '../src/lib/access';
import type { Db } from '../src/lib/db';
import {
  saveRequisition, submitRequisition, reviewRequisition,
  submitTrip, reviewTrip, getTrip, listTrips, closeTrip,
} from '../src/lib/trips';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment } from '../src/lib/advances';
import { recordDelivery, recordPod, reviewPod } from '../src/lib/delivery';
import { runReminderJob, myReminders } from '../src/lib/reminders';
import { createInvoice, rejectInvoice, approveInvoice, submitInvoice, recordClientDate } from '../src/lib/invoices';
import { recordReceipt, proposeNote, reviewNote } from '../src/lib/collections';
import { prepareSettlement, cancelSettlement, approveSettlement, recordBasePayment, verifyVendorGst, recordGstPayment } from '../src/lib/settlements';
import { saveAttachment } from '../src/lib/files';
import { FIX, inOrg, expectAppError } from './helpers';
import { settings } from './settlement-helpers';

const E = FIX.emp;
const D = (s: string) => new Date(`${s}T09:00:00+05:30`);
const rs = (paise: unknown) => (Number(paise) / 100).toFixed(2);
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const EXTRA = {
  consignee_address: '9 Synthetic Site Rd',
  goods_invoice_number: 'INV-E2E-1',
  goods_invoice_date: '2027-01-20',
  eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00',
};

async function actors(db: Db) {
  const a = (id: string) => loadActor(db, id);
  return {
    omar: await a(E.omar),
    north: await a(E.north),
    hari: await a(E.hari),
    finch: await a(E.finch),
    casey: await a(E.casey),
    ines: await a(E.ines),
    asha: await a(E.asha),
  };
}

/** Every switch on, as if the Administrator had ticked them all in Access Control Levels for a person of this job type. */
function withEverything(a: Awaited<ReturnType<typeof actors>>, role: Role) {
  const on = Object.fromEntries(Object.keys(ABILITIES).filter((k) => k !== 'employee.manage').map((k) => [k, true]));
  return Object.fromEntries(Object.entries(a).map(([n, x]) => [n, n === 'asha' ? x : ({ ...x, role, overrides: on, assignedClientIds: [], managerScopeType: 'all', managerScopeValue: null } satisfies Actor)])) as typeof a;
}

async function chain(db: Db, a: Awaited<ReturnType<typeof actors>>, defaults: boolean) {
      await settings(db, a as any);
      const hardRef = `E2E-${Date.now()}`;
      const baseInput = (over: Record<string, any> = {}) => ({
        hard_lr_ref: hardRef,
        client_id: FIX.client.buildco,
        vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1,
        driver_id: FIX.driver.d1,
        route_id: FIX.route.r1,
        origin_place_id: FIX.place.delhi,
        destination_place_id: FIX.place.jaipur,
        trip_date: '2027-01-20',
        consignee: 'BuildCo Site 1',
        tonnes: '10',
        transit_days: '2', extra: EXTRA,
        ...over,
      });

      // 1. Indent requisition + indent return loop -> approval into trip_draft
      const req = await saveRequisition(db, a.omar, baseInput());
      expect(req.status).toBe('draft');
      // delivery days are the requisitioner's to key in: without them it cannot go to review
      await saveRequisition(db, a.omar, baseInput({ transit_days: '' }), { id: req.id });
      await expect(submitRequisition(db, a.omar, req.id, D('2027-01-20'))).rejects.toMatchObject({ fields: { transit_days: expect.any(String) } });
      await saveRequisition(db, a.omar, baseInput(), { id: req.id });
      await submitRequisition(db, a.omar, req.id, D('2027-01-20'));
      await reviewRequisition(db, a.north, req.id, 'return', 'Confirm consignee name', D('2027-01-20'));
      expect((await getTrip(db, a.omar, req.id)).trip.status).toBe('requisition_returned');

      await saveRequisition(db, a.omar, baseInput({ consignee: 'BuildCo Site 2' }), { id: req.id });
      await submitRequisition(db, a.omar, req.id, D('2027-01-20'));
      const tripDraft = await reviewRequisition(db, a.north, req.id, 'approve', undefined, D('2027-01-20'));
      expect(tripDraft.status).toBe('trip_draft');

      // 2. Trip submission + trip return loop back to indent -> re-approval -> LR issued
      await submitTrip(db, a.omar, req.id, D('2027-01-20'));
      await reviewTrip(db, a.hari, req.id, 'return', { reason: 'Update consignee to Site 3', now: D('2027-01-20') });
      expect((await getTrip(db, a.omar, req.id)).trip.status).toBe('requisition_submitted'); // one step back: the Head returns to the Manager
      await reviewRequisition(db, a.north, req.id, 'return', 'Update consignee to Site 3', D('2027-01-20'));
      expect((await getTrip(db, a.omar, req.id)).trip.status).toBe('requisition_returned');

      await saveRequisition(db, a.omar, baseInput({ consignee: 'BuildCo Site 3' }), { id: req.id });
      await submitRequisition(db, a.omar, req.id, D('2027-01-20'));
      await reviewRequisition(db, a.north, req.id, 'approve', undefined, D('2027-01-20'));
      await submitTrip(db, a.omar, req.id, D('2027-01-20'));
      const issued = await reviewTrip(db, a.hari, req.id, 'approve', { now: D('2027-01-20') });
      expect(issued.id).toBe(req.id);
      expect(issued.status).toBe('issued');
      expect(issued.lr_no).toBeTruthy();
      expect(issued.trip_no).toBeTruthy();
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Request advance / dispatch');

      // 3. Advance request + return loop reopening Trip Approval on same LR -> re-confirm -> advance approval & payment
      const adv = await saveAdvance(db, a.omar, req.id, { cash_trf: '7000' }, { now: D('2027-01-20') });
      await submitAdvance(db, a.omar, adv.id);
      await financeDecide(db, a.finch, adv.id, 'return', 'Re-confirm trip after rate check');
      const reopened = await getTrip(db, a.hari, req.id);
      expect(reopened.trip.status).toBe('trip_submitted');
      expect(reopened.trip.lr_no).toBe(issued.lr_no);
      expect(reopened.next.label).toContain('Re-confirm');

      const reconfirmed = await reviewTrip(db, a.hari, req.id, 'approve', { now: D('2027-01-20') });
      expect(reconfirmed.status).toBe('issued');
      expect(reconfirmed.lr_no).toBe(issued.lr_no);

      const adv2 = await saveAdvance(db, a.omar, req.id, { cash_trf: '6000', bhatta: '1000' }, { now: D('2027-01-20') });
      expect(adv2.id).toBe(adv.id);
      await submitAdvance(db, a.omar, adv2.id);
      await financeDecide(db, a.finch, adv2.id, 'accept');
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Put the advance on a payment sheet');

      const batch = await createBatch(db, a.finch, { sheetDate: '2027-01-21', advanceIds: [adv.id] }, D('2027-01-21'));
      await verifyBatch(db, a.casey, batch.id, 'verify');
      await recordPayment(db, a.finch, batch.id, { vendorId: FIX.vendor.roadFleet, utr: `E2EADV${Date.now()}`.slice(0, 18), paidOn: '2027-01-21', amount: '7000' }, D('2027-01-21'));
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Record delivery and POD');

      // 4. Delivery + Missing POD reminder & 3-day escalation + POD reject/return loop -> POD acceptance
      await recordDelivery(db, a.ines, req.id, { delivered_at: '2027-01-22T08:00', outcome: 'delivered' }, D('2027-01-22'));
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Record or correct POD');

      if (defaults) {
      await runReminderJob(db, FIX.orgA, '2027-01-22');
      expect((await myReminders(db, a.ines, '2027-01-22')).some((r) => r.kind === 'pod_pending' && r.item_id === req.id && !r.escalation)).toBe(true);
      await runReminderJob(db, FIX.orgA, '2027-01-25');
      expect((await myReminders(db, a.hari, '2027-01-25')).some((r) => r.kind === 'pod_pending' && r.item_id === req.id && r.escalation)).toBe(true);
      }

      await saveAttachment(db, a.ines, { ownerType: 'trip', ownerId: req.id, kind: 'pod', filename: 'pod.pdf', bytes: PDF });
      await recordPod(db, a.ines, req.id, { reference: 'POD-E2E-1', physical_received_date: '2027-01-26', soft_copy: true }, D('2027-01-26'));
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Review POD');

      await reviewPod(db, a.ines, req.id, 'reject', 'Scan blurry', {}, D('2027-01-26'));
      await recordPod(db, a.ines, req.id, { reference: 'POD-E2E-2', physical_received_date: '2027-01-26', soft_copy: true }, D('2027-01-26'));
      await reviewPod(db, a.ines, req.id, 'accept', '', { acceptedDate: '2027-01-26' }, D('2027-01-26'));
      if (defaults) {
      await runReminderJob(db, FIX.orgA, '2027-01-26');
      expect((await myReminders(db, a.ines, '2027-01-26')).some((r) => r.kind === 'pod_pending' && r.item_id === req.id)).toBe(false);
      }
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Generate invoice');

      // 5. Invoice generation + reject loop -> approval -> receipt + credit note ledger posting
      const invBad = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-27', trip_ids: [req.id] }, D('2027-01-27'));
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Review invoice');
      await rejectInvoice(db, a.casey, invBad.id, 'Wrong invoice date');
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Generate invoice');

      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-28', trip_ids: [req.id] }, D('2027-01-28'));
      const approvedInv = await approveInvoice(db, a.casey, inv.id, D('2027-01-28'));
      await submitInvoice(db, a.ines, approvedInv.id, { submitted_on: '2027-01-28', channel: 'email', reference: 'E2E-M1' }, D('2027-01-28'));
      await recordClientDate(db, a.ines, approvedInv.id, '2027-01-29', undefined, D('2027-01-29'));
      const note = await proposeNote(db, a.ines, { invoice_id: approvedInv.id, kind: 'credit', note_date: '2027-01-29', amount: '100', reason: 'E2E rebate' }, D('2027-01-29'));
      await reviewNote(db, a.casey, note.id, 'approve', '', D('2027-01-29'));
      const payAmt = BigInt(approvedInv.gross_paise) - 10000n;
      await recordReceipt(db, a.finch, { client_id: FIX.client.buildco, received_date: '2027-01-30', bank: rs(payAmt), bank_ref: `E2ERCPT${Date.now()}`, request_key: `e2e-rcpt-${Date.now()}`, allocations: [{ invoice_id: approvedInv.id, bank: rs(payAmt) }] }, D('2027-01-30'));
      expect((await db.query(`select entry_type from ledger_entries where note_id=$1`, [note.id])).rows[0].entry_type).toBe('credit_note');
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Prepare the vendor F&F');

      // 6. Vendor settlement + cancellation loop -> approval (ledger posting) -> base & GST payments (ledger posting)
      const stCancel = await prepareSettlement(db, a.ines, { vendor_id: FIX.vendor.roadFleet, month: '2027-01' }, D('2027-02-01'));
      await cancelSettlement(db, a.ines, stCancel.id, 'Re-prepare settlement');
      const st = await prepareSettlement(db, a.ines, { vendor_id: FIX.vendor.roadFleet, month: '2027-01' }, D('2027-02-01'));
      await approveSettlement(db, a.finch, st.id, {}, D('2027-02-02'));
      const stlRow = (await db.query('select base_payable_paise, gst_paise from vendor_settlements where id=$1', [st.id])).rows[0];
      await recordBasePayment(db, a.finch, st.id, { utr: `E2EBAS${Date.now()}`.slice(0, 18), paidOn: '2027-02-03', amount: rs(stlRow.base_payable_paise) }, D('2027-02-03'));
      if (BigInt(stlRow.gst_paise) > 0n) {
        await verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-E2E', vendor_invoice_date: '2027-02-04', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: rs(stlRow.gst_paise) });
        await recordGstPayment(db, a.finch, st.id, { utr: `E2EGST${Date.now()}`.slice(0, 18), paidOn: '2027-02-04', amount: rs(stlRow.gst_paise) }, D('2027-02-04'));
      }
      const vendorLedger = (await db.query(`select entry_type from ledger_entries where settlement_id=$1`, [st.id])).rows.map((r) => r.entry_type);
      expect(vendorLedger).toEqual(expect.arrayContaining(['vendor_settlement', 'vendor_advance_applied', 'vendor_payment']));

      // 7. Trip closure + continuity check across getTrip & listTrips
      expect((await getTrip(db, a.finch, req.id)).next.label).toBe('Review trip closure');
      if (defaults) await expectAppError(closeTrip(db, a.omar, req.id), 'forbidden');
      await closeTrip(db, a.finch, req.id);
      const closedDetail = await getTrip(db, a.finch, req.id);
      const closedList = await listTrips(db, a.finch, { q: issued.lr_no });
      expect(closedDetail.trip.id).toBe(req.id);
      expect(closedDetail.trip.lr_no).toBe(issued.lr_no);
      expect(closedDetail.next.label).toBe('Trip closed');
      expect(closedList.rows.find((r) => r.id === req.id)?.next.label).toBe('Trip closed');
}

describe('end-to-end TripPe workflow continuity', () => {
  it('carries one trip record from indent requisition through rejection/return loops, LR, advance, POD & 3-day escalation, invoice, vendor payment, ledger posting and trip closure', async () => {
    await inOrg(FIX.orgA, async (db) => chain(db, await actors(db), true));
  });
  // Head-level review stays with the Operations Head (routing rule), so hari keeps that job in every run.
  it.each(SELECTABLE_ROLES)('what Access Control allows, a person can do: the whole chain run by %s with everything switched on', async (role) => {
    await inOrg(FIX.orgA, async (db) => { const a = await actors(db); await chain(db, { ...withEverything(a, role), hari: a.hari, north: withEverything(a, role).north }, false); });
  });
});
