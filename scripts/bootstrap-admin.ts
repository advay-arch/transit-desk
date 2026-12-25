try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
// First-run and replacement of the Administrator: npm run admin:bootstrap -- <work-email> "<Full Name>" [--org <code>] [--retire <old-email>]
// Needs the OWNER connection (DATABASE_OWNER_URL). Creates the organisation (default ADV) when the database has none, creates or re-activates the
// person as Administrator, and (with --retire) switches off the old Administrator login and revokes its sessions. Safe to run again.
import pg from 'pg';
import { ownerUrl } from './migrate';
const a = process.argv.slice(2); const flag = (n: string) => { const i = a.indexOf(n); return i < 0 ? undefined : a.splice(i, 2)[1]; };
const orgCode = flag('--org') ?? 'ADV'; const retire = flag('--retire')?.toLowerCase();
const [emailRaw, ...nameParts] = a; const email = (emailRaw ?? '').toLowerCase(); const name = nameParts.join(' ').trim();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name) { console.error('usage: admin:bootstrap <work-email> "<Full Name>" [--org <code>] [--retire <old-email>]'); process.exit(1); }
if (!process.env.DATABASE_OWNER_URL && process.env.NODE_ENV === 'production') { console.error('DATABASE_OWNER_URL is required'); process.exit(1); }
const db = new pg.Client({ connectionString: ownerUrl(process.env.TD_DB) });
await db.connect();
try {
  await db.query('begin');
  let org = (await db.query('select id from organisations where code=$1', [orgCode])).rows[0];
  if (!org) {
    if ((await db.query('select 1 from organisations')).rowCount) throw new Error(`organisation ${orgCode} not found (use --org with an existing code)`);
    org = (await db.query(`insert into organisations (code, name) values ($1, 'Advay Corporation') returning id`, [orgCode])).rows[0]; console.log(`organisation ${orgCode} created`);
  }
  let emp = (await db.query('select id from employees where work_email=$1', [email])).rows[0];
  if (!emp) {
    const n = (await db.query(`select count(*)::int n from employees where org_id=$1`, [org.id])).rows[0].n;
    emp = (await db.query('insert into employees (org_id, code, work_email, full_name) values ($1,$2,$3,$4) returning id', [org.id, `EMP${String(n + 1).padStart(3, '0')}`, email, name])).rows[0]; console.log('person created');
  }
  const setAccess = async (id: string, status: 'active' | 'inactive', reason: string) => {
    const s = (await db.query('select coalesce(max(seq),0)+1 s from employee_access_revisions where employee_id=$1', [id])).rows[0].s;
    await db.query(`insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from, reason) values ($1,$2,$3,'administrator',$4, now(), $5)`, [org.id, id, s, status, reason]);
    await db.query(`insert into audit_events (org_id, entity_type, entity_id, action, reason) values ($1,'employee',$2,$3,$4)`, [org.id, id, status === 'active' ? 'grant_admin' : 'retire_admin', reason]);
  };
  const cur = (await db.query(`select role, status from employee_access_revisions where employee_id=$1 order by effective_from desc, seq desc limit 1`, [emp.id])).rows[0];
  if (cur?.role === 'administrator' && cur.status === 'active') console.log('already an active Administrator');
  else { await setAccess(emp.id, 'active', 'admin bootstrap'); console.log('Administrator access granted'); }
  if (retire && retire !== email) {
    const old = (await db.query('select id from employees where work_email=$1', [retire])).rows[0];
    if (!old) console.log(`${retire}: no such login, nothing to retire`);
    else { await setAccess(old.id, 'inactive', `replaced by ${email}`); await db.query('update sessions set revoked_at = now() where employee_id=$1 and revoked_at is null', [old.id]); console.log(`${retire}: switched off, sessions revoked`); }
  }
  await db.query('commit');
} catch (e) { await db.query('rollback'); console.error((e as Error).message); process.exit(1); } finally { await db.end(); }
