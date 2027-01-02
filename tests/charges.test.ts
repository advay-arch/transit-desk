import { describe, it, expect } from 'vitest';
import { inOrg, expectAppError } from './helpers';
import { loadActor } from '@/lib/access';
import { FIX } from '@/lib/fixtures';
import { saveRequisition, reviewRequisition, submitTrip, reviewTrip } from '@/lib/trips';
import { buildQuote } from '@/lib/pricing';

const EXTRA = { consignee_address: 'Plot 4, Jaipur', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-19', eway_bill: '123456789012', container_number: 'C1', seal_number: 'S1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' };
const BASE = (over: any) => ({ client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA, ...over });

describe('additional charges', () => {
  it('are always a cost, billed only for the claimable amount, and never raise the advance', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = { finch: await loadActor(db, FIX.emp.finch), omar: await loadActor(db, FIX.emp.hari) }; // charges are kept only from someone who may see the vendor cost
      const q = async (charges: Record<string, string>, ref: string) => buildQuote(db, a.finch, await saveRequisition(db, a.omar, BASE({ hard_lr_ref: ref, charges })));
      const none = await q({}, 'CHG-0');
      const absorbed = await q({ unloading: '500' }, 'CHG-1');
      const part = await q({ unloading: '500', 'claim.unloading': '300' }, 'CHG-2');
      const n = (x: string) => BigInt(x);
      expect(absorbed.components.revenue).toBe(none.components.revenue);
      expect(n(absorbed.components.margin)).toBe(n(none.components.margin) - 50000n);
      expect(n(part.components.revenue)).toBe(n(none.components.revenue) + 30000n);
      expect(n(part.components.margin)).toBe(n(none.components.margin) - 20000n);
      expect(part.components.charges).toEqual({ unloading: '30000' });
      expect(part.components.extraCost).toEqual({ unloading: '50000' });
      expect(absorbed.advance!.target).toBe(none.advance!.target);
      expect(part.advance!.target).toBe(none.advance!.target);
      await expectAppError(saveRequisition(db, a.omar, BASE({ hard_lr_ref: 'CHG-3', charges: { unloading: '500', 'claim.unloading': '' } })), 'validation', 'charges.claim.unloading');
    });
  });
});

describe('the manager cost break-up', () => {
  it('advance = % of freight, diesel and other, plus the rest in full; goes to Finance on LR issue', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const L = (id: string) => loadActor(db, id);
      const [omar, north, hari, finch] = [await L(FIX.emp.omar), await L(FIX.emp.north), await L(FIX.emp.hari), await L(FIX.emp.finch)];
      const t = await saveRequisition(db, omar, BASE({ hard_lr_ref: 'SPLIT-1' }));
      await db.query('update trips set status=$2, review_level=$3 where id=$1', [t.id, 'requisition_submitted', 'manager']);
      const pump = (await db.query('select location, state from petrol_pumps where id=$1', [FIX.pump.sample])).rows[0];
      const { findDieselRate } = await import('@/lib/fuel');
      const rate = BigInt((await findDieselRate(db, { date: '2027-01-20', ...pump })).ratePaise!);
      const out = await reviewRequisition(db, north, t.id, 'approve', undefined, new Date('2027-01-19T06:00:00Z'), { vendorCost: '8000', charges: { loading: '300', unloading: '200', fastag: '100', other: '400' }, dieselLitres: '10', pumpId: FIX.pump.sample });
      const diesel = rate * 10n;
      const q = await buildQuote(db, finch, out);
      expect(q.components.margin).toBe(String(BigInt(q.components.revenue) - 800000n - 30000n - 20000n - 10000n - 40000n - diesel));
      const pct = BigInt(Math.round(Number(q.advance!.pct) * 100));
      const share = ((800000n + diesel + 40000n) * pct + 5000n) / 10000n;
      expect(q.advance!.target).toBe(String(share + 60000n));
      await submitTrip(db, omar, t.id, new Date('2027-01-19T07:00:00Z'));
      await reviewTrip(db, hari, t.id, 'approve', { now: new Date('2027-01-19T08:00:00Z') });
      const a = (await db.query('select * from advances where trip_id=$1', [t.id])).rows[0];
      expect(a).toMatchObject({ status: 'finance_review', total_paise: String(share + 60000n), diesel_paise: String(diesel), bank_paise: String(share + 60000n - diesel), loading_paise: '30000', unloading_paise: '20000', fastag_paise: '10000', pump_id: FIX.pump.sample });
    });
  });

  it('over revenue: once the Administrator allows it, the advance still goes to Finance', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const L = (id: string) => loadActor(db, id);
      const [omar, north, hari, asha] = [await L(FIX.emp.omar), await L(FIX.emp.north), await L(FIX.emp.hari), await L(FIX.emp.asha)];
      const t = await saveRequisition(db, omar, BASE({ hard_lr_ref: 'SPLIT-2' }));
      await db.query('update trips set status=$2, review_level=$3 where id=$1', [t.id, 'requisition_submitted', 'manager']);
      const at = (h: string) => new Date(`2027-01-19T${h}:00:00Z`);
      await reviewRequisition(db, north, t.id, 'approve', undefined, at('06'), { vendorCost: '11900', charges: { unloading: '900' } });
      // the manager's figures put it over revenue, so it waits for the Administrator, who approves it
      await reviewRequisition(db, asha, t.id, 'approve', 'Owner agreed', at('07')); // nothing to re-enter
      await submitTrip(db, omar, t.id, at('08'));
      await reviewTrip(db, hari, t.id, 'approve', { now: at('09') });
      const a = (await db.query('select status from advances where trip_id=$1', [t.id])).rows[0];
      expect(a.status).toBe('finance_review');
    });
  });
});
