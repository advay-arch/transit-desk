import { describe, expect, it } from 'vitest';
import { createEmployee, listEmployees, updateEmployee } from '../src/lib/employees';
import { FIX, as, expectAppError } from './helpers';

describe('simple people management', () => {
  it('adds a person with only name, email and role; the code is numbered automatically', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const e1 = await createEmployee(db, a, { work_email: 'new.one@example.test', full_name: 'New One', role: 'invoicing' });
      const e2 = await createEmployee(db, a, { work_email: 'new.two@example.test', full_name: 'New Two', role: 'operations_executive' });
      expect(e1.code).toMatch(/^EMP\d{3}$/); expect(e2.code).not.toBe(e1.code);
      expect((await listEmployees(db, a)).find((x) => x.id === e1.id)).toMatchObject({ role: 'invoicing', status: 'active' });
    });
  });
  it('switch off and on is one step, keeps the role and scope, and the Administrator cannot be switched off', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await updateEmployee(db, a, FIX.emp.north, { status: 'inactive', reason: 'Left' }, { accessChange: true });
      let n = (await listEmployees(db, a)).find((x) => x.id === FIX.emp.north)!;
      expect(n).toMatchObject({ status: 'inactive', role: 'operations_manager', manager_scope_value: 'North' });
      await updateEmployee(db, a, FIX.emp.north, { status: 'active' }, { accessChange: true });
      n = (await listEmployees(db, a)).find((x) => x.id === FIX.emp.north)!;
      expect(n).toMatchObject({ status: 'active', role: 'operations_manager', manager_scope_value: 'North' });
      await expectAppError(updateEmployee(db, a, FIX.emp.asha, { status: 'inactive' }, { accessChange: true }), 'validation', 'status');
    });
  });
  it('a non-Admin cannot add or switch anyone', async () => {
    await as(FIX.emp.finch, async (db, a) => {
      await expectAppError(createEmployee(db, a, { work_email: 'x@example.test', full_name: 'X', role: 'invoicing' }), 'forbidden');
      await expectAppError(updateEmployee(db, a, FIX.emp.omar, { status: 'inactive' }, { accessChange: true }), 'forbidden');
    });
  });
});
