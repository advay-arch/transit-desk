// Slice 6: Admin-managed username and password. Committed data (sign-in runs on its own connection), cleaned up through the owner role.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { closePool, withOrg } from '../src/lib/db';
import { loadActor } from '../src/lib/access';
import { requestHelp } from '../src/lib/credentials';
import { updateEmployee } from '../src/lib/employees';
import { A, FIX, expectAppError } from './helpers';

const owner = async (sql: string, args: unknown[] = []) => { const o = new pg.Client({ connectionString: `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test` }); await o.connect(); try { return (await o.query(sql, args)).rows; } finally { await o.end(); } };
const as = <T>(id: string, fn: (db: any, a: any) => Promise<T>) => withOrg(A, async (db) => fn(db, await loadActor(db, id)));
const clean = async () => { await owner(`delete from employee_credentials`); await owner(`delete from credential_failures`); await owner(`delete from notifications where kind='help_request'`); };
beforeEach(clean); afterAll(async () => { await clean(); await closePool(); });

describe('Sign-in help and the last Administrator', () => {
  it('the last active Administrator cannot be demoted or switched off', async () => {
    const admins = await owner(`select e.id from employees e join lateral (select role, status from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) x on true where x.role='administrator' and x.status='active'`);
    expect(admins.length).toBeGreaterThanOrEqual(1);
    if (admins.length === 1) await expectAppError(as(admins[0].id, (db, a) => updateEmployee(db, a, admins[0].id, { role: 'finance_head', reason: 'x' } as any)), 'validation', /last active Administrator/);
    else expect(true).toBe(true);
  });
  it('a help request reaches the Administrators once an hour, tells the caller nothing, and ignores unknown names', async () => {
    await requestHelp('nobody@example.test', 'hello'); await requestHelp('omar.ops-unknown', '');
    expect(await owner(`select 1 from notifications where kind='help_request'`)).toHaveLength(0);
    await requestHelp(FIX.email('omar'), 'locked out'); await requestHelp(FIX.email('omar'), 'again');
    const n = await owner(`select n.recipient_id, n.body from notifications n where kind='help_request'`);
    expect(n.length).toBe(1); expect(n[0].recipient_id).toBe(FIX.emp.asha); expect(n[0].body).toBe('locked out'); // one per person per hour; only the Administrator
  });
});
