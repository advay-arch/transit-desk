import { describe, expect, it } from 'vitest';
import { loadActor } from '../src/lib/access';
import type { Db } from '../src/lib/db';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, getTrip } from '../src/lib/trips';
import { saveAdvance, submitAdvance, financeDecide } from '../src/lib/advances';
import { recordDelivery } from '../src/lib/delivery';
import { FIX, inOrg, expectAppError } from './helpers';

const E = FIX.emp;
const EXTRA = { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' };
let n = 0;
const BASE = (over: any = {}) => ({ hard_lr_ref: `ITLA-${Date.now()}-${++n}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA, ...over });
async function actors(db: Db) { const a = (id: string) => loadActor(db, id); return { omar: await a(E.omar), north: await a(E.north), hari: await a(E.hari), finch: await a(E.finch), ines: await a(E.ines) }; }
const kinds = async (db: Db, a: any, id: string) => (await getTrip(db, a.hari, id)).events.map((e: any) => e.kind);

describe('indent -> trip -> LR -> advance', () => {
  it('a trip returned at Trip Approval goes back to its indent; it is corrected and approved again before one LR is issued', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE());
      await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id);
      await reviewTrip(db, a.hari, t.id, 'return', { reason: 'Consignee address is wrong' });
      expect((await getTrip(db, a.hari, t.id)).trip).toMatchObject({ status: 'requisition_submitted', review_level: 'manager' }); // one step back, to the Manager
      await reviewRequisition(db, a.north, t.id, 'return', 'Consignee address is wrong');
      expect((await getTrip(db, a.hari, t.id)).trip.status).toBe('requisition_returned');
      await expectAppError(submitTrip(db, a.omar, t.id), 'conflict'); // no direct trip resubmit
      await expectAppError(saveRequisition(db, a.finch, BASE(), { id: t.id }), 'forbidden'); // only the owner corrects the indent
      await saveRequisition(db, a.omar, BASE({ hard_lr_ref: t.hard_lr_ref, consignee: 'BuildCo Site 2' }), { id: t.id });
      await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id);
      const out = await reviewTrip(db, a.hari, t.id, 'approve');
      expect(out.status).toBe('issued'); expect(out.lr_no).toBeTruthy(); expect(out.consignee).toBe('BuildCo Site 2');
      expect(await kinds(db, a, t.id)).toEqual(['created', 'requisition_submitted', 'requisition_approved', 'trip_submitted', 'returned_to_reviewer', 'requisition_returned', 'edited', 'requisition_submitted', 'requisition_approved', 'trip_submitted', 'lr_issued']);
      await expectAppError(reviewTrip(db, a.hari, t.id, 'approve'), 'conflict'); // a replayed approval cannot issue a second LR
    });
  });

  it('a returned advance reopens Trip Approval on the same record: same LR, no progression, no second advance, then the advance is revised and approved', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE());
      await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id);
      const lr = (await reviewTrip(db, a.hari, t.id, 'approve')).lr_no as string;
      const notices = async () => (await db.query(`select count(*)::int n from notifications where event_key=$1`, [`trip.created:${t.id}`])).rows[0].n;
      const before = await notices(); expect(before).toBeGreaterThan(0);
      const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.omar, adv.id);
      await financeDecide(db, a.finch, adv.id, 'return', 'Wrong beneficiary');
      const back = (await getTrip(db, a.hari, t.id)).trip;
      expect(back.status).toBe('trip_submitted'); expect(back.lr_no).toBe(lr);
      await expectAppError(recordDelivery(db, a.ines, t.id, {} as any), 'conflict'); // delivery, POD and invoicing need an issued trip
      await expectAppError(saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }), 'conflict', 're-confirm'); // revise only after re-confirmation
      await expectAppError(reviewTrip(db, a.hari, t.id, 'return', { reason: 'x' }), 'conflict'); // an issued LR cannot go back to the indent
      await expectAppError(reviewTrip(db, a.omar, t.id, 'approve'), 'forbidden'); // maker cannot re-confirm
      const again = await reviewTrip(db, a.hari, t.id, 'approve');
      expect(again.status).toBe('issued'); expect(again.lr_no).toBe(lr);
      const rev = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }); expect(rev.id).toBe(adv.id); // the same advance, revised
      expect((await submitAdvance(db, a.omar, rev.id)).status).toBe('finance_review'); // back with Finance for the normal routing
      expect((await db.query('select count(*)::int n from advances where trip_id=$1', [t.id])).rows[0].n).toBe(1);
      expect(await notices()).toBe(before); // re-confirming sends no second "LR issued" notice
      expect(await kinds(db, a, t.id)).toEqual(expect.arrayContaining(['advance_returned_reopened', 'advance_reapproved']));
    });
  });
});
