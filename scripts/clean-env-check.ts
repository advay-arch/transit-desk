// Proves an environment is free of dummy data BEFORE anyone signs in: database and storage are checked separately, plus the sign-in page and the process settings.
//   DATABASE_OWNER_URL=... STORAGE_DIR=... SMOKE_BASE=http://localhost:3104 npx tsx scripts/clean-env-check.ts <authorised-admin-email>
// Read-only. Never prints a connection string, token or secret.
import pg from 'pg';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
const admin = (process.argv[2] ?? '').toLowerCase(); if (!admin) { console.error('usage: clean-env-check <authorised-admin-email>'); process.exit(1); }
let bad = 0; const check = (n: string, ok: boolean, why = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${ok || !why ? '' : ` — ${why}`}`); if (!ok) bad++; };
const url = process.env.DATABASE_OWNER_URL; if (!url) { console.error('DATABASE_OWNER_URL is not set'); process.exit(1); }
const c = new pg.Client({ connectionString: url }); await c.connect();
const rows = async (s: string) => (await c.query(s)).rows;
// --- database ---
const ALLOWED = new Set(['schema_migrations', 'organisations', 'employees', 'employee_access_revisions', 'audit_events']);
const tables = (await rows(`select tablename t from pg_tables where schemaname='public' order by 1`)).map((r) => r.t as string); const counts: Record<string, number> = {};
for (const t of tables) counts[t] = Number((await rows(`select count(*)::int n from "${t}"`))[0].n);
const extra = Object.entries(counts).filter(([t, n]) => n > 0 && !ALLOWED.has(t));
check('database: no table other than the Admin bootstrap holds a row', extra.length === 0, extra.map(([t, n]) => `${t}=${n}`).join(', '));
check('database: exactly one organisation', counts.organisations === 1); check('database: exactly one employee', counts.employees === 1);
const emp = await rows(`select e.work_email, (select role from employee_access_revisions r where r.employee_id=e.id order by effective_from desc, seq desc limit 1) role, (select status from employee_access_revisions r where r.employee_id=e.id order by effective_from desc, seq desc limit 1) status from employees e`);
check('database: that employee is the authorised Administrator, active', emp.length === 1 && emp[0].work_email === admin && emp[0].role === 'administrator' && emp[0].status === 'active');
check('database: no dummy mail domain (example.test, accept.example) anywhere in employees', !emp.some((e) => /@(example\.test|accept\.example|example\.com)$/.test(e.work_email)));
const aud = await rows(`select action from audit_events`); check('database: the only audit events are the Administrator grant', aud.every((a) => ['grant_admin'].includes(a.action)), aud.map((a) => a.action).join(','));
check('database: no session, sign-in code, invite, notification, queued email or upload exists', ['sessions', 'auth_tokens', 'notifications', 'email_queue', 'outbox_emails', 'attachments'].every((t) => !(counts[t] > 0)));
check('database: no master, trip, advance, invoice, settlement or ledger row exists', ['clients', 'vendors', 'vehicles', 'drivers', 'routes', 'places', 'petrol_pumps', 'rate_lines', 'trips', 'advances', 'invoices', 'vendor_settlements', 'ledger_entries', 'import_batches', 'diesel_rates'].every((t) => !(counts[t] > 0)));
console.log(`        non-empty tables: ${Object.entries(counts).filter(([, n]) => n > 0).map(([t, n]) => `${t}=${n}`).join(', ')}`);
await c.end();
// --- storage ---
const dir = resolve(process.env.STORAGE_DIR ?? '.storage'); const files: string[] = [];
const walk = (d: string) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else files.push(p); } };
if (existsSync(dir)) walk(dir);
check('storage: no uploaded, generated, archived or mail-outbox file exists', files.length === 0, `${files.length} file(s)`);
// --- process settings and the sign-in page ---
check('settings: SHOW_DEV_LINKS is not on (no code on screen)', process.env.SHOW_DEV_LINKS !== 'true');
check('settings: no mail test adapter, no password or Google sign-in switched on', !process.env.MAIL_ADAPTER && process.env.SIGNIN_PASSWORD !== 'true' && process.env.SIGNIN_GOOGLE !== 'true', 'MAIL_ADAPTER, SIGNIN_PASSWORD or SIGNIN_GOOGLE is set');
const base = process.env.SMOKE_BASE;
if (base) {
  const html = await (await fetch(`${base}/sign-in`)).text();
  check('sign-in page: leads with the emailed code', /Email me a code/.test(html) && !/Sign in with Google|name="password"|name="username"/.test(html));
  check('sign-in page: no dev shortcut, staging banner or prefilled value', !/devlink|Staging only/.test(html) && !/<input[^>]*\svalue="[^"]+"/.test(html.replace(/<input[^>]*type="hidden"[^>]*>/g, '')));
  check('sign-in page: no demo account or password is written on it', !/example\.test|accept\.example|demo|password:/i.test(html.replace(/<script[\s\S]*?<\/script>/g, '')));
}
console.log(bad ? `\n${bad} clean-environment check(s) failed` : '\nthe environment is clean'); process.exit(bad ? 1 : 0);
