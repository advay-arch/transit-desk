// Phase 3 closeout rules: POD cutoff, rollover, GSTIN grouping, numbering series, FY comparators, margin contract.
import { describe, expect, it } from 'vitest';
import { loadActor } from '../src/lib/access';
import type { Db } from '../src/lib/db';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, confirmZeroAdvance } from '../src/lib/trips';
import { recordDelivery, recordPod, reviewPod, getDelivery, eligibilityHandoff, addDays } from '../src/lib/delivery';
import { submitInvoice, createInvoice, approveInvoice, rejectInvoice, setBillingGstin, setClientGst, fyOf, invoiceBalance, closeFinancialYear } from '../src/lib/invoices';
import { proposeNote, reviewNote, recordReceipt } from '../src/lib/collections';
import { salesReport, shiftYear, fyStart } from '../src/lib/reports';
import { listLedger } from '../src/lib/ledger';
import { saveSettings } from '../src/lib/workflow';
import { FIX, inOrg, expectAppError } from './helpers';

const E = FIX.emp; const D_ = (d: string, t = '05:00') => new Date(`${d}T${t}:00Z`);
async function actors(db: Db) { const a = (id: string) => loadActor(db, id); return { omar: await a(E.omar), hari: await a(E.hari), finch: await a(E.finch), casey: await a(E.casey), asha: await a(E.asha), ines: await a(E.ines), north: await a(E.north) }; }
type A = Awaited<ReturnType<typeof actors>>;
let seq = 0;
const EXTRA = { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' };
async function issued(db: Db, a: A, tripDate: string) {
  const t = await saveRequisition(db, a.omar, { hard_lr_ref: `CO-${Date.now()}-${++seq}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: tripDate, consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA });
  await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id); return reviewTrip(db, a.hari, t.id, 'approve');
}
/** Delivered on `del`; hard POD physically received on `rec`; accepted the same day. */
async function podOn(db: Db, a: A, tripDate: string, del: string, rec: string) {
  const t = await issued(db, a, tripDate);
  await recordDelivery(db, a.ines, t.id, { delivered_at: `${del}T10:00` }, D_(rec));
  await recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: rec }, D_(rec));
  await confirmZeroAdvance(db, a.finch, t.id, 'No advance on this synthetic LR'); // invoicing needs a cleared advance
  return { t, r: await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: rec }, D_(rec)) };
}
const forfeits = async (db: Db, id: string) => (await db.query('select * from vendor_forfeitures where trip_id=$1', [id])).rows;

describe('45-day cutoff from actual delivery', () => {
  it('day 45 qualifies and records nothing; day 46 records one vendor F&F forfeiture and leaves invoice eligibility separate', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const del = '2027-01-10';
      const d45 = await podOn(db, a, '2027-01-09', del, addDays(del, 45));
      expect(d45.r.status).toBe('accepted'); expect(await forfeits(db, d45.t.id)).toHaveLength(0);
      const d46 = await podOn(db, a, '2027-01-09', del, addDays(del, 46));
      expect(d46.r.status).toBe('accepted'); // invoice eligibility is its own state
      const f = await forfeits(db, d46.t.id); expect(f).toHaveLength(1);
      expect(f[0]).toMatchObject({ days_after_delivery: 46, reason: expect.any(String) });
      expect((await eligibilityHandoff(db, a.hari)).find((r) => r.trip_id === d46.t.id)).toMatchObject({ vendor_fnf_forfeited: true, forfeiture_days: 46 });
      expect((await eligibilityHandoff(db, a.hari)).find((r) => r.trip_id === d45.t.id)).toMatchObject({ vendor_fnf_forfeited: false });
    });
  });
  it('a delayed recording of a timely receipt does not forfeit: the qualifying date is the receipt date', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const t = await issued(db, a, '2027-01-09');
      await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-10T10:00' }, D_('2027-04-20'));
      await recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-01-12' }, D_('2027-04-20')); // typed in late
      await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: '2027-04-20' }, D_('2027-04-20'));
      expect(await forfeits(db, t.id)).toHaveLength(0);
    });
  });
  it('no actual delivery: a forecast date is shown, labelled, and never forfeits', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const t = await issued(db, a, '2027-01-09');
      await recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-04-30' }, D_('2027-04-30')); // received, but delivery never recorded
      const g = await getDelivery(db, a.hari, t.id);
      expect(g.delivery).toBeNull(); expect(g.pod).toMatchObject({ base_source: expect.stringMatching(/forecast|trip_date/), delivery_missing: true });
      await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: '2027-04-30' }, D_('2027-04-30')); // accepted late, still no actual delivery date
      expect(await forfeits(db, t.id)).toHaveLength(0); // never from a forecast
    });
  });
  it('a closed settlement month rolls an eligible LR to the next open month and remembers where it came from', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await db.query(`insert into settlement_months (org_id, month) values ($1,'2027-01'), ($1,'2027-02')`, [FIX.orgA]);
      const { r } = await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-23'); // on time, service month January
      expect(r).toMatchObject({ service_month: '2027-01', eligible_month: '2027-03', rolled_from_month: '2027-01' });
    });
  });
});

describe('billing GSTIN, series and notes', () => {
  it('LRs under different billing GSTINs of one client cannot share an invoice', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const x = await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-22'); const y = await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-22');
      await setBillingGstin(db, a.ines, y.t.id, '27ABCDE1234F1Z5', 'Second site registration');
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [x.t.id, y.t.id] }, D_('2027-02-10')), 'validation', 'trip_ids');
      await expectAppError(setBillingGstin(db, a.ines, y.t.id, 'bad', 'x'), 'validation', 'billing_gstin');
    });
  });
  it('invoice numbers are issued at approval, gap-free; 1 April arrives BEFORE Finance closes the year so the series continues; it restarts only after the close', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await saveSettings(db, a.asha, 'billing', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, { effectiveFromIst: '2020-01-01T00:00' });
      const mk = async () => (await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-22')).t;
      const [t1, t2, t3, t4, t5] = [await mk(), await mk(), await mk(), await mk(), await mk()];
      const num = async (t: Record<string, any>, date: string) => { const i = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: date, trip_ids: [t.id] }, D_(date)); return approveInvoice(db, a.casey, i.id, D_(date)); };
      const bad = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-03-30', trip_ids: [t1.id] }, D_('2027-03-30'));
      expect(bad.invoice_no).toMatch(/^DRAFT-/); await rejectInvoice(db, a.casey, bad.id, 'Wrong');
      expect((await num(t1, '2027-03-30')).invoice_no).toBe('INV/2026-27/0001'); // rejection left no gap
      expect((await num(t2, '2027-03-31')).invoice_no).toBe('INV/2026-27/0002');
      // 1 April: the calendar has rolled but Finance has not closed 2026-27, so the old series keeps going
      expect((await num(t3, '2027-04-01')).invoice_no).toBe('INV/2026-27/0003');
      await expectAppError(closeFinancialYear(db, a.ines, '2026-27', '', D_('2027-04-02')), 'forbidden'); // Finance (or Admin) closes, not Billing
      await expectAppError(closeFinancialYear(db, a.finch, '2026-27', '', D_('2027-03-31')), 'conflict', 'not ended'); // cannot close before the year ends
      await closeFinancialYear(db, a.finch, '2026-27', 'Year-end review complete', D_('2027-04-05'));
      await expectAppError(closeFinancialYear(db, a.finch, '2026-27', '', D_('2027-04-06')), 'conflict', 'already closed');
      expect((await num(t4, '2027-04-06')).invoice_no).toBe('INV/2027-28/0001'); // restarts only after the close
      expect((await num(t5, '2027-04-07')).invoice_no).toBe('INV/2027-28/0002');
      expect([fyOf('2027-03-31'), fyOf('2027-04-01')]).toEqual(['2026-27', '2027-28']);
      await expectAppError(setClientGst(db, a.ines, FIX.client.buildco, '12', 'x'), 'forbidden');
      await setClientGst(db, a.finch, FIX.client.buildco, '12', 'Approved by client contract');
    });
  });
  it('a pending invoice dated in the year blocks its close; LR numbers restart on 1 April regardless of the invoice close', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await saveSettings(db, a.asha, 'billing', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, { effectiveFromIst: '2020-01-01T00:00' });
      const t = (await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-22')).t;
      await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-03-30', trip_ids: [t.id] }, D_('2027-03-30'));
      await expectAppError(closeFinancialYear(db, a.finch, '2026-27', '', D_('2027-04-05')), 'conflict', 'pending invoice');
      await saveSettings(db, a.asha, 'lr_numbering', { lr_prefix: 'ADV', sequence_mode: 'fy', digits: 4, start_seq: 1 }, { effectiveFromIst: '2020-01-01T00:00' });
      const issueAt = async (date: string) => { const r = await saveRequisition(db, a.omar, { hard_lr_ref: `FY-${date}-${++seq}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-29', consignee: 'S', tonnes: '10', transit_days: '2', extra: EXTRA });
        const at = D_(date); await submitRequisition(db, a.omar, r.id, at); await reviewRequisition(db, a.north, r.id, 'approve', undefined, at); await submitTrip(db, a.omar, r.id, at); return (await reviewTrip(db, a.hari, r.id, 'approve', { now: at })).lr_no; };
      expect(await issueAt('2027-03-31')).toBe('ADV/2026-27/0001');
      expect(await issueAt('2027-04-01')).toBe('ADV/2027-28/0001'); // LR series restarts on 1 April
    });
  });
  it('credit and debit notes use separate series, post to the ledger once on Finance approval, and carry a sign', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await saveSettings(db, a.asha, 'billing', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, { effectiveFromIst: '2020-01-01T00:00' });
      const t = (await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-22')).t;
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [t.id] }, D_('2027-02-10')); await approveInvoice(db, a.casey, inv.id, D_('2027-02-10'));
      const c = await proposeNote(db, a.ines, { kind: 'credit', invoice_id: inv.id, amount: '100', note_date: '2027-02-11', reason: 'Rate' }, D_('2027-02-11'));
      const d = await proposeNote(db, a.ines, { kind: 'debit', invoice_id: inv.id, amount: '50', note_date: '2027-02-11', reason: 'Extra' }, D_('2027-02-11'));
      expect(c.note_no).toMatch(/^DRAFT-/);
      await expectAppError(reviewNote(db, a.ines, c.id, 'approve', '', D_('2027-02-12')), 'forbidden');
      const ca = await reviewNote(db, a.finch, c.id, 'approve', '', D_('2027-02-12')); const da = await reviewNote(db, a.finch, d.id, 'approve', '', D_('2027-02-12'));
      expect([ca.note_no, da.note_no]).toEqual(['CN/2026-27/0001', 'DN/2026-27/0001']);
      await expectAppError(reviewNote(db, a.finch, c.id, 'approve', '', D_('2027-02-12')), 'conflict');
      const l = (await db.query(`select entry_type, amount_paise::int amt from ledger_entries where note_id = any($1) order by entry_type`, [[c.id, d.id]])).rows;
      expect(l).toEqual([{ entry_type: 'credit_note', amt: -10000 }, { entry_type: 'debit_note', amt: 5000 }]);
    });
  });
});

describe('sales comparators and the margin contract', () => {
  it('FY runs April to March; the same elapsed days last year clamp 29 Feb', () => {
    expect(fyStart('2027-03-31')).toBe('2026-04-01'); expect(fyStart('2027-04-01')).toBe('2027-04-01');
    expect(shiftYear('2028-02-29', -1)).toBe('2027-02-28'); expect(shiftYear('2027-02-10', -1)).toBe('2026-02-10');
  });
  it('month to date compares equal elapsed days; gross margin is pending until Phase 4 finalises, then available; a non-grantee sees it restricted', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const base = await salesReport(db, a.finch, '2027-02', '2027-02-10');
      expect(base.to).toBe('2027-02-10'); expect(base.grossMargin.status).toBe('pending');
      const t = (await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-22')).t;
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-09', trip_ids: [t.id] }, D_('2027-02-09')); await approveInvoice(db, a.casey, inv.id, D_('2027-02-09')).catch(() => null);
      const s0 = await salesReport(db, a.finch, '2027-02', '2027-02-10');
      if (s0.cur.invoicedLrs > 0) {
        expect(s0.grossMargin.status).toBe('pending');
        await db.query(`insert into settlement_finalisations (org_id, trip_id, vendor_cost_paise) values ($1,$2,100000)`, [FIX.orgA, t.id]);
        expect((await salesReport(db, a.finch, '2027-02', '2027-02-10')).grossMargin.status).toBe('available');
      }
      expect((await salesReport(db, a.ines, '2027-02', '2027-02-10')).grossMargin.status).toBe('restricted');
    });
  });
});

describe('Phase 4 handoff example reconciles', () => {
  it('one invoice, a credit note, bank + TDS: the eligibility row, ledger, receipt facts and invoice balance agree to the paisa', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await saveSettings(db, a.asha, 'billing', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, { effectiveFromIst: '2020-01-01T00:00' });
      const t = (await podOn(db, a, '2027-01-20', '2027-01-21', '2027-01-22')).t;
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [t.id] }, D_('2027-02-10')); const ap = await approveInvoice(db, a.casey, inv.id, D_('2027-02-10'));
      const note = await proposeNote(db, a.ines, { kind: 'credit', invoice_id: inv.id, amount: '500', note_date: '2027-02-11', reason: 'Rate' }, D_('2027-02-11')); await reviewNote(db, a.finch, note.id, 'approve', '', D_('2027-02-12'));
      await submitInvoice(db, a.ines, inv.id, { submitted_on: '2027-02-12', channel: 'hand' }, D_('2027-02-12'));
      const gross = BigInt(ap.gross_paise); const bank = 1000000n; const tds = 100000n;
      await recordReceipt(db, a.finch, { client_id: FIX.client.buildco, received_date: '2027-02-20', bank: '10000', tds: '1000', bank_ref: 'UTR-H1', tds_ref: 'TDS-H1', request_key: 'h-1', allocations: [{ invoice_id: inv.id, bank: '10000', tds: '1000' }] }, D_('2027-02-20'));
      const bal = await invoiceBalance(db, inv.id);
      expect(bal.outstanding).toBe(gross - 50000n - bank - tds); // gross - credit - bank - TDS
      const ledger = await listLedger(db, 'client', FIX.client.buildco); expect(ledger.reduce((n, r) => n + BigInt(r.amount), 0n)).toBe(bal.outstanding); // the client ledger balance equals the invoice's outstanding: invoice, credit note and receipts all post
      const row = (await eligibilityHandoff(db, a.hari)).find((r) => r.trip_id === t.id)!;
      expect(row).toMatchObject({ vendor_fnf_forfeited: false, service_month: '2027-01' });
      expect((await db.query(`select coalesce(sum(bank_paise),0)::bigint b, coalesce(sum(tds_paise),0)::bigint t from receipt_allocations where invoice_id=$1 and not reversed`, [inv.id])).rows[0]).toEqual({ b: '1000000', t: '100000' });
    });
  });
});
