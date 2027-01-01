// Linked-flow gates: invoicing needs a cleared advance and the right POD; vendor F&F needs an issued, ledger-posted client invoice; new trips pause above Rs 1,00,000 of unproven revenue.
import { describe, expect, it } from 'vitest';
import { saveRequisition, submitRequisition, reviewTrip, confirmZeroAdvance, getTrip, listTrips, reviewRequisition, escalateReview, approveCapException } from '../src/lib/trips';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment } from '../src/lib/advances';
import { createInvoice, approveInvoice, rejectInvoice, eligibleLrs, lrBlockers } from '../src/lib/invoices';
import { previewSettlement, prepareSettlement, approveSettlement } from '../src/lib/settlements';
import { approvalQueues } from '../src/lib/approvals';
import { queueRows } from '../src/lib/reports';
import { updateRecord } from '../src/lib/masters/service';
import { paiseToRupees } from '../src/lib/money';
import { podRevenueHold, holdMessage, holdsFor, VENDOR_HOLD_LIMIT_PAISE, CLIENT_HOLD_LIMIT_PAISE } from '../src/lib/podhold';
import { commitAny, previewAny, HISTORY } from '../src/lib/history-import';
import { loadActor } from '../src/lib/access';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, issue, advanced, pod, D_, V, TODAY, EXTRA } from './settlement-helpers';
import type { Db } from '../src/lib/db';

const tripRow = async (db: Db, id: string) => (await db.query('select * from trips where id=$1', [id])).rows[0];
const why = async (db: Db, id: string) => (await lrBlockers(db, await tripRow(db, id))).join(' | ');
const accepted = (db: Db, a: any, id: string) => pod(db, a, id, '2027-01-21', '2027-01-22', '2027-01-22', false);

describe('invoicing needs a cleared advance and the right POD', () => {
  it('no advance record blocks with the exact reason, in the invoice check, the eligible list and the Billing queue; only Finance can confirm zero advance', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a); await accepted(db, a, t.id);
      expect(await why(db, t.id)).toMatch(/No advance has been recorded/);
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [t.id] }, D_('2027-01-22')), 'validation', /No advance has been recorded/);
      expect((await eligibleLrs(db, a.ines)).map((x) => x.id)).not.toContain(t.id);
      expect((await queueRows(db, a.ines, 'blocked', '2027-02-01')).find((r) => r.id === t.id)!.note).toMatch(/No advance has been recorded/);
      await expectAppError(confirmZeroAdvance(db, a.omar, t.id, 'x'), 'forbidden'); await expectAppError(confirmZeroAdvance(db, a.ines, t.id, 'x'), 'forbidden');
      await expectAppError(confirmZeroAdvance(db, a.finch, t.id, ' '), 'validation', 'reason');
      await confirmZeroAdvance(db, a.finch, t.id, 'Owner vehicle, no advance');
      expect(await why(db, t.id)).toBe('');
      expect((await queueRows(db, a.ines, 'ready', '2027-02-01')).map((r) => r.id)).toContain(t.id); expect((await queueRows(db, a.ines, 'blocked', '2027-02-01')).map((r) => r.id)).not.toContain(t.id);
      expect((await eligibleLrs(db, a.ines)).map((x) => x.id)).toContain(t.id);
      expect((await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [t.id] }, D_('2027-01-22'))).status).toBe('pending_approval');
    });
  });

  it('a draft, returned, unpaid or reopened advance blocks; revision and payment clear it; approval rechecks; withdrawing a zero confirmation blocks again', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a); const lr = t.lr_no;
      const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' });
      expect(await why(db, t.id)).toMatch(/advance is a draft/); await submitAdvance(db, a.omar, adv.id);
      expect(await why(db, t.id)).toMatch(/advance is with Finance/);
      await financeDecide(db, a.finch, adv.id, 'return', 'Wrong beneficiary');
      expect(await why(db, t.id)).toMatch(/Trip Approval was reopened/); // the LR is not issued-and-clear while it is back with Trip Approval
      await reviewTrip(db, a.hari, t.id, 'approve');
      expect(await why(db, t.id)).toMatch(/advance was returned and has not been revised and paid/);
      await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.omar, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
      expect(await why(db, t.id)).toMatch(/approved but not on a payment sheet/);
      const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b.id, 'verify');
      expect(await why(db, t.id)).toMatch(/verified but not yet paid/);
      await recordPayment(db, a.finch, b.id, { vendorId: V.roadFleet, utr: `GATE${Date.now()}`.slice(0, 14), paidOn: TODAY, amount: '7000' });
      await accepted(db, a, t.id);
      expect(await why(db, t.id)).toBe(''); expect((await tripRow(db, t.id)).lr_no).toBe(lr);
      expect((await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [t.id] }, D_('2027-01-22'))).status).toBe('pending_approval');

      // approval rechecks: Finance confirmed zero, an invoice was drafted, then an advance was requested after all
      const z = await issue(db, a); await accepted(db, a, z.id); await confirmZeroAdvance(db, a.finch, z.id, 'none');
      const draft = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [z.id] }, D_('2027-01-22'));
      await saveAdvance(db, a.omar, z.id, { cash_trf: '7000' }); // withdraws the zero confirmation
      expect((await tripRow(db, z.id)).advance_zero_at).toBeNull();
      await expectAppError(approveInvoice(db, a.casey, draft.id, D_('2027-01-22')), 'validation', /advance is a draft/);
    });
  });

  it('the accepted POD must be of the type the client requires', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a); await accepted(db, a, t.id); await confirmZeroAdvance(db, a.finch, t.id, 'none');
      expect(await why(db, t.id)).toBe(''); // hard-copy client, physical receipt recorded
      await db.query(`update clients set pod_mode='soft' where id=$1`, [FIX.client.buildco]); // the client now requires a soft copy; this POD was accepted as hard copy
      expect(await why(db, t.id)).toMatch(/requires a soft-copy POD, but this POD was accepted as hard-copy/);
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [t.id] }, D_('2027-01-22')), 'validation', /soft-copy POD/);
    });
  });
});

describe('vendor F&F needs an issued, ledger-posted client invoice', () => {
  const lines = async (db: Db, a: any, id: string) => { const p = await previewSettlement(db, a.ines, V.roadFleet, '2027-01'); return { in: p.lines.some((l: any) => l.trip_id === id), ex: p.excluded.find((x: any) => x.trip_id === id) }; };
  it('no invoice, a draft, a rejected invoice and an unposted invoice each exclude the LR with the reason; an issued posted invoice admits it without any receipt', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await advanced(db, a, 'GATE0001'); await accepted(db, a, t.id);
      expect((await lines(db, a, t.id)).ex).toMatchObject({ code: 'invoice_pending', reason: expect.stringMatching(/no client invoice/i) });
      const draft = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [t.id] }, D_('2027-01-22'));
      expect((await lines(db, a, t.id)).ex!.reason).toMatch(/draft awaiting approval/);
      await rejectInvoice(db, a.casey, draft.id, 'Wrong selection');
      expect((await lines(db, a, t.id)).ex!.reason).toMatch(/was rejected/);
      const inv = await approveInvoice(db, a.casey, (await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [t.id] }, D_('2027-01-22'))).id, D_('2027-01-22'));
      const posted = (await db.query(`select entry_type, amount_paise::text a from ledger_entries where source_key=$1`, [`inv:${inv.id}`])).rows;
      expect(posted).toEqual([{ entry_type: 'invoice', a: String(inv.gross_paise) }]); // posted once, when issued
      const r = await lines(db, a, t.id); expect(r.in).toBe(true); expect(r.ex).toBeUndefined(); // no receipt is needed: collections are separate
      // prepare, then the invoice stops being issued: the stale preview cannot release payment
      const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01'));
      await db.query(`update invoice_lrs set active=false where invoice_id=$1`, [inv.id]); // approved invoices are frozen; this is the only way a link can lapse
      await expectAppError(approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02')), 'conflict', /can no longer be settled: .*invoice/);
    });
  });
});

describe('the POD revenue hold: Rs 1,00,000 per vendor, Rs 25,00,000 per client', () => {
  const REQ = (n: string) => ({ hard_lr_ref: `HOLD-${n}-${Date.now()}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: `Hold ${n}`, tonnes: '10', transit_days: '2', extra: EXTRA });
  /** An issued LR awaiting its POD with exactly `paise` of recorded ex-GST revenue: a copy of a real issued LR with the revenue replaced. */
  async function lrWith(db: Db, paise: bigint, n: string, vendorId?: string) {
    await db.query(`insert into trips select (jsonb_populate_record(null::trips, to_jsonb(t) || jsonb_build_object('id', gen_random_uuid(), 'hard_lr_ref', $2::text, 'lr_no', $3::text, 'trip_no', $4::text, 'quote', jsonb_set(t.quote, '{components,revenue}', to_jsonb($5::text))) || case when $6::text is null then '{}'::jsonb else jsonb_build_object('billing_vendor_id', $6::text) end)).* from trips t where t.id=$1`,
      [FIX.trip.lrA, `HOLDCLONE-${n}`, `HOLD-LR-${n}`, `HOLD-T-${n}`, paise.toString(), vendorId ?? null]);
  }
  const vendorOfV1 = async (db: Db) => (await db.query('select billing_vendor_id id from trips where id=$1', [FIX.trip.lrA])).rows[0].id as string;
  const awaiting = async (db: Db) => { const v = await vendorOfV1(db); return (await podRevenueHold(db, FIX.orgA)).lrs.filter((l) => l.vendor_id === v).reduce((s, l) => s + l.revenue, 0n); };
  const block = async (db: Db) => holdsFor(await podRevenueHold(db, FIX.orgA), FIX.client.buildco, await vendorOfV1(db))[0];
  const held = async (db: Db) => !!(await block(db));

  it('is above the limit only: Rs 99,999.99 and Rs 1,00,000 pass, Rs 1,00,000.01 blocks manual creation; saving and submitting existing work still works', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const base = await awaiting(db); expect(base).toBeLessThan(VENDOR_HOLD_LIMIT_PAISE - 100n);
      const existing = await saveRequisition(db, a.omar, REQ('existing'));
      for (const [i, [delta, blocked]] of ([[-1n, false], [0n, false], [1n, true]] as const).entries()) {
        await db.query(`savepoint s${i}`);
        await lrWith(db, VENDOR_HOLD_LIMIT_PAISE + delta - base, String(i));
        expect(await awaiting(db)).toBe(VENDOR_HOLD_LIMIT_PAISE + delta);
        if (blocked) {
          await expectAppError(saveRequisition(db, a.omar, REQ('new')), 'conflict', /New trips are on hold/);
          expect(holdMessage((await block(db))!, a.omar)).not.toMatch(/₹/); // Operations sees no amounts
          expect(holdMessage((await block(db))!, a.hari)).toMatch(/₹1,00,000\.01/); // the Operations Head does
          const e = await expectAppError(saveRequisition(db, a.omar, REQ('new2')), 'conflict', /HOLD-LR-2/); expect(e).toBeTruthy(); // names the blocking LR
          await saveRequisition(db, a.omar, { ...REQ('existing'), hard_lr_ref: existing.hard_lr_ref, consignee: 'Edited while on hold' }, { id: existing.id }); // existing records stay workable
          await submitRequisition(db, a.omar, existing.id);
        } else expect((await saveRequisition(db, a.omar, REQ(`ok${i}`))).status).toBe('draft');
        await db.query(`rollback to savepoint s${i}`);
      }
    });
  });

  it('a client is held only above Rs 25,00,000, and another vendor\u2019s LRs do not hold this vendor', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const clientTotal = (await podRevenueHold(db, FIX.orgA)).lrs.filter((l) => l.client_id === FIX.client.buildco).reduce((s, l) => s + l.revenue, 0n);
      await lrWith(db, CLIENT_HOLD_LIMIT_PAISE - clientTotal, 'other', FIX.vendor.unregFleet);
      expect((await saveRequisition(db, a.omar, REQ('at-client-limit'))).status).toBe('draft');
      await lrWith(db, 1n, 'over', FIX.vendor.unregFleet);
      await expectAppError(saveRequisition(db, a.omar, REQ('over-client-limit')), 'conflict', /on hold for client/);
    });
  });

  it('a limit set on the vendor or the client replaces the standard one', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const vendor = await vendorOfV1(db); const total = await awaiting(db); expect(total > 0n).toBe(true);
      await updateRecord(db, a.asha, 'vendor', vendor, { hold_limit_paise: paiseToRupees(total) });
      expect(await held(db)).toBe(false); // at the limit is not above it
      await updateRecord(db, a.asha, 'vendor', vendor, { hold_limit_paise: paiseToRupees(total - 1n) });
      await expectAppError(saveRequisition(db, a.omar, REQ('own-vendor-limit')), 'conflict', /on hold for vendor/);
      await updateRecord(db, a.asha, 'vendor', vendor, { hold_limit_paise: '' });
      await updateRecord(db, a.asha, 'client', FIX.client.buildco, { hold_limit_paise: '0' });
      await expectAppError(saveRequisition(db, a.omar, REQ('own-client-limit')), 'conflict', /on hold for client/);
    });
  });

  it('lifts when PODs are accepted, not when an invoice is issued; the same hold stops a CSV batch before anything is created', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const real = await advanced(db, a, 'GATE0002'); // issued, advance paid, awaiting POD
      const revenue = BigInt((await tripRow(db, real.id)).quote.components.revenue);
      const base = await awaiting(db);
      await lrWith(db, VENDOR_HOLD_LIMIT_PAISE + 1n - base, 'csv'); // total is now Rs 1,00,000.01
      expect(await held(db)).toBe(true);
      const H = HISTORY.daily_trips.cols.map((c) => c.h);
      const csv = (n: string) => Buffer.from([H, H.map((h) => ({ hard_lr_ref: `DLYH-${n}-${Date.now()}`, trip_date: '2027-01-20', client_name: 'BuildCo', vehicle_no: 'DL01AB0001', from_place: 'Delhi', to_place: 'Jaipur', consignee: `Hold site ${n}`, tonnes: '10', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', consignee_address: '9 Synthetic Site Rd' } as Record<string, string>)[h] ?? '')].map((r) => r.join(',')).join('\n'));
      const trips0 = (await db.query('select count(*)::int n from trips')).rows[0].n;
      const blocked = await previewAny(db, a.omar, { master: 'daily_trips', filename: 'h.csv', bytes: csv('1') }); expect(blocked.errors).toBe(1); expect(JSON.stringify(blocked)).toMatch(/New trips are on hold for vendor/); // the row says why
      // a different invoice does not lift it: only the required POD does
      await accepted(db, a, real.id); // accepting this LR's POD removes its revenue
      expect(await awaiting(db)).toBe(VENDOR_HOLD_LIMIT_PAISE + 1n - revenue); expect(await held(db)).toBe(false); // lifted automatically
      const p = await previewAny(db, a.omar, { master: 'daily_trips', filename: 'h2.csv', bytes: csv('2') }); expect(p.errors).toBe(0);
      // the total crosses the limit between preview and commit: the whole batch is refused, nothing is created
      await lrWith(db, revenue + 5n, 'cross'); expect(await held(db)).toBe(true);
      await expectAppError(commitAny(db, a.omar, p.batchId as string), 'conflict', /New trips are on hold/);
      expect((await db.query('select count(*)::int n from trips')).rows[0].n).toBe(trips0 + 1); // only the clone LR inserted after the count; no CSV trip was created
    });
  });
});

describe('a reopened trip: re-confirmation validates placement and the right roles see it', () => {
  it('a lapsed permit refuses re-confirmation on vehicle_id, keeping the LR; fixing it lets the same LR be re-confirmed', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a); const lr = t.lr_no;
      const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.omar, adv.id); await financeDecide(db, a.finch, adv.id, 'return', 'Wrong beneficiary');
      expect((await tripRow(db, t.id)).status).toBe('trip_submitted');
      await db.query(`update vehicles set permit_valid_to='2027-01-01' where id=$1`, [FIX.vehicle.v1]); // lapses before the trip date
      await expectAppError(reviewTrip(db, a.hari, t.id, 'approve'), 'validation', 'vehicle_id');
      expect(await tripRow(db, t.id)).toMatchObject({ status: 'trip_submitted', lr_no: lr });
      await db.query(`update vehicles set permit_valid_to='2027-12-31' where id=$1`, [FIX.vehicle.v1]);
      expect(await reviewTrip(db, a.hari, t.id, 'approve')).toMatchObject({ status: 'issued', lr_no: lr });
    });
  });

  it('the creator, in-scope manager, Operations Head, Finance and Administrator can open it and find it under Trip Approval; an out-of-scope manager cannot', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = { ...(await actors(db)), south: await loadActor(db, FIX.emp.manager_south) }; await settings(db, a);
      const t = await issue(db, a);
      const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.omar, adv.id); await financeDecide(db, a.finch, adv.id, 'return', 'Wrong beneficiary');
      const listed = async (who: any) => (await listTrips(db, who, { stage: 'trip', limit: 200 }) as any).rows.some((r: any) => r.id === t.id);
      for (const who of [a.omar, a.north, a.hari, a.finch, a.asha]) {
        expect(await listed(who), who.role).toBe(true);
        expect((await getTrip(db, who, t.id) as any).trip.lr_no).toBe(t.lr_no);
      }
      expect(await listed(a.south)).toBe(false);
      await expectAppError(getTrip(db, a.south, t.id), 'not_found');
      await expectAppError(reviewTrip(db, a.south, t.id, 'approve'), 'not_found');
    });
  });
});

describe('a returned requisition', () => {
  it('shows the reviewer\u2019s comment on the requisitioner\u2019s to-do list', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await saveRequisition(db, a.omar, { hard_lr_ref: `RET-${Date.now()}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'Return note', tonnes: '10', transit_days: '2', extra: EXTRA });
      await submitRequisition(db, a.omar, t.id);
      await reviewRequisition(db, a.asha, t.id, 'return', 'Margin too thin, renegotiate the vendor cost');
      const items = (await approvalQueues(db, a.omar)).find((q) => q.key === 'trip-returned')!.items;
      expect(items.find((i) => i.href.includes(t.id))?.sub).toMatch(/Margin too thin/);
    });
  });
});

describe('a return goes back one step', () => {
  it('Administrator to the Manager who sent it up, then the Manager to the Executive; nothing can be approved while it is back', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await saveRequisition(db, a.omar, { hard_lr_ref: `CHAIN-${Date.now()}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'Chain', tonnes: '10', transit_days: '2', extra: EXTRA });
      await submitRequisition(db, a.omar, t.id);
      await escalateReview(db, a.north, t.id, 'Needs a look'); await escalateReview(db, a.hari, t.id, 'Margin');
      expect(await reviewRequisition(db, a.asha, t.id, 'return', 'Head to recheck')).toMatchObject({ status: 'requisition_submitted', review_level: 'operations_head' });
      await expectAppError(reviewRequisition(db, a.asha, t.id, 'approve'), 'conflict', /returned/);
      await expectAppError(approveCapException(db, a.asha, t.id, 'no'), 'conflict', /returned/);
      expect(await reviewRequisition(db, a.hari, t.id, 'return', 'Manager to recheck')).toMatchObject({ status: 'requisition_submitted', review_level: 'manager' });
      expect((await reviewRequisition(db, a.north, t.id, 'return', 'Fix the rate')).status).toBe('requisition_returned');
      await expectAppError(approveCapException(db, a.asha, t.id, 'no'), 'conflict', /back with the requisitioner/);
    });
  });
});
