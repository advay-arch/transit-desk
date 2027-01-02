import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { can, granted, loadActor } from '../src/lib/access';
import { reportingTree, savePersonAccess, rolePreset, accessSnapshot } from '../src/lib/access-admin';
import { updateEmployee } from '../src/lib/employees';
import { listBankBatches } from '../src/lib/bank';
import { listTallyExports } from '../src/lib/tally';
import { decideReturn, getBatch, verifyBatch } from '../src/lib/advances';
import { approvalQueues } from '../src/lib/approvals';
import { allocateWork, listAllocations } from '../src/lib/work';
import { reviewRequisition, saveRequisition, submitRequisition } from '../src/lib/trips';
import { runReminderJob } from '../src/lib/reminders';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, advanced, EXTRA, TODAY } from './settlement-helpers';

const org = (fn: (db: Db, a: Awaited<ReturnType<typeof actors>>) => Promise<void>) => () => inOrg(FIX.orgA, async (db) => { const a = await actors(db); await settings(db, a); await fn(db, a); });
const off = (db: Db, admin: any, id: string) => updateEmployee(db, admin, id, { status: 'inactive', reason: 'Left' }, { accessChange: true });
const raise = async (db: Db, who: any, ref: string) => {
  const t = await saveRequisition(db, who, { hard_lr_ref: ref, client_id: FIX.client.buildco, vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', transit_days: '2', consignee: 'Site', tonnes: '10', vehicle_busy_reason: 'Test', extra: EXTRA } as any);
  return submitRequisition(db, who, t.id, new Date('2027-01-20T06:00:00Z'));
};
const now = async (db: Db, id: string) => (await db.query('select review_level, review_manager_id, status from trips where id=$1', [id])).rows[0];

describe('the reporting line', () => {
  it('a manager who leaves does not hold their requisitions, or hide their team', org(async (db, a) => {
    const t = await raise(db, a.omar, 'ROLE-1'); expect(await now(db, t.id)).toMatchObject({ review_level: 'manager', review_manager_id: a.north.employeeId });
    await off(db, a.asha, a.north.employeeId);
    const after = await now(db, t.id); expect(after.review_manager_id).toBeNull();
    const names = (await reportingTree(db)).roots.map((r) => r.id); expect(names).toContain(a.omar.employeeId); expect(names).not.toContain(a.north.employeeId);
  }));
  it('goes to the Operations Head when no manager covers the trip, and the Head can decide it', org(async (db, a) => {
    for (const m of (await db.query(`select e.id from employees e`)).rows) { const x = await loadActor(db, m.id).catch(() => null); if (x?.role === 'operations_manager' && x.status === 'active') await off(db, a.asha, m.id); }
    const t = await raise(db, a.omar, 'ROLE-2'); expect(await now(db, t.id)).toMatchObject({ review_level: 'operations_head', review_manager_id: null });
    expect((await reviewRequisition(db, a.hari, t.id, 'approve', undefined, new Date('2027-01-20T07:00:00Z'))).status).toBe('trip_draft');
  }));
  it('switching off trip reviews releases what was waiting, and so does the daily job for a planned leaving date', org(async (db, a) => {
    const t = await raise(db, a.omar, 'ROLE-3'); const keep = Object.entries(await rolePreset(db, 'operations_manager')).filter(([k, v]) => v && k !== 'trip.review').map(([k]) => k);
    await savePersonAccess(db, a.asha, a.north.employeeId, keep); expect((await now(db, t.id)).review_manager_id).toBeNull();
    await db.query('update trips set review_manager_id=$2, review_level=$3 where id=$1', [t.id, a.north.employeeId, 'manager']);
    await runReminderJob(db, FIX.orgA, TODAY); expect((await now(db, t.id)).review_manager_id).toBeNull();
  }));
  it('shows the Administrator work left by someone who has gone; nobody else', org(async (db, a) => {
    const t = await raise(db, a.omar, 'ROLE-4'); await reviewRequisition(db, a.north, t.id, 'return', 'Fix it');
    await allocateWork(db, a.hari, { itemType: 'milestone', subjectType: 'trip', subjectId: t.id, assigneeId: a.omar.employeeId, approverId: a.ines.employeeId });
    const left = async (who: any) => (await approvalQueues(db, who)).find((q) => q.key === 'team-left')?.items.length;
    expect(await left(a.asha)).toBe(0); await off(db, a.asha, a.omar.employeeId); expect(await left(a.asha)).toBe(2); expect(await left(a.hari)).toBeUndefined();
  }));
  it('people see only their own tasks unless they give out work', org(async (db, a) => {
    const t = await raise(db, a.omar, 'ROLE-5'); await allocateWork(db, a.hari, { itemType: 'milestone', subjectType: 'trip', subjectId: t.id, assigneeId: a.omar.employeeId, approverId: a.ines.employeeId });
    expect(await listAllocations(db, a.hari)).toHaveLength(1); expect(await listAllocations(db, a.ines)).toHaveLength(1); expect(await listAllocations(db, a.casey)).toHaveLength(0);
  }));
  it('a Finance Head with a limit can be moved to another job', org(async (db, a) => {
    await updateEmployee(db, a.asha, a.casey.employeeId, { role: 'finance_head', finance_direct_limit: '5000' });
    await updateEmployee(db, a.asha, a.casey.employeeId, { role: 'invoicing' }); expect((await loadActor(db, a.casey.employeeId)).role).toBe('invoicing');
  }));
});

describe('someone limited to some clients', () => {
  it('cannot open money that covers every client, and the Access Control screen still shows what is switched on', org(async (db, a) => {
    await updateEmployee(db, a.asha, a.casey.employeeId, { role: 'finance_head', assigned_client_ids: [FIX.client.clientB] }); const me = await loadActor(db, a.casey.employeeId);
    for (const k of ['settlement.view', 'bank.view', 'tally.view'] as const) { expect(can(me, k)).toBe(false); expect(granted(me, k)).toBe(true); }
    await expectAppError(listBankBatches(db, me), 'forbidden', /every client/); await expectAppError(listTallyExports(db, me), 'forbidden');
    expect((await accessSnapshot(db, a.asha)).people.find((p) => p.id === me.employeeId)!.on).toContain('bank.view');
    expect(Array.isArray(await approvalQueues(db, me))).toBe(true);
  }));
  it('cannot see, check or return a payment sheet with another client on it', org(async (db, a) => {
    const t = await advanced(db, a, 'ROLE6'); const pay = (await db.query('select p.id, p.batch_id from advance_payments p join payment_allocations x on x.payment_id=p.id join advances v on v.id=x.advance_id where v.trip_id=$1', [t.id])).rows[0];
    await updateEmployee(db, a.asha, a.casey.employeeId, { role: 'finance_head', assigned_client_ids: [FIX.client.clientB] }); const me = await loadActor(db, a.casey.employeeId);
    await expectAppError(getBatch(db, me, pay.batch_id), 'not_found'); await expectAppError(verifyBatch(db, me, pay.batch_id, 'return', 'x'), 'not_found'); await expectAppError(decideReturn(db, me, pay.id, 'approve'), 'not_found');
    expect((await getBatch(db, a.finch, pay.batch_id)).groups).toHaveLength(1);
  }));
});
