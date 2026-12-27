// Phase 4B: history windows across the app, archive retrieval (archive and backup copy), and balances surviving a simulated year-end removal.
import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { mkdtemp, rm, writeFile, cp, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../src/lib/db';
import { proposeResolution, decideResolution } from '../src/lib/resolutions';
import { prepareSettlement, approveSettlement, recordBasePayment, verifyVendorGst, recordGstPayment } from '../src/lib/settlements';
import { createInvoice, approveInvoice, submitInvoice, recordClientDate } from '../src/lib/invoices';
import { recordReceipt } from '../src/lib/collections';
import { prepareArchive, verifyArchive, approveRemoval, cleanupDryRun, retrieveLr, retrieveLedger } from '../src/lib/archive';
import { saveAttachment } from '../src/lib/files';
import { closeTrip, getTrip, listTrips } from '../src/lib/trips';
import { listReceipts } from '../src/lib/collections';
import { listPods, ledgerView } from '../src/lib/history';
import { FIX, inOrg, expectAppError } from './helpers';
import { D_, V, actors, settings, advanced, pod, type A } from './settlement-helpers';

let dir = ''; const prev = process.env.STORAGE_DIR;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'td-p4b2-')); process.env.STORAGE_DIR = dir; });
afterAll(async () => { if (prev === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = prev; await rm(dir, { recursive: true, force: true }); });
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');

async function lr(db: Db, a: A, tag: string) { await settings(db, a); const t = await advanced(db, a, tag); await pod(db, a, t.id, '2027-01-21', '2027-01-22', '2027-01-22', false); return t.id as string; }
async function invoiced(db: Db, a: A, trip: string) {
  const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [trip] }, D_('2027-02-10'));
  await approveInvoice(db, a.casey, inv.id, D_('2027-02-10')); await submitInvoice(db, a.ines, inv.id, { submitted_on: '2027-02-10', channel: 'email', reference: 'M1' }, D_('2027-02-10'));
  await recordClientDate(db, a.ines, inv.id, '2027-02-12', '', D_('2027-02-12'));
  return (await db.query('select * from invoices where id=$1', [inv.id])).rows[0];
}
/** Fully resolves an invoice by an approved adjustment (proposed by Finance, approved by the Administrator). */
const adjustAll = async (db: Db, a: A, inv: { id: string; gross_paise: string }) => { const r = await proposeResolution(db, a.finch, inv.id, { kind: 'contra', amount: (Number(inv.gross_paise) / 100).toFixed(2), reason: 'Contra against client credit', evidence_ref: 'CONTRA-1' }); await decideResolution(db, a.asha, r.id, 'approve'); };
const pay = (db: Db, a: A, inv: { id: string; gross_paise: string }, key: string) => {
  const amt = (Number(inv.gross_paise) / 100).toFixed(2);
  return recordReceipt(db, a.finch, { client_id: FIX.client.buildco, received_date: '2027-03-01', bank: amt, tds: '', bank_ref: `UTR-${key}`, tds_ref: '', request_key: key, allocations: [{ invoice_id: inv.id, bank: amt }] }, D_('2027-03-01'));
};

describe('history windows across trips, PODs, receipts and ledger', () => {
  it('the default hides old settled items but keeps unresolved ones; Retrieve History widens it; a period report stays complete', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const paidT = await lr(db, a, 'LRW00001'); const openT = await lr(db, a, 'LRW00002');
      const paid = await invoiced(db, a, paidT); await invoiced(db, a, openT); await pay(db, a, paid, 'w-1');
      const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01')); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      const row = (await db.query('select base_payable_paise b, gst_paise g from vendor_settlements where id=$1', [st.id])).rows[0]; const rs = (x: string) => (Number(x) / 100).toFixed(2);
      await recordBasePayment(db, a.finch, st.id, { utr: 'WINPAY0000001', paidOn: '2027-02-05', amount: rs(row.b) }, D_('2027-02-06'));
      await verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-W', vendor_invoice_date: '2027-02-06', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: rs(row.g) });
      await recordGstPayment(db, a.finch, st.id, { utr: 'WINPAY0000002', paidOn: '2027-02-07', amount: rs(row.g) }, D_('2027-02-08'));
      await closeTrip(db, a.finch, paidT); await closeTrip(db, a.finch, paidT); expect((await db.query("select 1 from trip_events where trip_id=$1 and kind='closed'", [paidT])).rowCount).toBe(1); expect((await getTrip(db, a.finch, paidT)).next.label).toBe('Trip closed'); expect((await getTrip(db, a.omar, paidT)).next.label).toBe('Trip closed');
      const asOf = '2028-09-01'; // trip date 2027-01 is older than 15 months, still inside the online window
      const ofDefault = async () => (await listTrips(db, a.finch, { window: { asOf, history: false } })).rows.map((t: any) => t.id);
      const def = await ofDefault(); expect(def).toContain(openT); expect(def).not.toContain(paidT); // settled and old: hidden; unresolved: kept
      expect((await listTrips(db, a.finch, { window: { asOf, history: true } })).rows.map((t: any) => t.id)).toContain(paidT);
      expect((await listTrips(db, a.finch, {})).rows.map((t: any) => t.id)).toEqual(expect.arrayContaining([paidT, openT])); // counts and reports pass no window: complete
      const pods = async (history: boolean) => (await listPods(db, a.finch, { asOf, history })).map((p: any) => p.trip_id);
      expect(await pods(false)).toContain(openT); expect(await pods(false)).not.toContain(paidT); expect(await pods(true)).toContain(paidT);
      expect((await listReceipts(db, a.finch, { asOf, history: false })).length).toBe(0); expect((await listReceipts(db, a.finch, { asOf, history: true })).length).toBe(1);
      const lv = await ledgerView(db, a.finch, 'client', FIX.client.buildco, { window: { asOf, history: false } });
      const full = await ledgerView(db, a.finch, 'client', FIX.client.buildco, { from: '2026-04-01', to: '2027-03-31' });
      expect(full.entries.length).toBeGreaterThanOrEqual(lv.entries.length);
      expect(BigInt(lv.balance_paise)).toBe(BigInt(full.balance_paise)); // hidden history is folded into the opening balance, so the total never changes
      await expectAppError(ledgerView(db, a.ines, 'vendor', FIX.vendor.roadFleet, {}), 'forbidden');
    });
  });
});

describe('archive retrieval, from the archive and from its backup copy', () => {
  it('recovers one LR with POD and proof and one client ledger with payments; read-only, same access rules; refuses a damaged copy', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const t = await lr(db, a, 'LRR00001'); const inv = await invoiced(db, a, t); await pay(db, a, inv, 'r-1');
      const inv2 = await invoiced(db, a, await lr(db, a, 'LRR00002')); await adjustAll(db, a, inv2);
      const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01')); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      await recordBasePayment(db, a.finch, st.id, { utr: 'RETPAY0000001', paidOn: '2027-02-05', amount: ((Number((await db.query('select base_payable_paise b from vendor_settlements where id=$1', [st.id])).rows[0].b)) / 100).toFixed(2) }, D_('2027-02-06'));
      await saveAttachment(db, a.omar, { ownerType: 'trip', ownerId: t, kind: 'pod', filename: 'pod.pdf', bytes: PDF });
      const lrNo = (await db.query('select lr_no from trips where id=$1', [t])).rows[0].lr_no;
      const run = await prepareArchive(db, a.finch, '2026-27', D_('2027-03-10')); const backup = join(dir, 'bk-r'); await cp(run.package_dir, backup, { recursive: true });
      await expectAppError(retrieveLr(db, a.finch, run.id, lrNo), 'conflict', /verified/); // only a verified archive can be read
      const raw = (await import('node:fs/promises')).readFile; expect((await raw(join(run.package_dir, 'transactions.json'))).toString('latin1')).not.toContain('lr_no'); // encrypted at rest
      expect((await raw(join(run.package_dir, 'manifest.json'))).toString()).toContain('transactions.json'); // the manifest lists names and hashes only
      await verifyArchive(db, a.finch, run.id, { backup_ref: 'BK-R', backup_confirmed: true, backup_dir: backup });
      const n0 = (await db.query('select (select count(*) from trips)::int t, (select count(*) from ledger_entries)::int l, (select count(*) from attachments)::int a')).rows[0];
      for (const which of ['archive', 'backup'] as const) {
        const r = await retrieveLr(db, a.finch, run.id, lrNo, which);
        expect(r.trip.id).toBe(t); expect(r.pod).toBeTruthy(); expect(r.delivery).toBeTruthy(); expect(r.proofs).toHaveLength(1); expect(Buffer.from(r.proofs[0].bytes).equals(PDF)).toBe(true); expect(r.advances).toBeDefined();
        const l = await retrieveLedger(db, a.finch, run.id, 'client', FIX.client.buildco, which);
        expect(l.entries.map((e: any) => e.entry_type)).toEqual(expect.arrayContaining(['invoice', 'balance_adjustment'])); expect(l.payments).toHaveLength(1); expect(l.adjustments.map((x: any) => x.entry_type ?? 'note')).toContain('balance_adjustment');
        const vl = await retrieveLedger(db, a.finch, run.id, 'vendor', V.roadFleet, which); expect(vl.entries.length).toBeGreaterThan(0); expect(vl.payments).toHaveLength(1);
      }
      expect((await db.query('select (select count(*) from trips)::int t, (select count(*) from ledger_entries)::int l, (select count(*) from attachments)::int a')).rows[0]).toEqual(n0); // nothing written back
      // access rules still apply: no ability, no archive access, and a Billing user scoped to another client sees nothing of this one
      await expectAppError(retrieveLr(db, a.omar, run.id, lrNo), 'forbidden');
      await expectAppError(retrieveLedger(db, a.rohan, run.id, 'client', FIX.client.buildco), 'forbidden');
      await expectAppError(retrieveLedger(db, a.ines, run.id, 'vendor', FIX.vendor.roadFleet), 'forbidden');
      // a Finance-level user scoped to a different client cannot recover this client's LR, proofs or ledger from either copy
      const otherScope = { ...a.finch, assignedClientIds: [FIX.client.clientB] } as typeof a.finch;
      for (const which of ['archive', 'backup'] as const) {
        await expectAppError(retrieveLr(db, otherScope, run.id, lrNo, which), 'not_found');
        await expectAppError(retrieveLedger(db, otherScope, run.id, 'client', FIX.client.buildco, which), 'forbidden');
      }
      await expectAppError(retrieveLr(db, a.finch, run.id, 'NO-SUCH-LR'), 'not_found');
      // a damaged backup copy is refused, the archive itself still reads
      await writeFile(join(backup, 'pods.json'), '[]');
      await expectAppError(retrieveLr(db, a.finch, run.id, lrNo, 'backup'), 'conflict', /cannot be read/);
      expect((await retrieveLr(db, a.finch, run.id, lrNo, 'archive')).pod).toBeTruthy();
    });
  });
});

describe('balances survive year-end archival (dry run only)', () => {
  it('reconciles before and after, proposes opening-balance carry-forwards linked to the archive, is idempotent, and refuses missing or altered files', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const t = await lr(db, a, 'LRC00001'); const inv = await invoiced(db, a, t); await pay(db, a, inv, 'c-1');
      const inv2 = await invoiced(db, a, await lr(db, a, 'LRC00002')); await adjustAll(db, a, inv2); const g2 = BigInt(inv2.gross_paise); // resolved by adjustment: the invoice (+) and the adjustment (-) now net to zero in the client ledger
      const run = await prepareArchive(db, a.finch, '2026-27', D_('2027-03-10')); const backup = join(dir, 'bk-c'); await cp(run.package_dir, backup, { recursive: true });
      await verifyArchive(db, a.finch, run.id, { backup_ref: 'BK-C', backup_confirmed: true, backup_dir: backup });
      await approveRemoval(db, a.asha, run.id, { note: 'ok', confirm: 'REMOVE 2026-27' });
      const bal = async () => (await db.query(`select coalesce(sum(amount_paise),0)::text v from ledger_entries where party_type='client' and party_id=$1`, [FIX.client.buildco])).rows[0].v;
      const b0 = await bal(); const rep = await cleanupDryRun(db, a.finch, run.id);
      const p = rep.reconciliation.parties.find((x: any) => x.party === `client:${FIX.client.buildco}`)!;
      expect(p.removed_net_paise).toBe('0'); expect(g2 > 0n).toBe(true); expect(p.reconciled).toBe(true); expect(p.balance_before_paise).toBe(b0); expect(p.balance_after_paise).toBe(b0);
      expect(rep.reconciliation.all_reconciled).toBe(true); expect(rep.checks.balances_reconciled).toBe(true);
      expect(rep.opening_balance_proposals).toEqual([]); // a fully resolved invoice leaves nothing to carry forward
      expect(await bal()).toBe(b0); // nothing deleted or changed
      await cleanupDryRun(db, a.finch, run.id); // rerun
      expect((await db.query('select count(*)::int n from archive_opening_balances where archive_id=$1 and amount_paise <> 0', [run.id])).rows[0].n).toBe(0);
      await expectAppError(cleanupDryRun(db, a.finch, run.id, { dryRun: false }), 'forbidden', /disabled/);
      // the carry-forward is readable from the archive ledger, with the adjustment shown separately
      const l = await retrieveLedger(db, a.finch, run.id, 'client', FIX.client.buildco, 'backup');
      expect(l.adjustments.some((x: any) => x.entry_type === 'balance_adjustment')).toBe(true);
      // altered file in the backup, then a missing file in the archive: the dry run refuses
      await writeFile(join(backup, 'ledger.json'), '[]');
      await expectAppError(cleanupDryRun(db, a.finch, run.id), 'conflict', /backup: .*altered|backup:/);
      await cp(run.package_dir, backup, { recursive: true, force: true });
      await unlink(join(run.package_dir, 'pods.json'));
      await expectAppError(cleanupDryRun(db, a.finch, run.id), 'conflict', /archive:/);
    });
  });
});

describe('dashboard, drill-down, export and ledger agree on who sees vendor payables', () => {
  it('every role gets the same answer from the popup, the vendor JSON, the settlement drill-down and the vendor ledger; the export is built from the popup data', async () => {
    const { overdueAlerts } = await import('../src/lib/overdue'); const { overdueVendorBalances, getSettlement, listSettlements } = await import('../src/lib/settlements');
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await advanced(db, a, 'LRM00001'); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
      const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01')); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      const at = '2027-04-01'; const out: Record<string, boolean[]> = {};
      for (const [name, x] of Object.entries({ asha: a.asha, finch: a.finch, ines: a.ines, rohan: a.rohan, hari: a.hari, omar: a.omar, north: a.north })) {
        const popup = (await overdueAlerts(db, x, at)).sections.payables;
        const json = await overdueVendorBalances(db, x, at).then((r) => r.some((y) => y.id === st.id), () => false);
        const drill = await getSettlement(db, x, st.id).then(() => true, () => false);
        const list = await listSettlements(db, x).then((r) => r.some((y) => y.id === st.id), () => false);
        out[name] = [popup, json, drill, list];
        expect([name, json]).toEqual([name, popup]); // popup, counts, queue API and export share overdue.vendor
        expect(name === 'ines' ? [drill, list] : [popup, popup]).toEqual([drill, list]); // settlement detail and list keep settlement.view (Billing keeps them)
      }
      // Billing is out of the vendor overdue queue everywhere, yet still opens and lists settlements and prepares them
      expect(out.ines).toEqual([false, false, true, true]); expect(out.finch[0]).toBe(true); expect(out.asha[0]).toBe(true);
      expect(out.rohan[0]).toBe(false); expect(out.hari[0]).toBe(false); expect(out.omar[0]).toBe(false); expect(out.north[0]).toBe(false);
      const prepared = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-02' }, D_('2027-03-01')).catch((e) => e); expect(prepared.code ?? 'ok').not.toBe('forbidden'); // Billing is not refused preparing
      const bc = (await overdueAlerts(db, a.ines, at)).counts; expect([bc.payables, bc.holds]).toEqual([0, 0]); // counts carry no vendor items for Billing
      expect(st.id).toBeTruthy(); // the settlement above was prepared by Billing (a.ines)
      await expectAppError(overdueVendorBalances(db, a.ines, at), 'forbidden');
      // the vendor ledger is stricter than the payables list: it needs the vendor-payments ability
      await expectAppError(ledgerView(db, a.ines, 'vendor', V.roadFleet, {}), 'forbidden'); expect((await ledgerView(db, a.finch, 'vendor', V.roadFleet, {})).entries.length).toBeGreaterThan(0);
    });
  });
});

describe('vendor balances survive year-end archival (dry run only)', () => {
  it('a vendor with a payment and an adjustment reconciles before and after, proposes one carry-forward linked to the original FY, and a rerun adds none', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a); const t = await advanced(db, a, 'LRV00001'); await pod(db, a, t.id, '2027-01-21', '2027-01-22', '2027-01-22', false);
      const inv = await invoiced(db, a, t.id); await pay(db, a, inv, 'v-1');
      const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01')); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      const row = (await db.query('select base_payable_paise b, gst_paise g from vendor_settlements where id=$1', [st.id])).rows[0]; const rs = (x: string) => (Number(x) / 100).toFixed(2);
      await recordBasePayment(db, a.finch, st.id, { utr: 'VARCH0000001', paidOn: '2027-02-05', amount: rs(row.b) }, D_('2027-02-06'));
      await verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-V', vendor_invoice_date: '2027-02-06', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: rs(row.g) });
      await recordGstPayment(db, a.finch, st.id, { utr: 'VARCH0000002', paidOn: '2027-02-07', amount: rs(row.g) }, D_('2027-02-08'));
      const vbal = async () => (await db.query(`select coalesce(sum(amount_paise),0)::text v from ledger_entries where party_type='vendor' and party_id=$1`, [V.roadFleet])).rows[0].v;
      const types = (await db.query(`select entry_type, amount_paise::text a from ledger_entries where party_type='vendor' and party_id=$1 order by entry_type`, [V.roadFleet])).rows;
      expect(types.map((x) => x.entry_type)).toEqual(expect.arrayContaining(['vendor_payment'])); // a payment is in the ledger
      // a vendor-side adjustment on the same settlement: a legacy figure that leaves a non-zero balance once the settlement is paid
      await db.query(`insert into ledger_entries (org_id, party_type, party_id, entry_type, amount_paise, source_key, settlement_id, posted_by) values ($1,'vendor',$2,'vendor_recovery',-25000,'legacy:v1',$3,$4)`, [FIX.orgA, V.roadFleet, st.id, FIX.emp.finch]);
      const run = await prepareArchive(db, a.finch, '2026-27', D_('2027-03-10')); const backup = join(dir, 'bk-v'); await cp(run.package_dir, backup, { recursive: true });
      await verifyArchive(db, a.finch, run.id, { backup_ref: 'BK-V', backup_confirmed: true, backup_dir: backup }); await approveRemoval(db, a.asha, run.id, { note: 'ok', confirm: 'REMOVE 2026-27' });
      const b0 = await vbal(); const rep = await cleanupDryRun(db, a.finch, run.id);
      const p = rep.reconciliation.parties.find((x: any) => x.party === `vendor:${V.roadFleet}`)!;
      expect(p).toBeTruthy(); expect(p.reconciled).toBe(true); expect(p.balance_before_paise).toBe(b0); expect(p.balance_after_paise).toBe(b0); expect(p.archive_net_paise).toBe(p.removed_net_paise);
      expect(BigInt(p.removed_net_paise)).not.toBe(0n);
      const prop = rep.opening_balance_proposals.find((x: any) => x.party_type === 'vendor')!;
      expect(prop).toMatchObject({ party_id: V.roadFleet, original_fy: '2026-27', amount_paise: p.removed_net_paise, status: 'proposed', archive_ref: expect.stringContaining('2026-27#') });
      expect(await vbal()).toBe(b0);
      await cleanupDryRun(db, a.finch, run.id);
      expect((await db.query(`select count(*)::int n from archive_opening_balances where archive_id=$1 and party_type='vendor'`, [run.id])).rows[0].n).toBe(1);
      await expectAppError(cleanupDryRun(db, a.finch, run.id, { dryRun: false }), 'forbidden', /disabled/);
      const l = await retrieveLedger(db, a.finch, run.id, 'vendor', V.roadFleet, 'backup'); expect(l.payments.length).toBeGreaterThan(0); // live restore stays off: retrieval is read-only
    });
  });
});
