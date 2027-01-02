import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { ABILITIES, can, loadActor, type Ability, type Role } from '../src/lib/access';
import { allocateWork, canAskEdit, decideEdit, requestEdit } from '../src/lib/work';
import { workRecords } from '../src/lib/work-records';
import { correctTrip } from '../src/lib/trips';
import { overdueAlerts } from '../src/lib/overdue';
import { runReminderJob } from '../src/lib/reminders';
import { createBatch, recordPayment, returnPayment, saveAdvance, submitAdvance, financeDecide, verifyBatch } from '../src/lib/advances';
import { approveBankBatch, cancelBankBatch, downloadBankBatch, prepareBankBatch } from '../src/lib/bank';
import { tripPayments, getTrip } from '../src/lib/trips';
import { NOT_PERMITTED, forbidden, conflict } from '../src/lib/errors';
import { updateEmployee } from '../src/lib/employees';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, issue, pod, settings, TODAY, V } from './settlement-helpers';

const org = (fn: (db: Db, a: Awaited<ReturnType<typeof actors>>) => Promise<void>) => () => inOrg(FIX.orgA, async (db) => { const a = await actors(db); await settings(db, a); await fn(db, a); });
const held = (role: Role, re: RegExp) => (Object.keys(ABILITIES) as Ability[]).filter((k) => re.test(k) && !/^(client|vendor|vehicle|place|diesel|rate)\.view$/.test(k) && (ABILITIES[k] as readonly Role[]).includes(role));

describe('each job stays on its own side', () => {
  it('Finance does no operations work, apart from the two approvals the owner gave it', () => {
    const ops = /^(trip\.(?!.*view)|delivery\.|pod\.|reading\.record|diesel\.submit|advance\.request|(driver|vehicle|place)\.|vendor\.placement|work\.|editrequest\.decide)/;
    expect(held('finance_head', ops)).toEqual(['vendor.placement.set', 'trip.missing.final']);
    expect(held('finance_executive', ops)).toEqual([]);
  });
  it('Operations does no finance work; a manager only signs off large advances', () => {
    const fin = /^(advance\.(?!view|request)|fixed\.|invoice|receipt|note|settlement|bank|tally|adjustment|followup|fy|vendor\.(bank|kyc|onboarding)|rate|client\.|overdue|resolution|archive|diesel\.review|report\.(money|margin|export|vendor))/;
    expect(held('operations_executive', fin)).toEqual([]); expect(held('operations_head', fin)).toEqual(['adjustment.propose']); // a vendor's charge after delivery: costs are theirs, not Invoicing's
    expect(held('operations_manager', fin).sort()).toEqual(['adjustment.propose', 'advance.manager']);
  });
  it('Finance cannot ask to change, or change, a trip, vehicle or driver; Operations still can, and client and vendor records stay open to both', org(async (db, a) => {
    for (const who of [a.finch, a.casey]) for (const [t, id] of [['trip', FIX.trip.lrA], ['vehicle', FIX.vehicle.v1], ['driver', FIX.driver.d1]]) await expectAppError(requestEdit(db, who, { targetType: t, targetId: id, reason: 'x' }), 'forbidden', /Operations/);
    await expectAppError(correctTrip(db, a.finch, FIX.trip.lrA, { driver_id: FIX.driver.d1, consignee: 'New', hard_lr_ref: '' }), 'forbidden');
    expect(canAskEdit(a.finch, 'vendor')).toBe(true);
    await requestEdit(db, a.finch, { targetType: 'client', targetId: FIX.client.buildco, reason: 'Address' });
    const er = await requestEdit(db, a.omar, { targetType: 'trip', targetId: FIX.trip.lrA, reason: 'Wrong consignee' }); await decideEdit(db, a.hari, er.id, 'approved');
    const fix = { driver_id: (await db.query('select driver_id from trips where id=$1', [FIX.trip.lrA])).rows[0].driver_id ?? '', consignee: 'Corrected site' };
    await expectAppError(correctTrip(db, a.omar, FIX.trip.lrA, { ...fix, hard_lr_ref: 'SIDE-1' }), 'validation', 'hard_lr_ref'); // locked once the LR is issued
    await correctTrip(db, a.omar, FIX.trip.lrA, fix);
  }));
  it('an edit request must name a real record this person can see', org(async (db, a) => {
    for (const [targetType, targetId] of [['employee', FIX.emp.asha], ['trip', 'x'], ['client', '00000000-0000-4000-8000-000000000009']]) await expectAppError(requestEdit(db, a.omar, { targetType, targetId, reason: 'x' }), 'validation', 'target');
    await updateEmployee(db, a.asha, a.casey.employeeId, { role: 'invoicing', assigned_client_ids: [FIX.client.clientB] });
    await expectAppError(requestEdit(db, await loadActor(db, a.casey.employeeId), { targetType: 'client', targetId: FIX.client.buildco, reason: 'x' }), 'validation', 'target');
  }));
  it('a task goes only to someone who can do it', org(async (db, a) => {
    const pod = { itemType: 'pod', subjectType: 'trip', subjectId: FIX.trip.lrA, approverId: a.hari.employeeId };
    await expectAppError(allocateWork(db, a.hari, { ...pod, assigneeId: a.finch.employeeId }), 'validation', 'assigneeId');
    await expectAppError(allocateWork(db, a.hari, { ...pod, itemType: 'daily_reading', assigneeId: a.omar.employeeId }), 'validation', 'itemType'); // a trip is not a vehicle
    expect((await allocateWork(db, a.hari, { ...pod, assigneeId: a.ines.employeeId })).status).toBe('open');
  }));
  it('an old trip can still be picked and named', org(async (db, a) => {
    expect((await workRecords(db, a.hari, [FIX.trip.lrA])).trip[0].key).toBe(`trip:${FIX.trip.lrA}`);
  }));
});

describe('screens when access is changed', () => {
  it('a refusal is told apart from a fault, even where messages are hidden', () => { expect(forbidden().digest).toBe(NOT_PERMITTED); expect(conflict('x').digest).toBeUndefined(); });
  it('client overdue still opens when vendor settlements are switched off', org(async (db, a) => {
    const me = { ...a.finch, overrides: { 'settlement.view': false } }; expect(can(me, 'overdue.vendor')).toBe(true);
    expect((await overdueAlerts(db, me, '2027-01-20')).sections).toEqual({ receipts: true, payables: false });
  }));
  it('a late invoice is escalated to the Finance Head, not to Operations who cannot open it', org(async (db, a) => {
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
    await runReminderJob(db, FIX.orgA, '2027-02-01'); await runReminderJob(db, FIX.orgA, '2027-02-04');
    const to = (await db.query(`select owner_id from reminders where escalation and kind='invoice_unsent' and for_date='2027-02-04'`)).rows.map((r) => r.owner_id);
    expect(to).toContain(a.finch.employeeId); expect(to).not.toContain(a.hari.employeeId);
  }));
});

describe('a payment sheet that has to be done again', () => {
  const sheet = async (db: Db, a: Awaited<ReturnType<typeof actors>>, id: string) => { const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [id] }); await verifyBatch(db, a.casey, b.id, 'verify'); return b.id as string; };
  const adv = async (db: Db, a: Awaited<ReturnType<typeof actors>>) => { const t = await issue(db, a); const x = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, x.id); await financeDecide(db, a.finch, x.id, 'accept'); return { trip: t.id as string, id: x.id as string }; };
  it('can be returned after its payment bounced, paid again from a new sheet, and the trip still shows both references', org(async (db, a) => {
    const x = await adv(db, a); const first = await sheet(db, a, x.id); const pay = (b: string, utr: string) => recordPayment(db, a.finch, b, { vendorId: V.roadFleet, utr, paidOn: TODAY, amount: '7000' });
    const p = await pay(first, 'SIDEUTR1'); await returnPayment(db, a.casey, p.id, 'Wrong account'); await verifyBatch(db, a.casey, first, 'return', 'Bank details corrected');
    await pay(await sheet(db, a, x.id), 'SIDEUTR2');
    const t = (await getTrip(db, a.hari, x.trip)).trip; expect((await tripPayments(db, a.hari, t))!.utrs.map((u) => [u.utr, u.status]).sort()).toEqual([['SIDEUTR1', 'returned'], ['SIDEUTR2', 'recorded']]);
  }));
  it('cannot be returned while its bank file is out, so no LR is paid twice', org(async (db, a) => {
    const x = await adv(db, a); const id = await sheet(db, a, x.id); const b = await prepareBankBatch(db, a.finch, [`adv:${id}:${V.roadFleet}`]); await approveBankBatch(db, a.casey, b.id); await downloadBankBatch(db, a.finch, b.id);
    await expectAppError(verifyBatch(db, a.casey, id, 'return', 'Redo'), 'conflict', /already be paying/);
    await cancelBankBatch(db, a.casey, b.id, 'Never uploaded'); expect((await verifyBatch(db, a.casey, id, 'return', 'Redo')).status).toBe('returned');
  }));
});
