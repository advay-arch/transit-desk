import { execSync } from 'node:child_process';
import { migrate } from '../scripts/migrate';
import { seedFixtures } from '../src/lib/fixtures';

export default async function setup() {
  // Safety: tests reset their database, so refuse anything that is not the *_test database.
  const target = new URL(process.env.DATABASE_URL ?? 'postgres://x@localhost/transit_desk_test').pathname.slice(1);
  if (!target.endsWith('_test')) throw new Error(`Refusing to run tests against database "${target}" (must end in _test)`);
  process.env.BANK_ENC_KEY = '11'.repeat(32); // must match vitest.config env so seeded bank rows decrypt in tests
  process.env.STORAGE_DIR = '.storage-test';
  if (!process.env.CI) execSync('bash scripts/pg-local.sh start', { stdio: 'inherit' }); // CI provides the Postgres service
  const url = `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test`;
  await migrate(url, { reset: true });
  // td_app needs privileges on the freshly created schema (migration 003 grants them)
  await seedFixtures(url);
}
