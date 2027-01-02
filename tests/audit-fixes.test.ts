// Dead ends and money gaps found in the system-wide audit: each test is one of them.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { saveAdvance, submitAdvance, financeDecide, managerDecide, adminDecide, reviewReimbursable, recordPayment, returnPayment } from '../src/lib/advances';
import { recordDelivery, recordPod, reviewPod, clearException, requestCorrection, decideCorrection, getDelivery } from '../src/lib/delivery';
import { proposeAdjustment, reviewAdjustment, payExtra } from '../src/lib/adjustments';
import { postAdjustmentCredit, leaveUnbilled, proposeNote } from '../src/lib/collections';
import { rejectInvoice, createInvoice } from '../src/lib/invoices';
import { approveSettlement, previewSettlement } from '../src/lib/settlements';
import { approvalQueues } from '../src/lib/approvals';
import { recallTrip, cancelDraft, saveRequisition, submitRequisition, reviewRequisition, confirmZeroAdvance } from '../src/lib/trips';
import { saveSettings } from '../src/lib/workflow';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, issue, pod, prep, advanced, invoiceLr, D_, V, TODAY, EXTRA, type A } from './settlement-helpers';

const queue = async (db: Db, who: A[keyof A], key: string) => (await approvalQueues(db, who)).find((q) => q.key === key)?.items ?? [];
const preview = async (db: Db, a: A) => (await previewSettlement(db, a.ines, V.roadFleet, '2027-01')) as any;

describe('trip taken back by the person who raised it', () => {
  it('works at any step before the LR, needs a reason, and then lets them cancel', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const done = await issue(db, a);
      await expectAppError(recallTrip(db, a.omar, done.id, 'Too late'), 'conflict');
      const t = await saveRequisition(db, a.omar, { hard_lr_ref: `RC-${Date.now()}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA });
      await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve');
      await expectAppError(recallTrip(db, a.north, t.id, 'Not mine'), 'forbidden');
      await expectAppError(recallTrip(db, a.omar, t.id, ' '), 'validation', 'reason');
      expect((await recallTrip(db, a.omar, t.id, 'Vehicle papers lapsed')).status).toBe('requisition_returned');
      expect((await cancelDraft(db, a.omar, t.id)).status).toBe('cancelled');
    });
  });
});

describe('a returned advance goes back to whoever enters it', () => {
  it('from any step, and can be corrected and sent again', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', trip_limit: '5000', pump_rate_gate: 'off', vendor_gst_pct: '18', settlement_due_days: '7' });
      const t = await issue(db, a); const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id);
      await financeDecide(db, a.finch, adv.id, 'escalate', 'Over limit'); await managerDecide(db, a.north, adv.id, 'approve');
      expect((await adminDecide(db, a.asha, adv.id, 'return', 'Check the amount')).status).toBe('returned');
      await expectAppError(managerDecide(db, a.north, adv.id, 'approve'), 'conflict');
      expect((await queue(db, a.hari, 'adv-mine')).map((x) => x.href)).toContain(`/trips/${t.id}?tab=advances`);
      await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); expect((await submitAdvance(db, a.hari, adv.id)).status).toBe('finance_review');
      await financeDecide(db, a.finch, adv.id, 'escalate', 'Over limit'); expect((await managerDecide(db, a.north, adv.id, 'return', 'Lower it')).status).toBe('returned');
    });
  });
});

describe('delivery and POD', () => {
  it('a failed delivery is closed by a correction; a shortage found on the POD is recorded and asked for at F&F', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a);
      await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-21T10:00', outcome: 'failed', exception_note: 'Gate closed' }, D_('2027-01-23'));
      await expectAppError(clearException(db, a.asha, t.id, 'ok'), 'conflict');
      await expectAppError(recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-01-23' }, D_('2027-01-23')), 'conflict');
      const c = await requestCorrection(db, a.ines, t.id, 'delivery', { delivered_at: '2027-01-22T10:00', outcome: 'delivered', exception_kind: '', exception_note: '' }, 'Delivered next day', D_('2027-01-23'));
      await decideCorrection(db, a.asha, c.id, 'approve', '', D_('2027-01-23'));
      await expectAppError(recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-01-21' }, D_('2027-01-23')), 'validation', 'physical_received_date'); // before delivery
      await recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-01-23', exception_kind: 'damage', exception_note: '2 bags torn' }, D_('2027-01-23'));
      expect((await getDelivery(db, a.ines, t.id)).delivery).toMatchObject({ outcome: 'delivered', exception_kind: 'damage', exception_cleared_at: null });
      for (const x of [{ exception_kind: '', exception_note: '' }, { exception_kind: 'other', exception_note: '2 bags torn' }]) // its recorder cannot remove or reclassify it here
        await expectAppError(recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-01-23', ...x }, D_('2027-01-23')), 'validation', 'exception_kind');
      await expectAppError(clearException(db, a.ines, t.id, 'mine'), 'forbidden');
      await clearException(db, a.asha, t.id, 'Client accepted'); await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: '2027-01-23' }, D_('2027-01-23')); await invoiceLr(db, a, t.id, '2027-01-23');
      expect((await preview(db, a)).lines.find((l: any) => l.trip_id === t.id).shortage).toMatchObject({ kind: 'damage', note: '2 bags torn', paise: null });
    });
  });
  it('a corrected delivery date adds or lifts the 45-day forfeiture without rewriting history', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const t = await issue(db, a, '2027-01-05');
      await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-06T10:00' }, D_('2027-02-25'));
      await recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-02-25' }, D_('2027-02-25')); await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: '2027-02-25' }, D_('2027-02-25'));
      const forfeited = async () => !!(await getDelivery(db, a.ines, t.id)).forfeiture;
      const correct = async (day: string) => { const c = await requestCorrection(db, a.ines, t.id, 'delivery', { delivered_at: `${day}T10:00` }, 'Wrong date', D_('2027-02-26')); await decideCorrection(db, a.asha, c.id, 'approve', '', D_('2027-02-26')); };
      expect(await forfeited()).toBe(true);
      await correct('2027-01-20'); expect(await forfeited()).toBe(false);
      await correct('2027-01-06'); expect(await forfeited()).toBe(true);
      await correct('2027-01-07'); expect(await forfeited()).toBe(true);
      expect((await db.query('select count(*)::int n from vendor_forfeitures where trip_id=$1', [t.id])).rows[0].n).toBe(2);
      const late = await requestCorrection(db, a.ines, t.id, 'delivery', { delivered_at: '2027-02-26T01:00' }, 'After the POD', D_('2027-02-26')); await expectAppError(decideCorrection(db, a.asha, late.id, 'approve', '', D_('2027-02-26')), 'validation', 'delivered_at');
    });
  });
});

describe('money that could be lost or paid twice', () => {
  const extra = { category: 'detention', client_effect: 'charge', client_amount: '1000', vendor_effect: 'charge', vendor_amount: '300', reason: 'Wait', request_key: 'af-1' };
  it('an extra already inside a vendor F&F cannot be paid again on its own', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a);
      const x = await proposeAdjustment(db, a.hari, t.id, extra); await reviewAdjustment(db, a.finch, x.id, 'approve', '', { basis: 'contract', ref: 'C1' });
      await db.query(`update adjustments set decided_at = now() - interval '1 minute' where id=$1`, [x.id]); // one test transaction has one clock
      await pod(db, a, t.id, '2027-01-22', '2027-01-23'); await prep(db, a);
      await expectAppError(payExtra(db, a.finch, x.id, { amount: '300', channel: 'final_settlement', reference: 'UTR-AF', request_key: 'p' }), 'conflict');
    });
  });
  it('a client charge approved after the invoice becomes one debit note and is not billed again', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); await saveSettings(db, a.asha, 'billing', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, { effectiveFromIst: '2020-01-01T00:00' });
      const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23');
      const x = await proposeAdjustment(db, a.hari, t.id, extra); await reviewAdjustment(db, a.finch, x.id, 'approve', '', { basis: 'contract', ref: 'C1' });
      expect((await queue(db, a.finch, 'money-unbilled')).length).toBe(1);
      expect((await db.query(`select 1 from notes where adjustment_id=$1`, [x.id])).rowCount).toBe(0); // never on its own
      await expectAppError(leaveUnbilled(db, a.ines, x.id, 'no'), 'forbidden'); await expectAppError(leaveUnbilled(db, a.finch, x.id, ' '), 'validation', 'reason');
      await expectAppError(leaveUnbilled(db, { ...a.finch, assignedClientIds: [FIX.client.clientB] }, x.id, 'Goodwill'), 'not_found'); // another client's charge
      await leaveUnbilled(db, a.finch, x.id, 'Goodwill'); expect(await queue(db, a.finch, 'money-unbilled')).toHaveLength(0); // and it can still be posted later
      const n = await postAdjustmentCredit(db, a.finch, x.id, { note_date: '2027-01-24' }, D_('2027-01-24'));
      expect(n).toMatchObject({ kind: 'debit', amount_paise: '100000' });
      expect((await db.query('select invoice_id from adjustments where id=$1', [x.id])).rows[0].invoice_id).toBe(n.invoice_id);
      await expectAppError(postAdjustmentCredit(db, a.finch, x.id, { note_date: '2027-01-24' }, D_('2027-01-24')), 'conflict');
      expect(await queue(db, a.finch, 'money-unbilled')).toHaveLength(0);
    });
  });
  it('a manual note can only use a credit from an LR on that same invoice', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); await saveSettings(db, a.asha, 'billing', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, { effectiveFromIst: '2020-01-01T00:00' });
      const t = await issue(db, a), other = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23'); const inv = { id: (await db.query('select invoice_id from invoice_lrs where trip_id=$1 and active', [t.id])).rows[0].invoice_id }; // pod() invoices it
      const credit = async (trip: string) => { const x = await proposeAdjustment(db, a.ines, trip, { category: 'other', client_effect: 'credit', client_amount: '100', vendor_effect: 'none', reason: 'Rebate' } as any); await reviewAdjustment(db, a.finch, x.id, 'approve', '', { basis: 'contract', ref: 'C1' }); return x.id; };
      const note = (adj: string) => proposeNote(db, a.ines, { kind: 'credit', invoice_id: inv.id, amount: '100', note_date: '2027-01-24', reason: 'Rebate', adjustment_id: adj }, D_('2027-01-24'));
      await expectAppError(note(await credit(other.id)), 'validation', 'adjustment_id');
      expect((await note(await credit(t.id))).status).toBe('proposed');
    });
  });
  it('an accepted reimbursable toll becomes a proposed charge that Finance still has to verify', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a);
      const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000', reimbursable_toll: '250' } as any); await submitAdvance(db, a.hari, adv.id);
      const r = (await db.query('select id from reimbursable_actuals where advance_id=$1', [adv.id])).rows[0]; await reviewReimbursable(db, a.finch, r.id, 'accepted');
      const x = (await db.query('select * from adjustments where trip_id=$1', [t.id])).rows; expect(x).toHaveLength(1);
      expect(x[0]).toMatchObject({ status: 'proposed', category: 'fastag_toll', client_effect: 'charge', client_amount_paise: '25000', vendor_effect: 'none' });
      await expectAppError(reviewAdjustment(db, a.finch, x[0].id, 'approve'), 'validation', 'basis');
    });
  });
  it('an advance that bounced after F&F is paid again in full, never short', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await advanced(db, a, 'BOUNCE1');
      await pod(db, a, t.id, '2027-01-22', '2027-01-23'); await approveSettlement(db, a.finch, (await prep(db, a)).id);
      const p = (await db.query(`select p.* from advance_payments p where p.utr='STLUTRBOUNCE1'`)).rows[0]; await returnPayment(db, a.casey, p.id, 'Account closed');
      const again = (amount: string) => recordPayment(db, a.finch, p.batch_id, { vendorId: V.roadFleet, utr: 'BOUNCEAGAIN1', paidOn: TODAY, amount, shortTreatment: 'later' });
      await expectAppError(again('6000'), 'validation', 'amount'); expect((await again('7000')).status).toBe('recorded');
    });
  });
});

describe('the reason reaches whoever sent it', () => {
  it('a rejected invoice shows in the preparer\'s own queue and nobody else\'s', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a); await confirmZeroAdvance(db, a.finch, t.id, 'None');
      await pod(db, a, t.id, '2027-01-22', '2027-01-23', '2027-01-23', false);
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-23', trip_ids: [t.id] }, D_('2027-01-23')); await rejectInvoice(db, a.casey, inv.id, 'Wrong GSTIN');
      expect((await queue(db, a.ines, 'sent-back')).filter((x) => x.href.endsWith(`&again=${inv.id}`))).toMatchObject([{ todo: expect.stringContaining('Wrong GSTIN') }]);
      expect((await queue(db, a.finch, 'sent-back')).some((x) => x.href.includes(inv.id))).toBe(false);
    });
  });
});
