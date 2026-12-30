import { describe, expect, it } from 'vitest';
import { updateRecord, getRecord } from '../src/lib/masters/service';
import { requestEdit, decideEdit } from '../src/lib/work';
import { correctTrip, getTrip } from '../src/lib/trips';
import { loadActor } from '../src/lib/access';
import { updateEmployee, getEmployee, listEmployees, upcoming, cancelScheduledAccess } from '../src/lib/employees';
import { FIX, inOrg, expectAppError } from './helpers';

describe('an approved edit request opens the record for one saved change', () => {
  it('master: refused before approval, saves once, then is used up; Admin-set fields need an Administrator approval', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const omar = await loadActor(db, FIX.emp.omar), hari = await loadActor(db, FIX.emp.hari), asha = await loadActor(db, FIX.emp.asha);
      const change = (name: string) => updateRecord(db, omar, 'driver', FIX.driver.d1, { name });
      const ask = () => requestEdit(db, omar, { targetType: 'driver', targetId: FIX.driver.d1, reason: 'Spelling' });
      await expectAppError(change('A'), 'forbidden');
      await decideEdit(db, hari, (await ask()).id, 'approved');
      expect((await change('Corrected Name')).name).toBe('Corrected Name');
      await expectAppError(change('Again'), 'forbidden');
      await updateRecord(db, asha, 'driver', FIX.driver.d1, { name: 'Set By Admin' });
      await decideEdit(db, hari, (await ask()).id, 'approved');
      await expectAppError(change('Override'), 'validation', 'name');
      await db.query(`update edit_requests set consumed_at=now() where decision='approved' and consumed_at is null`);
      await decideEdit(db, asha, (await ask()).id, 'approved');
      expect((await change('Admin Allowed')).name).toBe('Admin Allowed');
      expect((await getRecord(db, asha, 'driver', FIX.driver.d1)).name).toBe('Admin Allowed');
    });
  });
  it('issued trip: only with approval, only once, money fields untouched; invoices cannot be requested', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const omar = await loadActor(db, FIX.emp.omar), hari = await loadActor(db, FIX.emp.hari);
      const before = (await getTrip(db, hari, FIX.trip.lrA)).trip;
      const fix = { driver_id: before.driver_id, consignee: 'New consignee', hard_lr_ref: before.hard_lr_ref };
      await expectAppError(correctTrip(db, omar, FIX.trip.lrA, fix), 'forbidden');
      await decideEdit(db, hari, (await requestEdit(db, omar, { targetType: 'trip', targetId: FIX.trip.lrA, reason: 'Wrong consignee' })).id, 'approved');
      await correctTrip(db, omar, FIX.trip.lrA, fix);
      const after = (await getTrip(db, hari, FIX.trip.lrA)).trip;
      expect([after.consignee, after.status, after.lr_no]).toEqual(['New consignee', before.status, before.lr_no]);
      expect(after.quote).toEqual(before.quote);
      await expectAppError(correctTrip(db, omar, FIX.trip.lrA, { ...fix, consignee: 'Twice' }), 'forbidden');
      await expectAppError(requestEdit(db, omar, { targetType: 'invoice', targetId: 'x', reason: 'y' }), 'validation', 'target');
    });
  });
});

describe('scheduled access changes', () => {
  it('can be seen and cancelled; the old access stays in force at that time', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const asha = await loadActor(db, FIX.emp.asha);
      await updateEmployee(db, asha, FIX.emp.omar, { role: 'invoicing', effective_from: '2099-01-01T09:00' });
      const [next] = upcoming((await getEmployee(db, asha, FIX.emp.omar)).history);
      expect(next.role).toBe('invoicing');
      await cancelScheduledAccess(db, asha, FIX.emp.omar, next.seq);
      expect(upcoming((await getEmployee(db, asha, FIX.emp.omar)).history)).toEqual([]);
      expect((await loadActor(db, FIX.emp.omar, new Date('2099-06-01'))).role).toBe('operations_executive');
      expect((await listEmployees(db, asha)).find((e) => e.id === FIX.emp.omar).pending_changes).toBe(0);
    });
  });
});

describe('a cancelled change never brings old access back', () => {
  it('access removed or changed after a cancellation still applies after the cancelled time', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const asha = await loadActor(db, FIX.emp.asha);
      const at = async () => loadActor(db, FIX.emp.omar, new Date('2099-06-01'));
      const schedule = async (role: string, when: string) => { await updateEmployee(db, asha, FIX.emp.omar, { role, effective_from: when }); return upcoming((await getEmployee(db, asha, FIX.emp.omar)).history).find((h) => h.role === role)!.seq; };
      const early = await schedule('invoicing', '2098-01-01T09:00');
      const late = await schedule('operations_head', '2099-01-01T09:00');
      await cancelScheduledAccess(db, asha, FIX.emp.omar, late);
      expect((await at()).role).toBe('invoicing');
      await cancelScheduledAccess(db, asha, FIX.emp.omar, early); // the later cancellation must not keep the role just cancelled
      expect((await at()).role).toBe('operations_executive');
      await updateEmployee(db, asha, FIX.emp.omar, { status: 'inactive', role: 'operations_executive' });
      expect((await at()).status).toBe('inactive');
      await updateEmployee(db, asha, FIX.emp.omar, { role: 'operations_executive', status: 'active', reason: 'Scheduled change cancelled' }); // typed text is only text
      expect((await at()).status).toBe('active');
    });
  });
});
