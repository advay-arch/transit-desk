// Checks a hosted environment before migrating or deploying. Prints PASS/FAIL per check; never prints a secret or a connection string.
//   npm run preflight   (reads .env.local if present, otherwise the process environment)
try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
import pg from 'pg';
import { readdirSync } from 'node:fs';
import { parseTarget, assertSameTarget, isTransactionPooler, isLocalHost } from '../src/lib/db-target';

let bad = 0; const check = (name: string, ok: boolean, why = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !why ? '' : ` — ${why}`}`); if (!ok) bad++; };
const need = (k: string) => check(`env ${k} is set`, !!process.env[k], 'missing');
for (const k of ['DATABASE_URL', 'DATABASE_OWNER_URL', 'APP_SECRET', 'BANK_ENC_KEY', 'APP_BASE_URL', 'STORAGE_DIR']) need(k);
check('APP_SECRET is at least 32 characters and not the example value', (process.env.APP_SECRET ?? '').length >= 32 && !/change-me/.test(process.env.APP_SECRET ?? ''));
check('BANK_ENC_KEY is 64 hex characters and not all zeros', /^[0-9a-f]{64}$/i.test(process.env.BANK_ENC_KEY ?? '') && !/^0+$/.test(process.env.BANK_ENC_KEY ?? ''));
check('SHOW_DEV_LINKS is off', process.env.SHOW_DEV_LINKS !== 'true', 'sign-in links would be shown on screen');
check('no mail test adapter, and password or Google sign-in are not switched on unless the owner chose them', !process.env.MAIL_ADAPTER && process.env.SIGNIN_PASSWORD !== 'true' && process.env.SIGNIN_GOOGLE !== 'true', 'MAIL_ADAPTER, SIGNIN_PASSWORD or SIGNIN_GOOGLE is set');
check('APP_BASE_URL is https (not local)', /^https:\/\//.test(process.env.APP_BASE_URL ?? '') || isLocalHost(process.env.DATABASE_URL ?? 'http://localhost'), 'a hosted environment needs the https company URL');
check('SMTP is configured (SMTP_HOST, SMTP_USER, SMTP_PASS, MAIL_FROM)', ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM'].every((k) => !!process.env[k]), 'invite and sign-in links cannot be emailed');
const rt = process.env.DATABASE_URL; const ow = process.env.DATABASE_OWNER_URL;
if (rt && ow) {
  try { assertSameTarget(rt, ow); check('runtime and migration URLs target the same database', true); } catch (e) { check('runtime and migration URLs target the same database', false, (e as Error).message); }
  const t = parseTarget(rt); const local = isLocalHost(rt);
  check('runtime connection requires SSL (sslmode=require or verify-full) when hosted', local || /^(require|verify-full|verify-ca)$/.test(t.ssl), 'add ?sslmode=require');
  check('migration connection is not the transaction pooler', !isTransactionPooler(ow), 'use the direct or session connection for migrations');
  check('runtime user differs from the migration user', parseTarget(ow).user !== t.user, 'the runtime must not hold migration-owner rights');
  const db = new pg.Client({ connectionString: rt, ssl: local ? undefined : { rejectUnauthorized: false } });
  try {
    await db.connect();
    const me = (await db.query('select rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname = current_user')).rows[0];
    check('runtime role is not superuser, does not bypass RLS, cannot create roles', !!me && !me.rolsuper && !me.rolbypassrls && !me.rolcreaterole);
    const files = readdirSync('db/migrations').filter((f) => f.endsWith('.sql')).sort();
    const applied = (await db.query('select name from schema_migrations order by name')).rows.map((r) => r.name as string);
    check(`schema version is exact (${files.at(-1)})`, applied.length === files.length && applied.every((n, i) => n === files[i]), `applied ${applied.length} of ${files.length}`);
    const exp = (await db.query(`select count(*)::int n from information_schema.role_table_grants where grantee in ('anon','authenticated') and table_schema='public'`)).rows[0].n;
    check('Data API roles hold no privilege on public tables', exp === 0, `${exp} grants remain`);
    const noRls = (await db.query(`select count(*)::int n from pg_tables t join pg_class c on c.relname=t.tablename where t.schemaname='public' and not c.relrowsecurity and t.tablename not in ('schema_migrations','organisations')`)).rows[0].n;
    check('every business table has row-level security enabled', noRls === 0, `${noRls} tables without RLS`);
  } catch (e) { check('runtime connection works', false, (e as Error).message.replace(/postgres(ql)?:\/\/\S+/g, '[url]')); } finally { await db.end().catch(() => undefined); }
}
console.log(bad ? `\n${bad} preflight check(s) failed` : '\nall preflight checks passed'); process.exit(bad ? 1 : 0);
