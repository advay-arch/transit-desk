// The Approvals tab: every queue's query runs for every role, waiting items appear for whoever decides them, and the Administrator can
// finish every approval on work they did themselves (no role scope, maker-checker or limit stops them).
import { columnsFor } from '../src/lib/imports';
import { MASTERS } from '../src/lib/masters/registry';
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { loadActor, type Actor } from '../src/lib/access';
import { approvalQueues } from '../src/lib/approvals';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, listTrips, createMissingTrip, reviewMissingTrip } from '../src/lib/trips';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment } from '../src/lib/advances';
import { recordDelivery, recordPod, reviewPod, clearException, requestCorrection, decideCorrection } from '../src/lib/delivery';
import { proposeAdjustment, reviewAdjustment, approveExtra } from '../src/lib/adjustments';
import { createInvoice, approveInvoice, submitInvoice } from '../src/lib/invoices';
import { recordReceipt, requestReceiptReversal, decideReceiptReversal, proposeNote, reviewNote } from '../src/lib/collections';
import { proposeResolution, decideResolution } from '../src/lib/resolutions';
import { prepareSettlement, approveSettlement } from '../src/lib/settlements';
import { prepareBankBatch, approveBankBatch } from '../src/lib/bank';
import { submitDiesel, reviewDiesel } from '../src/lib/fuel';
import { requestEdit, decideEdit, allocateWork, closeAllocation } from '../src/lib/work';
import { previewImport, commitImport, rejectImport } from '../src/lib/imports';
import { FIX, inOrg, expectAppError } from './helpers';
import { D_, V, TODAY, EXTRA, actors, settings, issue, type A } from './settlement-helpers';

const E = FIX.emp;
const queue = async (db: Db, who: Actor, key: string) => (await approvalQueues(db, who)).find((q) => q.key === key)?.items ?? [];
const trip = (tag: string) => ({ hard_lr_ref: `AP-${tag}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA });

describe('approvals', () => {
  it('every queue runs for every role, including a client-limited and a region-limited person', async () => {
    await inOrg(FIX.orgA, async (db) => {
      for (const id of Object.values(E)) {
        const who = await loadActor(db, id).catch(() => null);
        if (!who || who.orgId !== FIX.orgA) continue;
        for (const q of await approvalQueues(db, who)) expect(q.items.every((i) => i.href.startsWith('/') && i.title && i.todo), `${who.role} ${q.key}`).toBe(true);
        for (const status of ['requisition_submitted', 'trip_submitted', 'missing_head_review', 'missing_finance_review']) await listTrips(db, who, { status, forMe: true });
      }
    });
  });

  it('the Administrator approves their own requisition, trip, over-limit advance, sheet and payment', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a: A = await actors(db); const me = a.asha; await settings(db, a);
      await db.query(`delete from reporting_managers where employee_id=$1`, [me.employeeId]);
      const t = await saveRequisition(db, me, trip('ADMIN'));
      await submitRequisition(db, me, t.id);
      expect((await listTrips(db, me, { status: 'requisition_submitted', forMe: true })).rows.map((r) => r.id)).toContain(t.id);
      await reviewRequisition(db, me, t.id, 'approve'); await submitTrip(db, me, t.id);
      const lr = await reviewTrip(db, me, t.id, 'approve'); expect(lr.status).toBe('issued');
      const adv = await saveAdvance(db, me, t.id, { cash_trf: '7000' });
      expect((await queue(db, me, 'adv-mine')).some((i) => i.title === lr.lr_no)).toBe(true);
      await submitAdvance(db, me, adv.id);
      await db.query(`update workflow_setting_revisions set values = jsonb_set(values, '{trip_limit}', '"100"') where setting_group='advance_policy'`);
      expect((await financeDecide(db, me, adv.id, 'accept')).status).toBe('approved'); // above the limit: no limit applies to the Administrator
      const b = await createBatch(db, me, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, me, b.id, 'verify');
      expect((await recordPayment(db, me, b.id, { vendorId: V.roadFleet, utr: 'ADMINUTR0001', paidOn: TODAY, amount: '7000' })).kind).toBe('bank');
      const miss = await createMissingTrip(db, me, trip('ADMIN-MISSING'), 'Truck left before the requisition was raised');
      expect((await reviewMissingTrip(db, me, miss.id, 'approve')).status).toBe('missing_finance_review');
      expect((await reviewMissingTrip(db, me, miss.id, 'approve')).status).toBe('issued'); // both stages of their own missing trip
    });
  });

  it('delivery, POD, correction, extra cost, invoice, note, reversal, write-off, settlement and bank batch: queued, then completed by the Administrator alone', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a: A = await actors(db); const me = a.asha; await settings(db, a);
      const t = await issue(db, a);
      await recordDelivery(db, me, t.id, { delivered_at: '2027-01-21T10:00', exception_kind: 'other', exception_note: 'Seal broken' }, D_('2027-01-22'));
      expect((await queue(db, me, 'trip-problem')).length).toBeGreaterThan(0);
      await clearException(db, me, t.id, 'Checked');
      await recordPod(db, me, t.id, { reference: 'AP-POD', physical_received_date: '2027-01-22' }, D_('2027-01-22'));
      expect((await queue(db, me, 'trip-pod')).some((i) => i.title === t.lr_no)).toBe(true);
      await reviewPod(db, me, t.id, 'accept', '', { acceptedDate: '2027-01-22' }, D_('2027-01-22'));
      const corr = await requestCorrection(db, me, t.id, 'delivery', { delivered_at: '2027-01-21T11:00' }, 'Wrong time', D_('2027-01-23'));
      expect((await queue(db, me, 'trip-correction')).length).toBeGreaterThan(0);
      await decideCorrection(db, me, corr.id, 'approve', '', D_('2027-01-23'));

      const x = await proposeAdjustment(db, me, t.id, { category: 'detention', client_effect: 'none', vendor_effect: 'charge', vendor_amount: '500', reason: 'Held at gate', evidence_ref: 'EV-1' });
      expect((await queue(db, me, 'money-adj')).length).toBeGreaterThan(0);
      await reviewAdjustment(db, me, x.id, 'approve', '', { basis: 'contract', ref: 'C-1' });
      expect((await queue(db, me, 'money-adj-admin')).length).toBeGreaterThan(0);
      await approveExtra(db, me, x.id, 'Company bears it');
      expect((await queue(db, me, 'money-adj-admin')).length).toBe(0);

      const adv = await saveAdvance(db, me, t.id, { cash_trf: '7000' }); await submitAdvance(db, me, adv.id); await financeDecide(db, me, adv.id, 'accept');
      const sh = await createBatch(db, me, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, me, sh.id, 'verify');
      await recordPayment(db, me, sh.id, { vendorId: V.roadFleet, utr: 'ADMINUTR0002', paidOn: TODAY, amount: '7000' });
      const inv = await createInvoice(db, me, { client_id: FIX.client.buildco, invoice_date: '2027-01-24', trip_ids: [t.id] }, D_('2027-01-24'));
      await approveInvoice(db, me, inv.id, D_('2027-01-24'));
      await submitInvoice(db, me, inv.id, { submitted_on: '2027-01-24', channel: 'hand' }, D_('2027-01-24'));
      const note = await proposeNote(db, me, { kind: 'credit', invoice_id: inv.id, amount: '10', note_date: '2027-01-25', reason: 'Rounding' }, D_('2027-01-25'));
      expect((await queue(db, me, 'money-note')).length).toBeGreaterThan(0);
      await reviewNote(db, me, note.id, 'approve', '', D_('2027-01-25'));
      const rcpt = await recordReceipt(db, me, { client_id: FIX.client.buildco, received_date: '2027-01-26', bank: '100', tds: '0', bank_ref: 'BR-AP', request_key: 'ap-receipt-1', allocations: [{ invoice_id: inv.id, bank: '100', tds: '0' }] } as never, D_('2027-01-26'));
      await requestReceiptReversal(db, me, rcpt.receipt.id, 'Wrong client');
      expect((await queue(db, me, 'money-reversal')).length).toBeGreaterThan(0);
      await decideReceiptReversal(db, me, rcpt.receipt.id, 'approve');
      const res = await proposeResolution(db, me, inv.id, { kind: 'write_off', amount: '5', reason: 'Small balance', evidence_ref: 'M-1' });
      expect((await queue(db, me, 'money-writeoff')).length).toBeGreaterThan(0);
      await decideResolution(db, me, res.id, 'approve', '');

      const st = await prepareSettlement(db, me, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01'));
      expect((await queue(db, me, 'money-settlement')).length).toBe(1);
      await approveSettlement(db, me, st.id, {}, D_('2027-02-02'));
      const batch = await prepareBankBatch(db, me, [`${st.id}:base`], D_('2027-02-03'));
      expect((await queue(db, me, 'money-bank')).length).toBe(1);
      expect((await queue(db, a.casey, 'money-bank')).length).toBe(1);
      await approveBankBatch(db, me, batch.id);
      expect((await queue(db, me, 'money-bank-file')).length).toBe(1);
    });
  });

  it('diesel price, edit request, task and upload: own items, decided by the Administrator; a rejected upload can never be applied', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a: A = await actors(db); const me = a.asha;
      const d = await submitDiesel(db, me, { rate_date: '2027-03-03', location: 'Testpur', state: 'Delhi', rate: '90.00' });
      expect((await reviewDiesel(db, me, d.id, 'approved')).review_status).toBe('approved');
      const er = await requestEdit(db, me, { targetType: 'vehicle', targetId: FIX.vehicle.v1, reason: 'Typo' });
      expect((await queue(db, me, 'team-edits')).some((i) => i.href.endsWith('#edit-requests'))).toBe(true);
      expect((await queue(db, a.hari, 'team-edits')).length).toBeGreaterThan(0);
      expect((await decideEdit(db, me, er.id, 'approved')).decision).toBe('approved');
      const w = await allocateWork(db, me, { itemType: 'pod', subjectType: 'trip', subjectId: FIX.trip.lrA, assigneeId: E.ines, approverId: me.employeeId });
      expect((await queue(db, me, 'team-tasks')).length).toBeGreaterThan(0);
      await expectAppError(closeAllocation(db, a.ines, w.id, 'done'), 'forbidden');
      await closeAllocation(db, me, w.id, 'done');
      await expectAppError(closeAllocation(db, me, w.id, 'done'), 'conflict');

      const head = columnsFor(MASTERS.client).map((c) => c.header);
      const row: Record<string, string> = { name: 'Approval Test Co', credit_days: '30', credit_start: 'invoice_submission', pod_mode: 'soft', revenue_mode: 'contract_rate', default_advance_pct: '70' };
      const csv = Buffer.from(`${head.join(',')}\n${head.map((h) => row[h] ?? '').join(',')}\n`);
      const p = await previewImport(db, a.ines, { master: 'client', filename: 'ap.csv', bytes: csv });
      await expectAppError(rejectImport(db, a.ines, p.batchId, 'no'), 'forbidden');
      await expectAppError(rejectImport(db, a.finch, p.batchId, ' '), 'validation');
      await rejectImport(db, me, p.batchId, 'Wrong sheet');
      await expectAppError(commitImport(db, me, p.batchId, { skipBad: true }), 'conflict', 'Wrong sheet');
    });
  });
});
