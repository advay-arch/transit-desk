import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { loadActor } from '../src/lib/access';
import { incentiveFor, monthlyIncentive } from '../src/lib/incentive';
import { createRecord } from '../src/lib/masters/service';
import { LATEST_MIGRATION } from '../src/lib/schema-version';
import { approveInvoice, createIncentiveInvoice, invoiceBalance } from '../src/lib/invoices';
import { actors, settings, issue, pod, D_ } from './settlement-helpers';
import { FIX, inOrg, expectAppError } from './helpers';

const rule = (basis: string | null, amount: number | null, min: number | null = null) => ({ incentive_basis: basis, incentive_amount_paise: amount, incentive_min_tonnes: min });

describe('client incentive', () => {
  it('pays a fixed amount or per tonne, only from the minimum', () => {
    expect(incentiveFor(rule('fixed', 500000), '10')).toBe(500000n);
    expect(incentiveFor(rule('tonnage', 2000), '125.500')).toBe(251000n);
    expect(incentiveFor(rule('tonnage', 2000, 200), '125.500')).toBe(0n);
    expect(incentiveFor(rule('tonnage', 2000, 100), '125.500')).toBe(51000n); // only the 25.5 t above the level
    expect(incentiveFor(rule('tonnage', 2000, 125.5), '125.500')).toBe(0n);
    expect(incentiveFor(rule('fixed', 500000, 100), '125.500')).toBe(500000n);
    expect(incentiveFor(rule('fixed', 500000), '0')).toBe(0n);
    expect(incentiveFor(rule(null, 500000), '10')).toBe(0n);
  });
  it('reads monthly deliveries, and the client saves its rule', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const admin = await loadActor(db, FIX.emp.asha);
      const c = await createRecord(db, admin, 'client', { name: `Inc ${Date.now()}`, credit_days: '30', pod_mode: 'soft', incentive_basis: 'tonnage', incentive_amount_paise: '20' });
      expect(c).toMatchObject({ incentive_basis: 'tonnage', incentive_amount_paise: '2000' });
      await expect(createRecord(db, admin, 'client', { name: `Inc2 ${Date.now()}`, credit_days: '30', pod_mode: 'soft', incentive_basis: 'fixed' })).rejects.toThrow();
      expect(await monthlyIncentive(db, c.id, c as never)).toEqual([]);
    });
  });
  it('knows the newest migration, and the app role can read which are applied', async () => {
    expect(LATEST_MIGRATION).toBe(readdirSync('db/migrations').filter((f) => f.endsWith('.sql')).sort().at(-1));
    await inOrg(FIX.orgA, async (db) => { expect((await db.query('select 1 from schema_migrations where name=$1', [LATEST_MIGRATION])).rowCount).toBe(1); });
  });
});

describe('incentive invoice', () => {
  it('is raised once after the month, approved by another person and posted to the ledger', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a); await pod(db, a, t.id, '2027-01-21', '2027-01-22', '2027-01-22', false);
      await db.query(`update clients set incentive_basis='tonnage', incentive_amount_paise=2000, incentive_min_tonnes=4 where id=$1`, [FIX.client.buildco]);
      const client = (await db.query('select * from clients where id=$1', [FIX.client.buildco])).rows[0];
      const due = (await monthlyIncentive(db, client.id, client, 1, '2027-01'))[0];
      expect(due.amount).toBe(incentiveFor(client, due.tonnes));
      await expectAppError(createIncentiveInvoice(db, a.ines, client.id, '2027-01', D_('2027-01-25')), 'conflict'); // month not over
      const inv = await createIncentiveInvoice(db, a.ines, client.id, '2027-01', D_('2027-02-10'));
      expect(BigInt(inv.base_paise)).toBe(due.amount);
      await expectAppError(createIncentiveInvoice(db, a.ines, client.id, '2027-01', D_('2027-02-10')), 'conflict'); // once a month
      await expectAppError(approveInvoice(db, a.ines, inv.id, D_('2027-02-10')), 'forbidden');
      const ok = await approveInvoice(db, a.casey, inv.id, D_('2027-02-10'));
      expect(ok.status).toBe('approved');
      expect((await invoiceBalance(db, inv.id)).outstanding).toBe(BigInt(inv.gross_paise));
      expect((await db.query('select amount_paise::text a from ledger_entries where source_key=$1', [`inv:${inv.id}`])).rows[0].a).toBe(String(inv.gross_paise));
    });
  });
});
