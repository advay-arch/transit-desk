import { describe, expect, it, afterAll } from 'vitest';
import pg from 'pg';
import ExcelJS from 'exceljs';
import { loadActor, type Actor } from '../src/lib/access';
import type { Db } from '../src/lib/db';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, getTrip, confirmZeroAdvance } from '../src/lib/trips';
import { createBatch, verifyBatch, recordPayment } from '../src/lib/advances';
import { saveAttachment } from '../src/lib/files';
import { recordDelivery, recordPod, reviewPod, getDelivery, resolvePodPolicy, requestCorrection, decideCorrection, eligibilityHandoff, clearException, addDays } from '../src/lib/delivery';
import { proposeAdjustment, reviewAdjustment, resubmitAdjustment, reconcileAdjustment, listAdjustments } from '../src/lib/adjustments';
import { createInvoice, approveInvoice, rejectInvoice, submitInvoice, recordClientDate, invoiceBalance, eligibleLrs, taxOn, MAX_LRS, listInvoices } from '../src/lib/invoices';
import { recordReceipt, requestReceiptReversal, decideReceiptReversal, bankMatchingFeed, proposeNote, reviewNote, postAdjustmentCredit } from '../src/lib/collections';
import { runReminderJob, myReminders } from '../src/lib/reminders';
import { approveExtra, payExtra } from '../src/lib/adjustments';
import { queueRows, summarize, bandOf, ageBucket, receivables, partyAgeing, salesReport } from '../src/lib/reports';
import { buildWorkbook, safeText } from '../src/lib/xl';
import { recoveryInfo } from '../src/lib/advances';
import { listReadings } from '../src/lib/readings';
import { FIX, inOrg, expectAppError } from './helpers';

const E = FIX.emp; const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\n%%EOF pod\n');
const D_ = (d: string, t = '05:00') => new Date(`${d}T${t}:00Z`);
const NOW = D_('2027-03-01');
async function actors(db: Db) {
  const a = (id: string) => loadActor(db, id);
  return { omar: await a(E.omar), hari: await a(E.hari), finch: await a(E.finch), casey: await a(E.casey), asha: await a(E.asha), ines: await a(E.ines), rohan: await a(E.rohan), north: await a(E.north), south: await a(E.manager_south) };
}
type A = Awaited<ReturnType<typeof actors>>;
const proof = (db: Db, who: Actor, tripId: string, n = 'pod.pdf') => saveAttachment(db, who, { ownerType: 'trip', ownerId: tripId, kind: 'pod', filename: n, bytes: PDF });
/** Accept a hard POD for a fixture LR: physical receipt on `on`, accepted the same day. */
const acceptHard = async (db: Db, a: A, id: string, on: string) => { await recordPod(db, a.ines, id, { reference: `POD-${id.slice(-2)}`, physical_received_date: on }, D_(on)); return reviewPod(db, a.ines, id, 'accept', '', { acceptedDate: on }, D_(on)); };
const adjProof = (k: string) => ({ request_key: k });
let seq = 0;
const EXTRA = { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' };
/** A fresh issued BuildCo LR through the real approval path. */
async function freshIssued(db: Db, a: A, tripDate = '2027-01-20') {
  const t = await saveRequisition(db, a.omar, { hard_lr_ref: `P3-${Date.now()}-${++seq}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: tripDate, consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA });
  await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id); return reviewTrip(db, a.hari, t.id, 'approve');
}

/** The fixture's LR-B advance is accepted but unpaid, and Client B's LR has none: pay the first and have Finance confirm the second, so both can be invoiced. */
async function clearFixtureAdvances(db: Db, a: A) {
  const advB = (await db.query('select id from advances where trip_id=$1 and status <> $2', [FIX.trip.lrB, 'paid'])).rows[0];
  if (advB) { const sh = await createBatch(db, a.finch, { sheetDate: '2027-02-05', advanceIds: [advB.id] }, D_('2027-02-05')); await verifyBatch(db, a.casey, sh.id, 'verify'); await recordPayment(db, a.finch, sh.id, { vendorId: FIX.vendor.roadFleet, utr: `P3CLR${Date.now()}`, paidOn: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10), amount: '5400.00' }, new Date()); }
  if (!(await db.query('select 1 from advances where trip_id=$1', [FIX.trip.clientB])).rowCount) await confirmZeroAdvance(db, a.finch, FIX.trip.clientB, 'No advance on this synthetic LR');
}

describe('delivery and POD', () => {
  it('Hard POD and carry-forward: delivered 1 Feb + 3 days = due 4 Feb; soft proof on 3 Feb stays insufficient; physical receipt 8 Feb is late and moves the LR to February', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const lr = FIX.trip.lrA;
      const g = await getDelivery(db, a.hari, lr);
      expect(g.delivery!.delivery_date).toBe('2027-02-01'); expect(g.pod!.due_date).toBe('2027-02-04'); expect(g.pod!.mode).toBe('hard');
      expect(g.pod!.base_source).toBe('delivery'); expect(g.deliveryTatDays).toBe(3); expect(g.commitmentDays).toBe(2); expect(g.lateVsCommitment).toBe(true); // delivery TAT shown apart from POD TAT
      await expectAppError(recordPod(db, a.ines, lr, { reference: 'X', received_date: '2027-02-03', soft_copy: true }, D_('2027-02-03')), 'validation', 'soft_copy'); // ticked without an upload
      await proof(db, a.ines, lr);
      const soft = await recordPod(db, a.ines, lr, { reference: 'POD-A-SOFT', received_date: '2027-02-03', soft_copy: true }, D_('2027-02-03'));
      expect(soft.status).toBe('insufficient');
      await expectAppError(reviewPod(db, a.ines, lr, 'accept', '', {}, D_('2027-02-03')), 'conflict'); // soft alone cannot be accepted for a hard client
      const hard = await recordPod(db, a.ines, lr, { reference: 'POD-A-HARD', received_date: '2027-02-03', soft_copy: true, physical_received_date: '2027-02-08' }, D_('2027-02-08'));
      expect(hard.status).toBe('submitted'); expect(hard.physical_verifier).toBe(E.ines);
      await expectAppError(reviewPod(db, a.omar, lr, 'accept', '', {}, D_('2027-02-08')), 'forbidden'); // Operations has no POD authority
      const done = await reviewPod(db, a.ines, lr, 'accept', '', { acceptedDate: '2027-02-08' }, D_('2027-02-08'));
      expect(done).toMatchObject({ status: 'accepted', late: true, service_month: '2027-01', eligible_month: '2027-02', qualifying_received_date: '2027-02-08', accepted_date: '2027-02-08' });
      expect((await eligibilityHandoff(db, a.hari, '2027-02')).map((r) => r.lr_no)).toContain('TD-000001');
      expect((await getDelivery(db, a.hari, lr)).events.map((e) => e.kind)).toEqual(expect.arrayContaining(['delivery_recorded', 'pod_recorded', 'pod_accepted']));
    });
  });
  it('boundaries: on the due date is on time; one day later is late; received and accepted dates are kept apart; a month-end receipt is February or March by receipt', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t1 = await freshIssued(db, a, '2027-01-29'); await recordDelivery(db, a.ines, t1.id, { delivered_at: '2027-01-30T10:00' }, D_('2027-02-10')); // due 2 Feb
      const on = await acceptHard(db, a, t1.id, '2027-02-02'); expect(on).toMatchObject({ late: false, eligible_month: '2027-01' });
      const t2 = await freshIssued(db, a, '2027-01-29'); await recordDelivery(db, a.ines, t2.id, { delivered_at: '2027-01-30T10:00' }, D_('2027-02-10'));
      expect(await acceptHard(db, a, t2.id, '2027-02-03')).toMatchObject({ late: true, eligible_month: '2027-02' });
      const t3 = await freshIssued(db, a); await recordDelivery(db, a.ines, t3.id, { delivered_at: '2027-02-26T10:00' }, D_('2027-03-10')); // due 1 Mar
      await recordPod(db, a.ines, t3.id, { reference: 'EOM', physical_received_date: '2027-02-28' }, D_('2027-02-28'));
      const r3 = await reviewPod(db, a.ines, t3.id, 'accept', '', { acceptedDate: '2027-03-02' }, D_('2027-03-02')); // received 28 Feb (on time), accepted 2 Mar
      expect(r3).toMatchObject({ late: false, eligible_month: '2027-01', accepted_date: '2027-03-02', qualifying_received_date: '2027-02-28' });
      expect((await eligibilityHandoff(db, a.hari)).find((r) => r.trip_id === t3.id)!.date_difference).toBe(true); // received and accepted in different months is surfaced
      await expectAppError(reviewPod(db, a.ines, t3.id, 'accept', '', {}, D_('2027-03-02')), 'conflict');
    });
  });
  it('Soft POD: Client B is accepted with reference, date and proof; no upload stays pending; policy and fallback are visible', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const id = FIX.trip.clientB;
      expect((await getDelivery(db, a.hari, id)).pod).toMatchObject({ mode: 'soft', tat_days: 7, due_date: '2027-02-09', status: 'missing' });
      expect((await recordPod(db, a.ines, id, { reference: 'POD-CB-1', received_date: '2027-02-05' }, D_('2027-02-05'))).status).toBe('missing'); // no upload, nothing ticked
      await proof(db, a.ines, id);
      expect((await recordPod(db, a.ines, id, { reference: 'POD-CB-1', received_date: '2027-02-05', soft_copy: true }, D_('2027-02-05'))).status).toBe('submitted');
      const acc = await reviewPod(db, a.ines, id, 'accept', '', { acceptedDate: '2027-02-09' }, D_('2027-02-09'));
      expect(acc).toMatchObject({ status: 'accepted', received_date: '2027-02-05', accepted_date: '2027-02-09', late: false, eligible_month: '2027-01' });
      // a trip with no delivery falls back to the trip date, visibly
      const t = await freshIssued(db, a); const g = await getDelivery(db, a.hari, t.id); expect(g.delivery).toBeNull();
      await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-21T10:00' }, D_('2027-02-01'));
      const pol = await resolvePodPolicy(db, t); expect(pol).toMatchObject({ mode: 'hard', tat: 3, source: 'client' });
    });
  });
  it('POD turnaround defaults to 7 days; delivery validation and exceptions', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const t = await freshIssued(db, a);
      await db.query('update clients set pod_days=null where id=$1', [FIX.client.buildco]); await db.query('update routes set pod_days=null where id=$1', [FIX.route.r1]);
      await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-21T10:00' }, D_('2027-02-01'));
      const pod = (await getDelivery(db, a.hari, t.id)).pod!; expect(pod).toMatchObject({ tat_days: 7, tat_source: 'default' }); // client and route have none: the fixture default (7) applies
      await db.query('update workflow_setting_revisions set values = values || \'{"default_pod_days": null}\'::jsonb where setting_group=$1', ['pod_invoicing']);
      const t2 = await freshIssued(db, a); await recordDelivery(db, a.ines, t2.id, { delivered_at: '2027-01-21T10:00' }, D_('2027-02-01'));
      expect((await getDelivery(db, a.hari, t2.id)).pod).toMatchObject({ tat_days: 7, tat_source: 'default' }); // a saved blank still means 7
      // validation near the field
      const t3 = await freshIssued(db, a);
      await expectAppError(recordDelivery(db, a.ines, t3.id, { delivered_at: '2027-01-01T10:00' }, D_('2027-02-01')), 'validation', 'delivered_at');
      await expectAppError(recordDelivery(db, a.ines, t3.id, { delivered_at: '2099-01-01T10:00' }, D_('2027-02-01')), 'validation', 'delivered_at');
      await expectAppError(recordDelivery(db, a.ines, t3.id, { delivered_at: '2027-01-21T10:00', outcome: 'partial' }, D_('2027-02-01')), 'validation', 'exception_note');
      await recordDelivery(db, a.ines, t3.id, { delivered_at: '2027-01-21T10:00', outcome: 'partial', delivered_tonnes: '8', exception_note: '2 bags short' }, D_('2027-02-01'));
      await expectAppError(recordDelivery(db, a.ines, t3.id, { delivered_at: '2027-01-22T10:00' }, D_('2027-02-01')), 'conflict');
      await expectAppError(clearException(db, a.casey, t3.id, 'fine'), 'forbidden'); // ability
      await clearException(db, a.asha, t3.id, 'Shortage agreed with consignee');
    });
  });
  it('restricted corrections: requested by one person, decided by another; blocked once invoiced', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const lr = FIX.trip.lrB;
      const c = await requestCorrection(db, a.ines, lr, 'delivery', { delivered_at: '2027-02-01T18:00' }, 'Driver confirmed the earlier day', D_('2027-02-10'));
      await expectAppError(requestCorrection(db, a.ines, lr, 'delivery', { delivered_at: '' }, 'x', D_('2027-02-10')), 'validation'); // never a time nobody could approve
      await expectAppError(decideCorrection(db, a.ines, c.id, 'approve', '', D_('2027-02-10')), 'forbidden');
      await decideCorrection(db, a.finch, c.id, 'approve', '', D_('2027-02-10'));
      expect((await getDelivery(db, a.hari, lr)).delivery!).toMatchObject({ delivery_date: '2027-02-01', revision: 2 });
      expect((await getDelivery(db, a.hari, lr)).pod!.due_date).toBe('2027-02-04');
      await expectAppError(requestCorrection(db, a.ines, lr, 'pod', {}, 'x'), 'conflict'); // not accepted yet
      await acceptHard(db, a, lr, '2027-02-04');
      const c2 = await requestCorrection(db, a.ines, lr, 'pod', {}, 'Wrong reference captured');
      await decideCorrection(db, a.finch, c2.id, 'approve', 'ok', D_('2027-02-05'));
      expect((await getDelivery(db, a.hari, lr)).pod!.status).toBe('submitted'); // reopened, history kept
      expect((await getDelivery(db, a.hari, lr)).events.filter((e) => e.kind.includes('correction')).length).toBe(4);
    });
  });
});

describe('post-delivery adjustments', () => {
  it('LR-A: ₹500 unloading is not counted twice; ₹1,000 client + ₹300 vendor and a damage case (₹500 vendor recovery, separate ₹500 client credit) stay separate', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const lr = FIX.trip.lrA;
      await expectAppError(proposeAdjustment(db, a.ines, lr, { category: 'unloading', client_effect: 'charge', client_amount: '500', reason: 'again', ...adjProof('k0') }), 'validation', 'category');
      const extra = await proposeAdjustment(db, a.hari, lr, { category: 'detention', client_effect: 'charge', client_amount: '1000', vendor_effect: 'charge', vendor_amount: '300', payer: 'company', liable: 'client', reason: 'Detention', ...adjProof('k1') });
      expect((await proposeAdjustment(db, a.hari, lr, { category: 'detention', client_effect: 'charge', client_amount: '1000', vendor_effect: 'charge', vendor_amount: '300', reason: 'Detention', request_key: 'k1' })).id).toBe(extra.id); // retry: same record
      await expectAppError(reviewAdjustment(db, a.omar, extra.id, 'approve'), 'forbidden'); // only Finance/Administrator
      const ok = await reviewAdjustment(db, a.finch, extra.id, 'approve', '', { basis: 'client_approval', ref: 'MAIL-1' }); expect(ok).toMatchObject({ status: 'approved', approved_paise: '100000' });
      await expectAppError(reviewAdjustment(db, a.finch, extra.id, 'reject', 'late'), 'conflict');
      await expectAppError(reviewAdjustment(db, a.finch, (await proposeAdjustment(db, a.ines, lr, { category: 'detention', client_effect: 'charge', client_amount: '10', reason: 'x', request_key: 'k-nb' })).id, 'approve'), 'validation'); // a charge needs a contract/client-approval basis
      const dmgIn = { category: 'damage', client_effect: 'credit', client_amount: '500', vendor_effect: 'recovery', vendor_amount: '500', payer: 'vendor', liable: 'vendor', reason: 'Damaged bags', evidence_ref: 'DMG-1', request_key: 'k2' };
      await expectAppError(proposeAdjustment(db, a.ines, lr, { ...dmgIn, evidence_ref: '', request_key: 'k2b' }), 'validation', 'evidence_ref');
      const dmg = await proposeAdjustment(db, a.ines, lr, dmgIn);
      const ret = await reviewAdjustment(db, a.finch, dmg.id, 'return', 'Add the claim number'); expect(ret.status).toBe('returned');
      await expectAppError(resubmitAdjustment(db, a.hari, dmg.id, dmgIn), 'forbidden');
      await resubmitAdjustment(db, a.ines, dmg.id, { ...dmgIn, evidence_ref: 'DMG-1 / CLAIM-77' });
      await reviewAdjustment(db, a.finch, dmg.id, 'approve');
      const list = await listAdjustments(db, a.finch, lr);
      expect(list).toHaveLength(3); // includes the unapproved extra used above
      expect(list.find((x) => x.category === 'damage')).toMatchObject({ client_effect: 'credit', client_amount_paise: '50000', vendor_effect: 'recovery', vendor_amount_paise: '50000' });
      expect((await getTrip(db, a.finch, lr)).trip.quote.components.revenue).toBe('1250000'); // the issued LR is untouched
    });
  });
  it('Q6: actual toll is an approved path (no policy flag); ₹450 recovered on a ₹500 claim leaves ₹50 as a mismatch', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const lr = FIX.trip.lrA;
      const toll = { category: 'fastag_toll', client_effect: 'charge', client_amount: '500', payer: 'company', liable: 'client', reason: 'Toll at actuals', request_key: 'q6' };
      const t = await proposeAdjustment(db, a.hari, lr, toll); await reviewAdjustment(db, a.finch, t.id, 'approve', '', { basis: 'contract', ref: 'CT-1 cl.4' });
      const r = await reconcileAdjustment(db, a.finch, t.id, '450'); expect(r.reconciled_paise).toBe('45000');
      expect((await listAdjustments(db, a.finch, lr))[0].mismatch_paise).toBe('5000');
      await expectAppError(reconcileAdjustment(db, a.finch, t.id, '600'), 'validation', 'recovered');
    });
  });
  it('an extra the client will not reimburse needs Admin approval before Finance pays it; payment is idempotent, capped and never doubles', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const lr = FIX.trip.lrA;
      const x = await proposeAdjustment(db, a.hari, lr, { category: 'detention', client_effect: 'none', vendor_effect: 'charge', vendor_amount: '700', payer: 'company', liable: 'company', reason: 'Wait at site', request_key: 'na1' });
      await reviewAdjustment(db, a.finch, x.id, 'approve', '', { basis: 'contract', ref: 'CT-1' });
      const pay = { amount: '700', channel: 'final_settlement', reference: 'UTR-X1', request_key: 'pk-1' };
      await expectAppError(payExtra(db, a.finch, x.id, pay), 'conflict'); // Admin has not approved the unreimbursed extra
      await expectAppError(approveExtra(db, a.finch, x.id, 'ok'), 'forbidden');
      await approveExtra(db, a.asha, x.id, 'Owner accepts the cost');
      await expectAppError(payExtra(db, a.ines, x.id, pay), 'forbidden'); // Billing cannot pay
      const p1 = await payExtra(db, a.finch, x.id, pay); const p2 = await payExtra(db, a.finch, x.id, pay);
      expect(p2.id).toBe(p1.id);
      await expectAppError(payExtra(db, a.finch, x.id, { ...pay, amount: '600' }), 'conflict'); // same key, different money
      await expectAppError(payExtra(db, a.finch, x.id, { ...pay, request_key: 'pk-2', amount: '1' }), 'validation'); // over the payable amount
      expect((await db.query(`select count(*)::int n, coalesce(sum(amount_paise),0)::int s from adjustment_payments where adjustment_id=$1`, [x.id])).rows[0]).toEqual({ n: 1, s: 70000 });
      expect((await db.query(`select count(*)::int n from ledger_entries where adjustment_id=$1 and entry_type='extra_payment'`, [x.id])).rows[0].n).toBe(1); // paid once, posted once
    });
  });
});

describe('invoice, submission, notes and receipts (worked example)', () => {
  it('LR-A 12,500 + LR-B 8,000 + 1,000 extra = 21,500; 18% = 3,870; gross 25,370; Client B stays apart; reject releases LRs; submit 12 Feb gives due 14 Mar', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await clearFixtureAdvances(db, a);
      await acceptHard(db, a, FIX.trip.lrA, '2027-02-08'); await acceptHard(db, a, FIX.trip.lrB, '2027-02-04');
      await proof(db, a.ines, FIX.trip.clientB); await recordPod(db, a.ines, FIX.trip.clientB, { reference: 'B1', received_date: '2027-02-05', soft_copy: true }, D_('2027-02-05')); await reviewPod(db, a.ines, FIX.trip.clientB, 'accept', '', { acceptedDate: '2027-02-05' }, D_('2027-02-05'));
      const extra = await proposeAdjustment(db, a.hari, FIX.trip.lrA, { category: 'detention', client_effect: 'charge', client_amount: '1000', vendor_effect: 'charge', vendor_amount: '300', reason: 'Detention', request_key: 'e1' }); await reviewAdjustment(db, a.finch, extra.id, 'approve', '', { basis: 'client_approval', ref: 'MAIL-1' });
      const dmg = await proposeAdjustment(db, a.ines, FIX.trip.lrA, { category: 'damage', client_effect: 'credit', client_amount: '500', vendor_effect: 'recovery', vendor_amount: '500', reason: 'Damage', evidence_ref: 'D1', request_key: 'e2' }); await reviewAdjustment(db, a.finch, dmg.id, 'approve');
      const lrs = [FIX.trip.lrA, FIX.trip.lrB];
      // mixed clients are refused
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [...lrs, FIX.trip.clientB] }, D_('2027-02-10')), 'validation', 'trip_ids');
      // a draft that is rejected releases the LRs
      const bad = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-09', trip_ids: [FIX.trip.lrA] }, D_('2027-02-09'));
      expect(await eligibleLrs(db, a.ines).then((r) => r.map((x) => x.id))).not.toContain(FIX.trip.lrA);
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-09', trip_ids: [FIX.trip.lrA] }, D_('2027-02-09')), 'conflict'); // one active invoice per LR
      await expectAppError(approveInvoice(db, a.ines, bad.id), 'forbidden');
      await rejectInvoice(db, a.casey, bad.id, 'Wrong selection');
      expect(await eligibleLrs(db, a.ines).then((r) => r.map((x) => x.id))).toEqual(expect.arrayContaining([FIX.trip.lrA, FIX.trip.lrB, FIX.trip.clientB]));
      expect((await db.query('select count(*)::int n from invoice_lrs where invoice_id=$1 and not active', [bad.id])).rows[0].n).toBe(1); // history kept
      expect((await db.query(`select count(*)::int n from adjustments where invoice_id is not null`)).rows[0].n).toBe(0);
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: lrs }, D_('2027-02-10'));
      expect(inv).toMatchObject({ base_paise: '2150000', tax_paise: '387000', gross_paise: '2537000', status: 'pending_approval' });
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.clientB] }, D_('2027-02-10')), 'validation'); // client mismatch or number reuse
      await expectAppError(approveInvoice(db, a.ines, inv.id, D_('2027-02-10')), 'forbidden');
      await expectAppError(approveInvoice(db, a.omar, inv.id, D_('2027-02-10')), 'forbidden');
      const ap = await approveInvoice(db, a.casey, inv.id, D_('2027-02-10')); expect(ap.status).toBe('approved'); expect(ap.snapshot.rows).toHaveLength(2);
      await expectAppError(approveInvoice(db, a.finch, inv.id, D_('2027-02-10')), 'conflict'); // duplicate approval
      // numbering is issued at approval, gap-free; the draft number never counts
      expect(ap.invoice_no).toBe('INV/2026-27/0001');
      // send date is not the client-recorded date: no due date until the client date is entered
      await expectAppError(submitInvoice(db, a.ines, inv.id, { channel: 'email', reference: 'M1' }, D_('2027-02-12')), 'validation', 'submitted_on');
      const sub = await submitInvoice(db, a.ines, inv.id, { submitted_on: '2027-02-10', channel: 'email', reference: 'M1' }, D_('2027-02-10'));
      expect(sub).toMatchObject({ submitted_on: '2027-02-10', due_date: null });
      await expectAppError(submitInvoice(db, a.ines, inv.id, { submitted_on: '2027-02-11', channel: 'email', reference: 'M2' }, D_('2027-02-11')), 'validation', 'reason');
      await expectAppError(recordClientDate(db, a.ines, inv.id, '2027-02-09', '', D_('2027-02-12')), 'validation'); // before the send date
      await expectAppError(recordClientDate(db, a.casey, inv.id, '2027-02-12', '', D_('2027-02-12')), 'forbidden');
      const cd = await recordClientDate(db, a.ines, inv.id, '2027-02-12', '', D_('2027-02-12'));
      expect(cd).toMatchObject({ client_recorded_on: '2027-02-12', due_date: '2027-03-14', submitted_on: '2027-02-10' }); // 12 Feb + 30 calendar days
      await expectAppError(recordClientDate(db, a.finch, inv.id, '2027-02-13', '', D_('2027-02-13')), 'validation', 'reason'); // a change needs a reason
      expect((await recordClientDate(db, a.finch, inv.id, '2027-02-13', 'Client re-stamped', D_('2027-02-13'))).due_date).toBe('2027-03-15');
      await recordClientDate(db, a.finch, inv.id, '2027-02-12', 'Back', D_('2027-02-13'));
      // credit note posts once; manual duplicate is blocked; sales and receivable
      const note = await postAdjustmentCredit(db, a.finch, dmg.id, { note_date: '2027-02-15' }, D_('2027-02-15'));
      expect(note).toMatchObject({ source: 'system', status: 'approved', amount_paise: '50000' });
      await expectAppError(postAdjustmentCredit(db, a.finch, dmg.id, { note_date: '2027-02-15' }, D_('2027-02-15')), 'conflict');
      await expectAppError(proposeNote(db, a.ines, { kind: 'credit', invoice_id: inv.id, amount: '500', note_date: '2027-02-16', reason: 'again', adjustment_id: dmg.id }, D_('2027-02-16')), 'conflict');
      expect((await invoiceBalance(db, inv.id)).outstanding).toBe(2487000n);
      const sales = await salesReport(db, a.finch, '2027-02', '2027-02-28');
      expect(sales.cur.invoiceBase).toBe(2150000n); expect(sales.cur.notesNet).toBe(-50000n); expect(sales.cur.sales).toBe(2100000n); // 21,000 ex GST
      // receipts: 20,000 bank + 1,000 TDS leaves 3,870; replay changes nothing; bank matching sees 20,000 only
      const rc = { client_id: FIX.client.buildco, received_date: '2027-02-20', bank: '20000', tds: '1000', bank_ref: 'UTR-1', tds_ref: 'TDS-1', request_key: 'rk-1', allocations: [{ invoice_id: inv.id, bank: '20000', tds: '1000' }] };
      await expectAppError(recordReceipt(db, a.ines, rc, D_('2027-02-20')), 'forbidden'); // ability
      await expectAppError(recordReceipt(db, a.finch, { ...rc, tds_ref: '', request_key: 'rk-0' }, D_('2027-02-20')), 'validation', 'tds_ref');
      await expectAppError(recordReceipt(db, a.finch, { ...rc, received_date: '2027-02-09', request_key: 'rk-0' }, D_('2027-02-20')), 'validation', 'received_date'); // before submission
      await expectAppError(recordReceipt(db, a.finch, { ...rc, received_date: '2027-12-01', request_key: 'rk-0' }, D_('2027-02-20')), 'validation', 'received_date');
      const r1 = await recordReceipt(db, a.finch, rc, D_('2027-02-20')); expect(r1.replayed).toBe(false);
      expect((await invoiceBalance(db, inv.id)).outstanding).toBe(387000n);
      const again = await recordReceipt(db, a.finch, rc, D_('2027-02-20')); expect(again.replayed).toBe(true);
      await expectAppError(recordReceipt(db, a.finch, { ...rc, bank: '19000' }, D_('2027-02-20')), 'conflict'); // same key, different money is not a replay
      expect((await db.query('select count(*)::int n from receipts where request_key=$1', ['rk-1'])).rows[0].n).toBe(1);
      expect((await invoiceBalance(db, inv.id)).outstanding).toBe(387000n);
      await expectAppError(recordReceipt(db, a.finch, { ...rc, bank: '100', tds: '0', tds_ref: '', request_key: 'rk-dup', allocations: [{ invoice_id: inv.id, bank: '100' }] }, D_('2027-02-20')), 'conflict'); // same bank reference, new key: duplicate
      await expectAppError(recordReceipt(db, a.finch, { ...rc, bank: '3871', tds: '0', tds_ref: '', bank_ref: 'UTR-X', request_key: 'rk-over', allocations: [{ invoice_id: inv.id, bank: '3871' }] }, D_('2027-02-21')), 'validation', 'allocations'); // over-allocation
      await expectAppError(recordReceipt(db, a.finch, { ...rc, bank: '100', tds: '0', tds_ref: '', bank_ref: 'UTR-Y', request_key: 'rk-un', allocations: [{ invoice_id: inv.id, bank: '50' }] }, D_('2027-02-21')), 'validation', 'allocations'); // unapplied cash is not enabled
      await recordReceipt(db, a.finch, { client_id: FIX.client.buildco, received_date: '2027-03-05', bank: '3870', bank_ref: 'UTR-2', request_key: 'rk-2', allocations: [{ invoice_id: inv.id, bank: '3870' }] }, D_('2027-03-05'));
      expect((await invoiceBalance(db, inv.id)).outstanding).toBe(0n);
      expect((await bankMatchingFeed(db, a.finch)).map((r) => r.bank_paise)).toEqual(['2000000', '387000']); // not 21,000 + 3,870
      // approved reversal restores the balance; only a different person approves; double reversal is refused
      const rev = await requestReceiptReversal(db, a.finch, r1.receipt.id, 'Bounced'); expect(rev.status).toBe('reversal_pending');
      await expectAppError(decideReceiptReversal(db, a.finch, r1.receipt.id, 'approve'), 'forbidden');
      await expectAppError(requestReceiptReversal(db, a.finch, r1.receipt.id, 'again'), 'conflict');
      await decideReceiptReversal(db, a.asha, r1.receipt.id, 'approve', 'ok');
      expect((await invoiceBalance(db, inv.id)).outstanding).toBe(2100000n); // 24,870 - 3,870 still received
    });
  });
});

const ownerUrl = `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test`;
const sum = (rows: { revenue: string | null }[]) => rows.reduce((s, r) => s + BigInt(r.revenue ?? 0), 0n);

describe('queues, bands, ageing and reporting', () => {
  it('bands are non-overlapping and exact at 0/10/11/30/31/45/46; ageing is exact at 0/10/11/20/21/30/31 in both display modes', () => {
    const k = [[0, 'b0'], [10, 'b0'], [11, 'b1'], [30, 'b1'], [31, 'b2'], [45, 'b2'], [46, 'b3']] as const;
    for (const [d, b] of k) expect(bandOf(d)).toBe(b);
    const due = '2027-03-14';
    const sep = [0, 10, 11, 20, 21, 30, 31].map((d) => ageBucket(due, addDays(due, d)));
    expect(sep).toEqual(['due_today', 'd1_10', 'd11_20', 'd11_20', 'd21_30', 'd21_30', 'd31_plus']);
    const merged = [0, 10, 11, 20, 21, 30, 31].map((d) => ageBucket(due, addDays(due, d), true));
    expect(merged).toEqual(['d0_10', 'd0_10', 'd11_20', 'd11_20', 'd21_30', 'd21_30', 'd31_plus']);
    expect(ageBucket(due, addDays(due, -1))).toBe('not_due'); expect(ageBucket(null, due)).toBe('client_date_missing'); expect(ageBucket(null, due, false, false)).toBe('unsent');
  });
  it('queue rows, band cards and the list share one predicate: counts and pre-tax value reconcile; scope and money visibility hold', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await clearFixtureAdvances(db, a); const asOf = '2027-02-20';
      const pod = await queueRows(db, a.finch, 'pod', asOf);
      expect(pod.map((r) => r.ref).sort()).toEqual(['TD-000001', 'TD-000002', 'TD-000003']);
      expect(pod.find((r) => r.ref === 'TD-000001')).toMatchObject({ age: 19, basis: 'actual delivery date' });
      const s = summarize(pod, true);
      expect(s.reduce((n, b) => n + b.records, 0)).toBe(pod.length); expect(s.reduce((n, b) => n + BigInt(b.revenue!), 0n)).toBe(sum(pod)); expect(sum(pod)).toBe(2850000n);
      expect(s.find((b) => b.key === 'b1')!.records).toBe(3);
      expect((await queueRows(db, a.finch, 'delivery', asOf))).toHaveLength(0);
      expect(pod.find((r) => r.ref === 'TD-000001')!.overdue).toBe(true); // due 4 Feb, not accepted by 20 Feb
      expect((await queueRows(db, a.north, 'pod', asOf)).every((r) => r.revenue === null)).toBe(true); // Manager: counts without money
      expect((await queueRows(db, a.hari, 'pod', asOf)).every((r) => r.revenue === null)).toBe(true); // Head: no money queues either
      expect((await queueRows(db, a.rohan, 'pod', asOf)).map((r) => r.ref)).toEqual(['TD-000003']); // Invoicing scoped to Client B
      expect(await queueRows(db, a.south, 'pod', asOf)).toHaveLength(0); // region South sees none of these North routes
      await expectAppError(queueRows(db, a.omar, 'pod', asOf), 'forbidden');
      // an invoice that covers several LRs counts once as an invoice, once for its value
      await acceptHard(db, a, FIX.trip.lrA, '2027-02-08'); await acceptHard(db, a, FIX.trip.lrB, '2027-02-04');
      const ready = await queueRows(db, a.ines, 'ready', asOf); expect(ready.map((r) => r.ref).sort()).toEqual(['TD-000001', 'TD-000002']);
      expect(ready.find((r) => r.ref === 'TD-000001')!.age).toBe(12); // from the qualifying POD receipt date
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.lrA, FIX.trip.lrB] }, D_('2027-02-10'));
      const appr = await queueRows(db, a.casey, 'approval', asOf); expect((await queueRows(db, a.north, 'approval', asOf)).every((r) => r.href === '')).toBe(true); expect(appr).toHaveLength(1); expect(appr[0]).toMatchObject({ lrCount: 2, revenue: '2050000', age: 10 });
      expect(summarize(appr, true).reduce((n, b) => n + b.invoices, 0)).toBe(1);
      expect((await queueRows(db, a.casey, 'ready', asOf))).toHaveLength(0); // reserved LRs leave the invoicing queue
      await approveInvoice(db, a.casey, inv.id, D_('2027-02-10'));
      expect((await queueRows(db, a.casey, 'approval', asOf))).toHaveLength(0); expect((await queueRows(db, a.casey, 'submission', asOf))).toHaveLength(1);
      await submitInvoice(db, a.ines, inv.id, { submitted_on: '2027-02-12', channel: 'hand' }, D_('2027-02-12'));
      expect((await queueRows(db, a.casey, 'submission', asOf))).toHaveLength(0); expect((await queueRows(db, a.casey, 'clientdate', asOf))).toHaveLength(1); await recordClientDate(db, a.ines, inv.id, '2027-02-12', '', D_('2027-02-12')); // submitted invoices leave the backlog
      // receivables by party, mutually exclusive bands
      const rec = await receivables(db, a.finch, '2027-03-14'); expect(rec).toHaveLength(1); expect(rec[0]).toMatchObject({ bucket: 'due_today', outstanding: '2419000', days_past_due: 0 });
      expect((await receivables(db, a.finch, '2027-03-15'))[0].bucket).toBe('d1_10'); expect((await receivables(db, a.finch, '2027-03-13'))[0].bucket).toBe('not_due');
      const party = partyAgeing(rec); expect(party[0].total).toBe(2419000n); expect(Object.values(party[0].buckets).reduce((x, y) => x + y, 0n)).toBe(party[0].total);
      expect(await receivables(db, a.rohan, '2027-03-14')).toHaveLength(0); // scoped Invoicing: no BuildCo money
      await expectAppError(receivables(db, a.north, '2027-03-14'), 'forbidden');
    });
  });
  it('reminders: one per item, owner and day; replay changes nothing; escalates after 3 days to the head who can act; stops once resolved', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await clearFixtureAdvances(db, a); await acceptHard(db, a, FIX.trip.lrB, '2027-02-04');
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.lrB] }, D_('2027-02-10')); await approveInvoice(db, a.casey, inv.id, D_('2027-02-10'));
      const mine = async (who: A[keyof A], d: string) => (await myReminders(db, who as Actor, d)).filter((r) => r.item_id === inv.id);
      const first = await runReminderJob(db, FIX.orgA, '2027-02-11'); expect(first.created).toBeGreaterThan(0);
      expect((await runReminderJob(db, FIX.orgA, '2027-02-11')).created).toBe(0); // idempotent
      expect(await mine(a.ines, '2027-02-11')).toHaveLength(1); expect(await mine(a.hari, '2027-02-11')).toHaveLength(0); // the assignee only, no escalation yet
      await runReminderJob(db, FIX.orgA, '2027-02-13'); expect(await mine(a.finch, '2027-02-13')).toHaveLength(0); // day 2
      await runReminderJob(db, FIX.orgA, '2027-02-14'); expect((await mine(a.finch, '2027-02-14')).map((r) => r.escalation)).toEqual([true]); expect(await mine(a.hari, '2027-02-14')).toHaveLength(0); // day 3: an invoice goes to the Finance Head, not Operations
      await runReminderJob(db, FIX.orgA, '2027-02-14'); expect(await mine(a.finch, '2027-02-14')).toHaveLength(1); // replay: still one
      await submitInvoice(db, a.ines, inv.id, { submitted_on: '2027-02-14', channel: 'hand' }, D_('2027-02-14'));
      expect((await mine(a.ines, '2027-02-14')).map((r) => r.kind)).toEqual([]); // the unsent reminder resolved on sending
      await runReminderJob(db, FIX.orgA, '2027-02-15');
      await recordClientDate(db, a.ines, inv.id, '2027-02-14', '', D_('2027-02-15'));
      await runReminderJob(db, FIX.orgA, '2027-02-16');
      expect(await mine(a.ines, '2027-02-16')).toHaveLength(0); expect(await mine(a.finch, '2027-02-16')).toHaveLength(0); // resolved: nothing left to chase
    });
  });
  it('Excel export matches the source rows, keeps identifiers as text and neutralises formulas', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const rows = await queueRows(db, a.finch, 'pod', '2027-02-20');
      const buf = await buildWorkbook('POD pending', '2027-02-20', [{ name: 'POD pending', columns: [{ header: 'LR', key: 'ref', kind: 'id' }, { header: 'Hard-copy', key: 'sub', kind: 'id' }, { header: 'Age', key: 'age', kind: 'int' }, { header: 'Pre-GST revenue', key: 'revenue', kind: 'money' }, { header: 'Id', key: 'id', kind: 'id' }], rows: [...rows, { ...rows[0], ref: '=HYPERLINK("x")', id: 'x' }] as unknown as Record<string, unknown>[] }]);
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as unknown as ArrayBuffer); const ws = wb.getWorksheet('POD pending')!;
      expect(ws.rowCount).toBe(rows.length + 2);
      rows.forEach((r, i) => { const row = ws.getRow(i + 2); expect(row.getCell(1).value).toBe(r.ref); expect(row.getCell(5).value).toBe(r.id); expect(row.getCell(3).value).toBe(r.age); expect(row.getCell(4).value).toBe(Number(BigInt(r.revenue!)) / 100); expect(row.getCell(1).numFmt).toBe('@'); });
      expect(ws.getRow(rows.length + 2).getCell(1).value).toBe(`'=HYPERLINK("x")`); expect(safeText('@SUM(1)')).toBe("'@SUM(1)");
      expect(wb.getWorksheet('Info')!.getRow(2).getCell(2).value).toBe('2027-02-20');
    });
  });
});

describe('limits, rollback, scope and Phase 2 continuity', () => {
  it('100 LRs are accepted and 101 refused; tax rounds half-up once on the invoice', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await db.query(`insert into trips select (jsonb_populate_record(null::trips, to_jsonb(t) || jsonb_build_object('id', gen_random_uuid(), 'hard_lr_ref', 'BULK-'||g, 'lr_no', 'BULK-LR-'||g, 'trip_no', 'BULK-T-'||g))).* from trips t, generate_series(1, 101) g where t.id=$1`, [FIX.trip.lrB]);
      await db.query(`insert into pod_records (org_id, trip_id, mode, tat_days, tat_source, base_date, base_source, due_date, status, accepted_date, reviewed_by, service_month, eligible_month, qualifying_received_date, physical_received_date, late)
        select org_id, id, 'hard', 3, 'client', trip_date, 'trip_date', trip_date + 3, 'accepted', trip_date + 2, $1, '2027-01', '2027-01', trip_date + 2, trip_date + 2, false from trips where hard_lr_ref like 'BULK-%'`, [E.hari]);
      await db.query(`update trips set advance_zero_by=$1, advance_zero_at=now(), advance_zero_reason='synthetic' where hard_lr_ref like 'BULK-%'`, [E.finch]); // no advance on these copies: Finance confirmed
      const ids = (await db.query(`select id from trips where hard_lr_ref like 'BULK-%' order by hard_lr_ref`)).rows.map((r) => r.id as string);
      expect(ids).toHaveLength(101); expect(MAX_LRS).toBe(100);
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: ids }, D_('2027-02-10')), 'validation', 'trip_ids');
      const ok = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: ids.slice(0, 100) }, D_('2027-02-10'));
      expect(ok.base_paise).toBe('80000000'); expect(ok.tax_paise).toBe('14400000'); // 100 x 8,000 = 800,000; 18% = 144,000
      expect(taxOn(1n, '18')).toBe(0n); expect(taxOn(3n, '18')).toBe(1n); expect(taxOn(250n, '18')).toBe(45n); expect(taxOn(100n, '18.5')).toBe(19n); // 0.54 -> 1; 18.5 -> 18.5 rounds half up
      expect((await db.query('select count(*)::int n from invoice_lrs where invoice_id=$1 and active', [ok.id])).rows[0].n).toBe(100);
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [ids[99], ids[100]] }, D_('2027-02-10')), 'conflict'); // 100th is reserved
    });
  });
  it('a failed approval changes nothing; the missing GST policy stops invoicing visibly', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await clearFixtureAdvances(db, a); await acceptHard(db, a, FIX.trip.lrA, '2027-02-08'); await acceptHard(db, a, FIX.trip.lrB, '2027-02-04');
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.lrA, FIX.trip.lrB] }, D_('2027-02-10'));
      await db.query(`update pod_records set status='submitted' where trip_id=$1`, [FIX.trip.lrA]); // drift after the invoice was prepared
      await expectAppError(approveInvoice(db, a.casey, inv.id, D_('2027-02-10')), 'validation', 'approval');
      expect((await db.query('select status, snapshot, approved_by from invoices where id=$1', [inv.id])).rows[0]).toEqual({ status: 'pending_approval', snapshot: null, approved_by: null });
      expect((await db.query('select count(*)::int n from p3_events where entity_id=$1 and kind=$2', [inv.id, 'approved'])).rows[0].n).toBe(0);
      await db.query(`update pod_records set status='accepted' where trip_id=$1`, [FIX.trip.lrA]); await rejectInvoice(db, a.casey, inv.id, 'start again');
      await db.query(`update workflow_setting_revisions set values = values - 'default_client_gst_pct' where setting_group='pod_invoicing'`);
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.lrA] }, D_('2027-02-10')), 'conflict'); // "GST policy is missing"
    });
  });
  it('denied paths: roles outside the ceiling cannot act, client scope is enforced on invoices and receipts', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await expectAppError(recordDelivery(db, a.north, FIX.trip.lrB, { delivered_at: '2027-02-02T10:00' }, NOW), 'forbidden');
      await expectAppError(recordDelivery(db, a.omar, FIX.trip.lrB, { delivered_at: '2027-02-02T10:00' }, NOW), 'forbidden'); // Operations no longer records delivery
      await expectAppError(createInvoice(db, a.omar, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.lrB] }, NOW), 'forbidden');
      await expectAppError(createInvoice(db, a.rohan, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.lrB] }, NOW), 'forbidden'); // outside Rohan's client scope
      await expectAppError(recordReceipt(db, a.rohan, { client_id: FIX.client.clientB, received_date: '2027-02-20', bank: '1', bank_ref: 'x', request_key: 'k', allocations: [] }, NOW), 'forbidden');
      await expectAppError(listInvoices(db, a.omar), 'forbidden'); await expectAppError(reviewNote(db, a.omar, '00000000-0000-4000-8000-000000000000', 'approve'), 'forbidden');
      await expectAppError(getTrip(db, a.south, FIX.trip.lrA), 'not_found'); await expectAppError(getDelivery(db, a.south, FIX.trip.lrA), 'not_found');
      await expectAppError(requestCorrection(db, a.finch, FIX.trip.lrA, 'delivery', {}, 'x'), 'forbidden');
      expect(await listInvoices(db, a.rohan)).toHaveLength(0);
    });
  });
  it('Phase 2 values are unchanged: LR-A advance split and discount, V-FIX 300 km with both proofs; the issued LR keeps its price', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      expect(await recoveryInfo(db, a.finch, FIX.trip.lrA)).toMatchObject({ totalAdvancePaise: '700000', bankPaidPaise: '415000', dieselPaise: '285000' });
      const r = (await listReadings(db, a.hari, { vehicleId: FIX.vehicle.vFix }))[0]; expect(String(r.derived_km)).toMatch(/^300/); expect(r.opening_proof_id && r.closing_proof_id).toBeTruthy();
      expect((await getTrip(db, a.finch, FIX.trip.lrA)).trip.quote.components).toMatchObject({ revenue: '1250000', vendorCost: '1000000' });
    });
  });
});

describe('database guards under concurrency (committed throwaway rows, removed afterwards)', () => {
  const owner = () => new pg.Client({ connectionString: ownerUrl });
  const made: { invoices: string[] } = { invoices: [] };
  afterAll(async () => {
    const c = owner(); await c.connect();
    for (const id of made.invoices) { await c.query('delete from receipt_allocations where invoice_id=$1', [id]); await c.query('delete from receipts where request_key like $1', [`conc-${id}%`]); await c.query('delete from invoice_lrs where invoice_id=$1', [id]); await c.query('delete from invoices where id=$1', [id]); }
    await c.end();
  });
  const mkInvoice = async (c: pg.Client, no: string, gross = 100000, status = 'approved') => (await c.query(`insert into invoices (org_id, invoice_no, client_id, invoice_date, prepared_on, billing_name, base_paise, tax_pct, tax_paise, gross_paise, credit_days, credit_start, created_by, status, submitted_on, due_date)
    values ($1,$2,$3,'2027-02-10','2027-02-10','BuildCo',$4,18,0,$4,30,'invoice_submission',$5,$6,'2027-02-12','2027-03-14') returning id`, [FIX.orgA, no, FIX.client.buildco, gross, E.ines, status])).rows[0].id as string;

  it('two sessions reserving the same LR: the second waits, then loses', async () => {
    const c1 = owner(), c2 = owner(); await c1.connect(); await c2.connect();
    const i1 = await mkInvoice(c1, `CONC-R1-${Date.now()}`, 1000, 'pending_approval'); const i2 = await mkInvoice(c2, `CONC-R2-${Date.now()}`, 1000, 'pending_approval'); made.invoices.push(i1, i2);
    try {
      await c1.query('begin'); await c2.query('begin');
      await c1.query(`insert into invoice_lrs (org_id, invoice_id, trip_id, base_paise) values ($1,$2,$3,1000)`, [FIX.orgA, i1, FIX.trip.clientB]);
      let state = 'pending'; const p2 = c2.query(`insert into invoice_lrs (org_id, invoice_id, trip_id, base_paise) values ($1,$2,$3,1000)`, [FIX.orgA, i2, FIX.trip.clientB]).then(() => { state = 'won'; }, (e) => { state = e.code; });
      await Promise.race([p2, new Promise((r) => setTimeout(r, 300))]); expect(state).toBe('pending'); // blocked on the unique index, not both succeeding
      await c1.query('commit'); await p2; expect(state).toBe('23505');
      await c2.query('rollback');
    } finally { await c1.query('rollback').catch(() => {}); await c2.query('rollback').catch(() => {}); await c1.end(); await c2.end(); }
  });
  it('two sessions allocating receipts to the same invoice: together they cannot exceed the balance', async () => {
    const c1 = owner(), c2 = owner(), c0 = owner(); await c0.connect(); await c1.connect(); await c2.connect();
    const inv = await mkInvoice(c0, `CONC-A-${Date.now()}`, 100000); made.invoices.push(inv);
    const rec = async (c: pg.Client, k: string) => (await c.query(`insert into receipts (org_id, client_id, received_date, bank_paise, bank_ref, request_key, recorded_by) values ($1,$2,'2027-02-20',60000,$3,$4,$5) returning id`, [FIX.orgA, FIX.client.buildco, k, `conc-${inv}-${k}`, E.finch])).rows[0].id as string;
    try {
      await c1.query('begin'); await c2.query('begin');
      const r1 = await rec(c1, 'a'), r2 = await rec(c2, 'b');
      await c1.query(`insert into receipt_allocations (org_id, receipt_id, invoice_id, bank_paise) values ($1,$2,$3,60000)`, [FIX.orgA, r1, inv]);
      let state = 'pending'; const p2 = c2.query(`insert into receipt_allocations (org_id, receipt_id, invoice_id, bank_paise) values ($1,$2,$3,60000)`, [FIX.orgA, r2, inv]).then(() => { state = 'ok'; }, (e) => { state = e.code; });
      await Promise.race([p2, new Promise((r) => setTimeout(r, 300))]); expect(state).toBe('pending'); // serialised on the invoice row
      await c1.query('commit'); await p2; expect(state).toBe('23514'); // 60,000 + 60,000 > 100,000
      await c2.query('rollback');
      expect(Number((await c0.query(`select coalesce(sum(bank_paise),0) s from receipt_allocations where invoice_id=$1`, [inv])).rows[0].s)).toBe(60000);
    } finally { await c1.query('rollback').catch(() => {}); await c2.query('rollback').catch(() => {}); await c0.end(); await c1.end(); await c2.end(); }
  });
  it('an approved invoice is frozen at the database', async () => {
    const c = owner(); await c.connect();
    try {
      const inv = await mkInvoice(c, `CONC-F-${Date.now()}`, 5000); made.invoices.push(inv);
      await expect(c.query('update invoices set gross_paise = 1 where id=$1', [inv])).rejects.toMatchObject({ code: '23514' });
      await c.query(`update invoices set channel='email' where id=$1`, [inv]); // submission bookkeeping is still allowed
    } finally { await c.end(); }
  });
});
