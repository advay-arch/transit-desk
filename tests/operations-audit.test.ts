// Faults found in the operations-side audit: each test is one of them.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, confirmZeroAdvance, getTrip, listTrips } from '../src/lib/trips';
import { saveAdvance, submitAdvance, financeDecide } from '../src/lib/advances';
import { approvalQueues } from '../src/lib/approvals';
import { requestEdit, decideEdit } from '../src/lib/work';
import { loadActor } from '../src/lib/access';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, issue, EXTRA, type A } from './settlement-helpers';

const keys = async (db: Db, who: A[keyof A], key: string) => ((await approvalQueues(db, who)).find((q) => q.key === key)?.items ?? []).map((i) => i.href);
const input = (ref: string) => ({ hard_lr_ref: `${ref}-${Date.now()}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', transit_days: '2', consignee: 'Site', tonnes: '10', extra: EXTRA });

describe('operations audit', () => {
  it('a manager still sees a trip they raised outside their own region or client, and nobody else gains it', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const south = await loadActor(db, FIX.emp.manager_south);
      const t = await saveRequisition(db, south, input('SO'));
      expect((await getTrip(db, south, t.id)).trip.id).toBe(t.id);
      expect((await listTrips(db, south, { mine: true })).rows.map((x) => x.id)).toContain(t.id);
      const other = await saveRequisition(db, a.omar, input('OM'));
      await expectAppError(getTrip(db, south, other.id), 'not_found');
      expect((await listTrips(db, south, { limit: 200 })).rows.map((x) => x.id)).not.toContain(other.id);
    });
  });

  it('an open requisition cannot be switched to a client that is on hold', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); await issue(db, a);
      const t = await saveRequisition(db, a.omar, { ...input('HO'), client_id: FIX.client.clientB, destination_place_id: FIX.place.chandigarh });
      await db.query('update clients set hold_limit_paise=1 where id=$1', [FIX.client.buildco]);
      await expectAppError(saveRequisition(db, a.omar, input('HO'), { id: t.id }), 'conflict', /on hold for client/);
      await db.query('update clients set hold_limit_paise=null where id=$1', [FIX.client.buildco]);
      expect((await saveRequisition(db, a.omar, input('HO'), { id: t.id })).client_id).toBe(FIX.client.buildco);
    });
  });

  it('with two reporting managers the submit asks which one, under the field the form shows', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      await db.query('insert into reporting_managers (org_id, employee_id, manager_id) values ($1,$2,$3)', [FIX.orgA, FIX.emp.omar, FIX.emp.hari]);
      const t = await saveRequisition(db, a.omar, input('MG'));
      await expectAppError(submitRequisition(db, a.omar, t.id), 'validation', 'manager_id');
      expect((await submitRequisition(db, a.omar, t.id, new Date(), FIX.emp.hari)).review_manager_id).toBe(FIX.emp.hari);
    });
  });

  it('an LR without an advance reaches Operations to request it, or Finance to confirm none when the approver ticked "No advance"', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a); const at = `/trips/${t.id}?tab=advances`;
      expect(await keys(db, a.omar, 'adv-needed')).toContain(at); expect(await keys(db, a.finch, 'adv-none')).not.toContain(at);
      const z = await saveRequisition(db, a.omar, input('NA')); const none = `/trips/${z.id}?tab=advances`;
      await submitRequisition(db, a.omar, z.id); await reviewRequisition(db, a.north, z.id, 'approve');
      await db.query(`update trips set charges = charges || '{"no_advance":"1"}' where id=$1`, [z.id]); // what ticking "No advance for this trip" saves
      await submitTrip(db, a.omar, z.id); await reviewTrip(db, a.hari, z.id, 'approve');
      expect(await keys(db, a.omar, 'adv-needed')).not.toContain(none); expect(await keys(db, a.finch, 'adv-none')).toContain(none);
      await confirmZeroAdvance(db, a.finch, z.id, 'Owner vehicle');
      expect(await keys(db, a.finch, 'adv-none')).not.toContain(none);
      const u = await issue(db, a); await saveAdvance(db, a.omar, u.id, { cash_trf: '7000' });
      expect(await keys(db, a.omar, 'adv-needed')).not.toContain(`/trips/${u.id}?tab=advances`);
    });
  });

  it('a returned advance cannot be sent again until the trip is re-confirmed', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a); const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' });
      await submitAdvance(db, a.omar, adv.id); await financeDecide(db, a.finch, adv.id, 'return', 'Check it');
      await expectAppError(submitAdvance(db, a.omar, adv.id), 'conflict', /re-confirm/);
      await reviewTrip(db, a.hari, t.id, 'approve'); expect((await submitAdvance(db, a.omar, adv.id)).status).toBe('finance_review');
    });
  });

  it('the same person cannot stack edit requests on one record; a new one is allowed once the last is decided against', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a); const ask = () => requestEdit(db, a.omar, { targetType: 'trip', targetId: t.id, reason: 'Wrong driver' });
      const r = await ask(); await expectAppError(ask(), 'conflict');
      await decideEdit(db, a.hari, r.id, 'rejected', 'Driver is right'); await ask();
    });
  });

  it('the next step names the role that can really do it', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await saveRequisition(db, a.omar, input('NX'));
      await submitRequisition(db, a.omar, t.id); expect((await getTrip(db, a.omar, t.id)).next.role).toBe('Operations Manager');
      await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id);
      expect((await getTrip(db, a.omar, t.id)).next.role).toBe('Operations Head');
    });
  });

  it('the next step follows the advance for everyone, and stops asking once Finance confirms none is needed', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await issue(db, a); const next = async () => (await getTrip(db, a.omar, t.id)).next.label;
      expect(await next()).toBe('Request advance / dispatch');
      await confirmZeroAdvance(db, a.finch, t.id, 'Vendor paid at F&F');
      expect(await next()).toBe('Record delivery and POD');
    });
  });
});
