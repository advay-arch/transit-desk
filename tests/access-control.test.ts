import { describe, expect, it } from 'vitest';
import { can, loadActor } from '../src/lib/access';
import { missing } from '../src/lib/ability-catalogue';
import { createEmployee } from '../src/lib/employees';
import { personExceptions, reportingTree, resetPersonAccess, resetRolePreset, rolePreset, saveRolePreset, savePersonAccess } from '../src/lib/access-admin';
import { setReportingManager } from '../src/lib/trips';
import { FIX, as, expectAppError } from './helpers';

describe('editable access', () => {
  it('every permission has a plain sentence', () => { expect(missing()).toEqual([]); });

  it('Finance Executive prepares and records but cannot approve or pay', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const e = await createEmployee(db, a, { work_email: 'fexec@example.test', full_name: 'Fin Exec', role: 'finance_executive' });
      const f = await loadActor(db, e.id);
      expect(f.role).toBe('finance_executive');
      for (const k of ['bank.prepare', 'bank.download', 'advance.prepare', 'advance.utr', 'settlement.prepare', 'settlement.pay', 'receipt.record', 'report.money'] as const) expect(can(f, k), k).toBe(true);
      for (const k of ['bank.approve', 'settlement.approve', 'advance.finance', 'advance.verify', 'invoice.approve', 'rate.approve', 'vendor.kyc.set', 'employee.manage'] as const) expect(can(f, k), k).toBe(false);
    });
  });

  it('a role preset can be edited and reset, and applies to the people in it', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const ines = () => loadActor(db, FIX.emp.ines);
      expect(can(await ines(), 'bank.view')).toBe(false);
      const base = Object.entries(await rolePreset(db, 'invoicing')).filter(([, v]) => v).map(([k]) => k);
      const r = await saveRolePreset(db, a, 'invoicing', [...base, 'bank.view'], 'test');
      expect(r.added).toEqual(['bank.view']); expect(can(await ines(), 'bank.view')).toBe(true);
      await saveRolePreset(db, a, 'invoicing', base.filter((k) => k !== 'invoice.create'));
      expect(can(await ines(), 'invoice.create')).toBe(false);
      await resetRolePreset(db, a, 'invoicing');
      const back = await ines(); expect(can(back, 'bank.view')).toBe(false); expect(can(back, 'invoice.create')).toBe(true);
      await expectAppError(saveRolePreset(db, a, 'invoicing', ['employee.manage']), 'validation'); // managing access is not on the list
      await expectAppError(saveRolePreset(db, a, 'administrator', []), 'validation');
    });
  });

  it('one person can be given or denied a single permission, and it can be reset', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const preset = Object.entries(await rolePreset(db, 'invoicing')).filter(([, v]) => v).map(([k]) => k);
      await savePersonAccess(db, a, FIX.emp.ines, [...preset.filter((k) => k !== 'invoice.create'), 'invoice.approve'], 'cover');
      expect(await personExceptions(db, FIX.emp.ines)).toEqual({ 'invoice.create': false, 'invoice.approve': true });
      const i = await loadActor(db, FIX.emp.ines); expect(can(i, 'invoice.approve')).toBe(true); expect(can(i, 'invoice.create')).toBe(false);
      expect(can(await loadActor(db, FIX.emp.casey), 'invoice.approve')).toBe(true); // other people keep their role's permissions
      await resetPersonAccess(db, a, FIX.emp.ines);
      expect(await personExceptions(db, FIX.emp.ines)).toEqual({});
      await expectAppError(savePersonAccess(db, a, FIX.emp.asha, []), 'validation'); // the Administrator is not reducible
    });
  });

  it('only the Administrator can see or change access', async () => {
    for (const who of [FIX.emp.finch, FIX.emp.hari, FIX.emp.north]) await as(who, async (db, a) => {
      await expectAppError(saveRolePreset(db, a, 'invoicing', []), 'forbidden');
      await expectAppError(savePersonAccess(db, a, FIX.emp.ines, []), 'forbidden');
      await expectAppError(resetPersonAccess(db, a, FIX.emp.ines), 'forbidden');
      await expectAppError(reportingTree(db).then(() => setReportingManager(db, a, FIX.emp.omar, FIX.emp.north, true)), 'forbidden');
    });
  });

  it('reporting links: any active reviewer, no loops, and reviewing can be granted first', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await setReportingManager(db, a, FIX.emp.omar, FIX.emp.north, true);
      await expectAppError(setReportingManager(db, a, FIX.emp.north, FIX.emp.omar, true), 'validation', 'manager_id'); // omar cannot review trips: not a manager
      await expectAppError(setReportingManager(db, a, FIX.emp.omar, FIX.emp.omar, true), 'validation', 'manager_id');
      await expectAppError(setReportingManager(db, a, FIX.emp.omar, FIX.emp.casey, true), 'validation', 'manager_id'); // Finance cannot review trips yet
      const preset = Object.entries(await rolePreset(db, 'finance_head')).filter(([, v]) => v).map(([k]) => k);
      await savePersonAccess(db, a, FIX.emp.casey, [...preset, 'trip.review']);
      await setReportingManager(db, a, FIX.emp.omar, FIX.emp.casey, true);
      await setReportingManager(db, a, FIX.emp.casey, FIX.emp.north, true);
      await expectAppError(setReportingManager(db, a, FIX.emp.north, FIX.emp.casey, true), 'validation', 'manager_id'); // loop: casey reports to north
      const t = await reportingTree(db); const north = t.roots.flatMap(function walk(n): any[] { return [n, ...n.reports.flatMap(walk)]; }).find((n) => n.id === FIX.emp.north);
      expect(north.reports.map((r: any) => r.id).sort()).toEqual([FIX.emp.casey, FIX.emp.omar].sort());
      await setReportingManager(db, a, FIX.emp.omar, FIX.emp.casey, false); await setReportingManager(db, a, FIX.emp.casey, FIX.emp.north, false); await setReportingManager(db, a, FIX.emp.omar, FIX.emp.north, false);
      await resetPersonAccess(db, a, FIX.emp.casey);
    });
  });
});
