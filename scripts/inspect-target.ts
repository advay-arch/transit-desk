// READ-ONLY inspection of a target database before any cleanup: what is in it, and which rows look like fixtures (dummy) versus company records.
//   npx tsx scripts/inspect-target.ts [--env-local]     (DATABASE_URL = the runtime role; every query runs in a READ ONLY transaction)
// Prints counts and identifiers only: never a connection string, secret, hash or token.
import pg from 'pg';
import { parseTarget, isLocalHost } from '../src/lib/db-target';
if (process.argv.includes('--env-local')) { try { process.loadEnvFile('.env.local'); } catch { /* optional */ } }
const url = process.env.DATABASE_URL; if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }
const t = parseTarget(url); console.log(`target: ${isLocalHost(url) ? 'local' : 'hosted'} database "${t.db}" as role "${t.user}"`);
const FIXTURE_ID = `id::text ~ '^[0-9a-f]{8}-0000-0000-0000-0000000000[0-9a-f]{2}$'`;
const c = new pg.Client({ connectionString: url, ssl: isLocalHost(url) ? undefined : { rejectUnauthorized: true } }); await c.connect();
try {
  await c.query('begin read only');
  const mig = (await c.query('select name from schema_migrations order by name')).rows.map((r) => r.name as string);
  console.log(`migrations applied: ${mig.length}, last ${mig.at(-1)}`);
  const orgs = (await c.query('select id, code, name from organisations order by code')).rows;
  console.log(`organisations: ${orgs.map((o) => `${o.code} (${o.name})`).join(', ') || 'none'}`);
  const tables = (await c.query(`select c.relname t from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and exists (select 1 from information_schema.columns k where k.table_name=c.relname and k.column_name='org_id') and exists (select 1 from information_schema.columns k where k.table_name=c.relname and k.column_name='id' and k.data_type='uuid') order by 1`)).rows.map((r) => r.t as string);
  const out: Record<string, { total: number; fixtureIds: number }> = {};
  for (const o of orgs) {
    await c.query("select set_config('app.org_id', $1, true)", [o.id]);
    for (const tb of tables) { try { const r = (await c.query(`select count(*)::int total, count(*) filter (where ${FIXTURE_ID})::int fx from "${tb}"`)).rows[0]; if (r.total) { out[tb] ??= { total: 0, fixtureIds: 0 }; out[tb].total += r.total; out[tb].fixtureIds += r.fx; } } catch { /* a table the runtime role cannot read */ } }
    const emp = (await c.query(`select e.code, split_part(e.work_email,'@',2) domain, (select role from employee_access_revisions r where r.employee_id=e.id and r.effective_from<=now() order by effective_from desc, seq desc limit 1) role, (e.id::text ~ '^[0-9a-f]{8}-0000-0000-0000-0000000000[0-9a-f]{2}$') fixture from employees e order by e.code`)).rows;
    console.log(`\n== ${o.code}: ${emp.length} employee(s)`); for (const e of emp) console.log(`   ${e.code}  role=${e.role}  email-domain=${e.domain}  fixture-id=${e.fixture}`);
  }
  console.log('\nnon-empty business tables (rows / rows with fixture-pattern ids):');
  for (const [k, v] of Object.entries(out).sort()) console.log(`   ${k.padEnd(34)} ${String(v.total).padStart(6)} / ${v.fixtureIds}`);
  const empty = tables.filter((x) => !out[x]); console.log(`\nempty tables: ${empty.length} of ${tables.length}`);
  await c.query('rollback');
} finally { await c.end(); }
