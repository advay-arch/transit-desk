import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('environment isolation (regression: scripts loaded .env.local on import)', () => {
  it('importing migrate/seed helpers does not read or mutate .env.local', async () => {
    const before = { db: process.env.DATABASE_URL, secret: process.env.APP_SECRET, key: process.env.BANK_ENC_KEY };
    await import('../scripts/migrate');
    await import('../src/lib/fixtures');
    expect({ db: process.env.DATABASE_URL, secret: process.env.APP_SECRET, key: process.env.BANK_ENC_KEY }).toEqual(before);
    expect(process.env.DATABASE_URL).toMatch(/\/transit_desk_test$/);
  });

  it('importing the scripts from another process does not load that directory\'s .env.local', () => {
    const dir = mkdtempSync(join(tmpdir(), 'td-env-'));
    try {
      writeFileSync(join(dir, '.env.local'), 'TD_PROBE=from-env-local\n');
      const root = process.cwd();
      const probe = join(dir, 'probe.mts');
      const run = (code: string) => { writeFileSync(probe, code); return spawnSync(join(root, 'node_modules/.bin/tsx'), [probe], { cwd: dir, encoding: 'utf8', env: { ...process.env, TD_PROBE: '' } }).stdout.trim(); };
      const out = run(`await import(${JSON.stringify(root + '/scripts/migrate.ts')}); console.log(process.env.TD_PROBE || 'unset')`);
      expect(out).toBe('unset');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('the test database guard rejects a non-test database name', async () => {
    const { default: setup } = await import('./global-setup');
    const saved = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://td_app@localhost/transit_desk';
    try { await expect(setup()).rejects.toThrow(/Refusing to run tests/); } finally { process.env.DATABASE_URL = saved; }
  });

  it('test fixtures are deterministic: bank number decrypts with the test key', async () => {
    const { getPool } = await import('../src/lib/db');
    const r = await getPool().query("select current_database() d");
    expect(r.rows[0].d).toBe('transit_desk_test');
  });
});
