import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { assertResetAllowed, isTransactionPooler } from '../src/lib/db-target';

export function ownerUrl(db?: string): string {
  return process.env.DATABASE_OWNER_URL ?? `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/${db ?? 'transit_desk'}`;
}

export async function migrate(url: string, opts: { reset?: boolean; upTo?: string } = {}): Promise<string[]> {
  if (opts.reset) assertResetAllowed(url);
  if (isTransactionPooler(url)) throw new Error('Run migrations over a direct or session-mode connection, not the transaction pooler (port 6543).');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    if (opts.reset) await c.query('drop schema public cascade; create schema public;');
    await c.query('create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())');
    const dir = join(process.cwd(), 'db', 'migrations');
    const applied = new Set((await c.query('select name from schema_migrations')).rows.map((r) => r.name));
    const ran: string[] = [];
    for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) {
      if (opts.upTo && f > opts.upTo) break; // rehearsal of an upgrade: stop at the baseline
      if (applied.has(f)) continue;
      await c.query('begin');
      try {
        await c.query(readFileSync(join(dir, f), 'utf8'));
        await c.query('insert into schema_migrations(name) values ($1)', [f]);
        await c.query('commit');
        ran.push(f);
      } catch (e) {
        await c.query('rollback');
        throw new Error(`migration ${f} failed: ${(e as Error).message}`, { cause: e });
      }
    }
    return ran;
  } finally {
    await c.end();
  }
}

if (process.argv[1]?.endsWith('migrate.ts')) {
  try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
  const reset = process.argv.includes('--reset');
  migrate(ownerUrl(), { reset, upTo: process.argv.includes('--up-to') ? process.argv[process.argv.indexOf('--up-to') + 1] : undefined }).then((r) => console.log(`applied: ${r.join(', ') || '(none)'}`)).catch((e) => { console.error(e.message); process.exit(1); });
}
