try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
// Administrator access is managed outside the employee form: npm run admin:grant -- <org-code> <employee-code> <work-email> "<Full Name>"
import pg from 'pg';
import { ownerUrl } from './migrate';
const [org, code, email, ...name] = process.argv.slice(2);
if (!org || !code || !email || !name.length) { console.error('usage: admin:grant <org-code> <employee-code> <work-email> "<Full Name>"'); process.exit(1); }
const db = new pg.Client({ connectionString: ownerUrl() });
await db.connect();
try {
  const o = (await db.query('select id from organisations where code=$1', [org])).rows[0];
  if (!o) throw new Error(`organisation ${org} not found`);
  await db.query('begin');
  const e = (await db.query('insert into employees (org_id, code, work_email, full_name) values ($1,$2,$3,$4) returning id', [o.id, code, email.toLowerCase(), name.join(' ')])).rows[0];
  await db.query(`insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from, reason) values ($1,$2,1,'administrator','active', now(), 'granted by CLI')`, [o.id, e.id]);
  await db.query(`insert into audit_events (org_id, entity_type, entity_id, action, reason) values ($1,'employee',$2,'grant_admin','CLI bootstrap')`, [o.id, e.id]);
  await db.query('commit');
  console.log(`administrator created: ${e.id}`);
} catch (e) { await db.query('rollback'); console.error((e as Error).message); process.exit(1); } finally { await db.end(); }
