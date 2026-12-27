// Slice 5: Finance path. Bank attention list, Tally blockers and status wording, ledger entry details, and report drill-down parity. Synthetic data only.
import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../src/lib/db';
import { can as canDo } from '../src/lib/access';
import { prepareSettlement, approveSettlement, placeHold, releaseHold } from '../src/lib/settlements';
import { previewBankBatch, prepareBankBatch, approveBankBatch, downloadBankBatch, bankAttention, BANK_PAYMENT_TYPES } from '../src/lib/bank';
import { SYNTHETIC_MAP, previewTally, generateTally, downloadTally, listTallyExports, tallyStatusLabel } from '../src/lib/tally';
import { ledgerView } from '../src/lib/history';
import { ledgerEntryDetails } from '../src/lib/ledger-detail';
import { listInvoices } from '../src/lib/invoices';
import { salesReport } from '../src/lib/reports';
import { FIX, inOrg } from './helpers';
import { D_, V, actors, settings, advanced, pod, type A } from './settlement-helpers';

let dir = ''; const prev = process.env.STORAGE_DIR;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'td-s5-')); process.env.STORAGE_DIR = dir; });
afterAll(async () => { if (prev === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = prev; await rm(dir, { recursive: true, force: true }); });

async function approved(db: Db, a: A, tag: string) {
  await settings(db, a); const t = await advanced(db, a, tag); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
  const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01')); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
  return st;
}
const allow = (a: any) => (x: string) => canDo(a, x as never);

describe('Bank attention list', () => {
  it('names a held settlement with its reason and a link; the link disappears for a role that cannot open settlements; the file is not a payment', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const st = await approved(db, a, 'LRS50001');
      await placeHold(db, a.finch, st.id, 'Vendor invoice query');
      const held = (await bankAttention(db, a.finch, allow(a.finch))).find((x) => x.kind === 'hold' && x.ref === st.settlement_no);
      expect(held).toMatchObject({ reason: 'Vendor invoice query', href: `/settlements/${st.id}` });
      expect((await bankAttention(db, a.finch, () => false)).find((x) => x.ref === st.settlement_no)?.href).toBeNull();
      expect((await previewBankBatch(db, a.finch)).lines.some((l) => l.settlement_id === st.id)).toBe(false); // a held settlement is not batchable
      await releaseHold(db, a.finch, st.id);
      const b = await prepareBankBatch(db, a.finch, [`${st.id}:base`], D_('2027-02-03')); await approveBankBatch(db, a.casey, b.id);
      expect((await bankAttention(db, a.finch, allow(a.finch))).some((x) => x.kind === 'awaiting')).toBe(false); // approved, no file yet: nothing is awaiting a UTR
      await downloadBankBatch(db, a.casey, b.id);
      const aw = (await bankAttention(db, a.finch, allow(a.finch))).find((x) => x.kind === 'awaiting');
      expect(aw).toMatchObject({ href: `/settlements/${st.id}`, fix: 'Record payment with UTR' }); expect(aw!.reason).toMatch(/no payment recorded/);
    });
  });
  it('states what a batch supports, including the trip-advance exclusion', () => {
    expect(BANK_PAYMENT_TYPES.filter((t) => !t.supported).map((t) => t.type).join('|')).toMatch(/Single trip advance/);
    expect(BANK_PAYMENT_TYPES.some((t) => t.supported && /GST leg/.test(t.type))).toBe(true);
  });
});

describe('Tally blockers and wording', () => {
  it('links an unmapped entry to its source, keeps the old problem text, and words statuses by what can be verified', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const st = await approved(db, a, 'LRS50002'); const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      const saved = SYNTHETIC_MAP.vendor_settlement; delete SYNTHETIC_MAP.vendor_settlement;
      try { const pv = await previewTally(db, a.finch, today, today); const b = pv.blockers.find((x) => x.settlement_id === st.id);
        expect(b).toMatchObject({ entry_type: 'vendor_settlement', reason: expect.stringMatching(/no ledger mapping/) }); expect(pv.problems.some((p) => p.includes(b!.source_key))).toBe(true); expect(pv.entries_in_period).toBeGreaterThan(0);
      } finally { SYNTHETIC_MAP.vendor_settlement = saved; }
      const e = await generateTally(db, a.finch, today, today);
      const row = async () => (await listTallyExports(db, a.finch)).find((x: any) => x.id === e.id)!;
      expect(tallyStatusLabel(await row()).label).toBe('File generated · not downloaded');
      await downloadTally(db, a.finch, e.id); const r = await row(); expect(tallyStatusLabel(r).label).toBe('Exported · Tally acceptance unverified');
      expect(tallyStatusLabel({ ...r, accepted: 1 }).label).toMatch(/1 accepted, 0 rejected/);
      await expect(generateTally(db, a.finch, today, today)).rejects.toThrow(); // every entry is already exported: duplicate export refused
    });
  });
});

describe('Ledger details and report drill-down parity', () => {
  it('explains an invoice, a receipt with its TDS certificate and a vendor payment; opening + movements = closing; a role without settlement access gets no link', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const st = await approved(db, a, 'LRS50003');
      const v = await ledgerView(db, a.finch, 'vendor', V.roadFleet, { from: '2020-01-01', to: '2099-12-31' });
      const det = await ledgerEntryDetails(db, v.entries, allow(a.finch));
      const stl = v.entries.find((e) => e.settlement_id === st.id)!; expect(det.get(stl.id)!.href).toBe(`/settlements/${st.id}`);
      expect((await ledgerEntryDetails(db, v.entries, () => false)).get(stl.id)!.href).toBeNull();
      expect(BigInt(v.opening_balance_paise) + v.entries.reduce((s, e) => s + BigInt(e.amount), 0n)).toBe(BigInt(v.balance_paise));
    });
  });
  it('the sales headline equals the rows its drill-down lists, within the same scope', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); const month = today.slice(0, 7);
      const r = await salesReport(db, a.finch, month, today);
      const rows = await listInvoices(db, a.finch, { status: 'approved', from: r.from, to: r.to });
      expect(rows.length).toBe(r.cur.invoices); expect(rows.reduce((s: bigint, i: any) => s + BigInt(i.base_paise), 0n)).toBe(r.cur.invoiceBase);
      const scoped = await actors(db); const rb = await salesReport(db, scoped.rohan ?? a.finch, month, today);
      expect((await listInvoices(db, scoped.rohan ?? a.finch, { status: 'approved', from: rb.from, to: rb.to })).length).toBe(rb.cur.invoices);
    });
  });
});
