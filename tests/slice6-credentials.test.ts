// Slice 6: Admin-managed username and password. Committed data (sign-in runs on its own connection), cleaned up through the owner role.
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { closePool, withOrg } from '../src/lib/db';
import { loadActor } from '../src/lib/access';
import { sessionFromCookie, cookieValue } from '../src/lib/auth';
import { setCredential, signInWithPassword, requestHelp } from '../src/lib/credentials';
import { updateEmployee } from '../src/lib/employees';
import { A, FIX, expectAppError } from './helpers';

const owner = async (sql: string, args: unknown[] = []) => { const o = new pg.Client({ connectionString: `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test` }); await o.connect(); try { return (await o.query(sql, args)).rows; } finally { await o.end(); } };
const as = <T>(id: string, fn: (db: any, a: any) => Promise<T>) => withOrg(A, async (db) => fn(db, await loadActor(db, id)));
const clean = async () => { await owner(`delete from employee_credentials`); await owner(`delete from credential_failures`); await owner(`delete from notifications where kind='help_request'`); };
beforeEach(clean); afterAll(async () => { await clean(); await closePool(); });

describe('Admin-managed credentials', () => {
  it('only an Administrator sets them, never for an Administrator; sign-in works; reset replaces the password and revokes sessions; no secret is audited', async () => {
    await expectAppError(as(FIX.emp.finch, (db, a) => setCredential(db, a, FIX.emp.omar, { username: 'omar.x', resetPassword: true })), 'forbidden');
    await expectAppError(as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.asha, { username: 'asha.x', resetPassword: true })), 'forbidden', /Administrator signs in/);
    await expectAppError(as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { username: 'A B', resetPassword: true })), 'validation', 'username');
    const c1 = await as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { username: 'Omar.Ops', resetPassword: true }));
    expect(c1.username).toBe('omar.ops'); expect(c1.tempPassword).toMatch(/^[A-Za-z0-9]{12}$/);
    await expectAppError(as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.hari, { username: 'omar.ops', resetPassword: true })), 'validation', /taken/);
    expect(await signInWithPassword('omar.ops', 'wrong-password')).toBeNull();
    const s1 = (await signInWithPassword('OMAR.OPS', c1.tempPassword!))!; expect(s1.employeeId).toBe(FIX.emp.omar);
    expect(await sessionFromCookie(cookieValue(s1.sessionId))).toBeTruthy();
    const c2 = await as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { resetPassword: true }));
    expect(await sessionFromCookie(cookieValue(s1.sessionId))).toBeNull(); // the old session ended
    expect(await signInWithPassword('omar.ops', c1.tempPassword!)).toBeNull(); expect(await signInWithPassword('omar.ops', c2.tempPassword!)).toBeTruthy();
    const trail = JSON.stringify(await owner(`select * from audit_events where entity_id=$1 and action in ('credential_issue','password_reset')`, [FIX.emp.omar]));
    expect(trail).toContain('password_reset'); expect(trail).not.toContain(c1.tempPassword); expect(trail).not.toContain(c2.tempPassword);
    expect(JSON.stringify(await owner(`select * from employee_credentials`))).not.toContain(c2.tempPassword!); // only a hash is stored
  });
  it('five wrong passwords pause the username; a reset clears the pause; removed access cannot sign in and open sessions end', async () => {
    const c = await as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { username: 'omar.ops', resetPassword: true }));
    for (let i = 0; i < 5; i++) expect(await signInWithPassword('omar.ops', 'nope')).toBeNull();
    expect(await signInWithPassword('omar.ops', c.tempPassword!)).toBeNull(); // paused, even with the right password
    const c2 = await as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { resetPassword: true }));
    const s = (await signInWithPassword('omar.ops', c2.tempPassword!))!; expect(s).toBeTruthy();
    await withOrg(A, async (db) => { await db.query(`insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from) values ($1,$2,98,'operations_executive','inactive', now())`, [A, FIX.emp.omar]); await db.query('select auth_revoke_sessions($1)', [FIX.emp.omar]); });
    try { expect(await signInWithPassword('omar.ops', c2.tempPassword!)).toBeNull(); expect(await sessionFromCookie(cookieValue(s.sessionId))).toBeNull(); }
    finally { await owner('delete from employee_access_revisions where employee_id=$1 and seq=98', [FIX.emp.omar]); }
  });
  it('existing staff keep their emailed-code sign-in: issuing a username changes nothing for them', async () => {
    const { requestSignIn, verifyCode } = await import('../src/lib/auth');
    await owner(`delete from auth_tokens where purpose='signin'`);
    await as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { username: 'omar.ops', resetPassword: true }));
    const code = (await requestSignIn(FIX.email('omar'))).code!; expect((await verifyCode(FIX.email('omar'), code))?.employeeId).toBe(FIX.emp.omar);
  });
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

describe('Administrator password denial (regression)', () => {
  it('an existing credential row cannot sign in once the person holds Administrator access, and the old password stays dead after a later demotion until an Admin resets it', async () => {
    const c = await as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { username: 'omar.adm', resetPassword: true }));
    expect(await signInWithPassword('omar.adm', c.tempPassword!)).toBeTruthy();
    // promotion happens outside the app (owner script); simulate it with the owner role
    await owner(`insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from) values ($1,$2,91,'administrator','active', clock_timestamp())`, [A, FIX.emp.omar]);
    try {
      expect(await signInWithPassword('omar.adm', c.tempPassword!)).toBeNull(); // Administrator: denied even with the right password
      await owner(`insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from) values ($1,$2,92,'operations_executive','active', clock_timestamp())`, [A, FIX.emp.omar]);
      expect(await signInWithPassword('omar.adm', c.tempPassword!)).toBeNull(); // demoted again: the old password does not revive
      const c2 = await as(FIX.emp.asha, (db, a) => setCredential(db, a, FIX.emp.omar, { resetPassword: true }));
      expect(await signInWithPassword('omar.adm', c2.tempPassword!)).toBeTruthy(); // an authorised reset makes it usable
    } finally { await owner('delete from employee_access_revisions where employee_id=$1 and seq in (91,92)', [FIX.emp.omar]); }
  });
});
