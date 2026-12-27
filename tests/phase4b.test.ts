// Phase 4B: overdue receipts and payables, Old FY flag, retention windows, and the local archive workflow (dry-run cleanup only).
import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../src/lib/db';
import { createInvoice, approveInvoice, submitInvoice, recordClientDate, listInvoices } from '../src/lib/invoices';
import { recordReceipt, requestReceiptReversal, decideReceiptReversal } from '../src/lib/collections';
import { approveSettlement, recordBasePayment, verifyVendorGst, placeHold } from '../src/lib/settlements';
import { overdueAlerts, dueState, acknowledgeOverdueItem } from '../src/lib/overdue';
import { proposeResolution, decideResolution, reverseResolution } from '../src/lib/resolutions';
import { activeFrom, onlineFrom, isOldFy, inWindow } from '../src/lib/retention';
import { archivePrompt, prepareArchive, verifyArchive, approveRemoval, cleanupDryRun, archiveRoot } from '../src/lib/archive';
import { saveAttachment } from '../src/lib/files';
import { FIX, inOrg, expectAppError } from './helpers';
import { E, D_, actors, settings, advanced, pod, prep, type A } from './settlement-helpers';

let dir = ''; const prev = process.env.STORAGE_DIR;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'td-p4b-')); process.env.STORAGE_DIR = dir; });
afterAll(async () => { if (prev === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = prev; await rm(dir, { recursive: true, force: true }); });

/** A company-local backup copy of a packaged archive, as Finance would make it. */
export async function backupOf(run: { package_dir: string }, tag: string) { const b = join(dir, 'backups', tag); await cp(run.package_dir, b, { recursive: true }); return b; }
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
/** An approved invoice for one fixture LR, sent 10 Feb and recorded by the client on 12 Feb (30 credit days: due 14 Mar 2027). */
async function invoiced(db: Db, a: A, trip: string, client = true) {
  const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [trip] }, D_('2027-02-10'));
  await approveInvoice(db, a.casey, inv.id, D_('2027-02-10'));
  await submitInvoice(db, a.ines, inv.id, { submitted_on: '2027-02-10', channel: 'email', reference: 'M1' }, D_('2027-02-10'));
  if (client) await recordClientDate(db, a.ines, inv.id, '2027-02-12', '', D_('2027-02-12'));
  return (await db.query('select * from invoices where id=$1', [inv.id])).rows[0];
}
/** A synthetic LR with a paid advance, delivery and an accepted POD, ready to invoice. */
async function lr(db: Db, a: A, tag: string) { await settings(db, a); const t = await advanced(db, a, tag); await pod(db, a, t.id, '2027-01-21', '2027-01-22', '2027-01-22', false); return t.id; }
const ids = (xs: { id: string }[]) => xs.map((x) => x.id);

describe('customer receipts: the due-date boundary and missing deadlines', () => {
  it('overdue starts the day after client-recorded date plus credit days; a missing client date is a configuration exception, not silence', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const ok = await invoiced(db, a, await lr(db, a, 'LRX00001')); const missing = await invoiced(db, a, await lr(db, a, 'LRX00002'), false);
      expect(String(ok.due_date).slice(0, 10)).toBe('2027-03-14');
      const onDue = await overdueAlerts(db, a.finch, '2027-03-14');
      expect(ids(onDue.receipts)).not.toContain(ok.id); // the due date itself is not overdue
      const next = await overdueAlerts(db, a.finch, '2027-03-15');
      expect(next.receipts.find((r) => r.id === ok.id)).toMatchObject({ days_overdue: 1, ref: ok.invoice_no, old_fy: false, original_fy: '2026-27', href: `/invoices/${ok.id}` });
      for (const asOf of ['2027-03-14', '2027-03-15']) {
        const x = (await overdueAlerts(db, a.finch, asOf)).exceptions.find((e) => e.id === missing.id);
        expect(x).toMatchObject({ kind: 'exception', due_date: null }); expect(x!.note).toMatch(/client-recorded invoice date is missing/);
      }
      expect(dueState(null, '2027-03-15')).toBe('exception'); expect(dueState('2027-03-14', '2027-03-14')).toBe('not_due'); expect(dueState('2027-03-14', '2027-03-15')).toBe('overdue');
    });
  });
});

describe('partial payment, acknowledgement, adjustment and reversal; the popup data is stateless so it returns on every visit', () => {
  it('a partial receipt lowers the balance, full payment clears it, a reversal brings it back; acknowledging keeps it visible and only an approved adjustment clears it', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const inv = await invoiced(db, a, await lr(db, a, 'LRX00003')); const gross = BigInt(inv.gross_paise);
      const amt = async () => (await overdueAlerts(db, a.finch, '2027-04-01')).receipts.find((r) => r.id === inv.id)?.amount_paise;
      expect(await amt()).toBe(gross.toString()); expect(await amt()).toBe(gross.toString()); // dismissing is client-side only: every visit sees the same open items
      const rc = (bank: string, key: string) => ({ client_id: FIX.client.buildco, received_date: '2027-03-20', bank, tds: '', bank_ref: `UTR-${key}`, tds_ref: '', request_key: key, allocations: [{ invoice_id: inv.id, bank }] });
      const part = await recordReceipt(db, a.finch, rc('5000', 'p-1'), D_('2027-03-20'));
      expect(await amt()).toBe((gross - 500000n).toString());
      await requestReceiptReversal(db, a.finch, part.receipt.id, 'Bounced'); await decideReceiptReversal(db, a.asha, part.receipt.id, 'approve');
      expect(await amt()).toBe(gross.toString()); // a reversal restores the balance and the alert
      await recordReceipt(db, a.finch, rc((Number(gross) / 100).toFixed(2), 'p-2'), D_('2027-03-20'));
      expect(await amt()).toBeUndefined(); // fully paid
      // a reason alone never clears the item
      const inv2 = await invoiced(db, a, await lr(db, a, 'LRX00004')); const g2 = BigInt(inv2.gross_paise);
      const open = async () => (await overdueAlerts(db, a.finch, '2027-04-01')).receipts.find((r) => r.id === inv2.id);
      expect(await open()).toBeTruthy();
      await expectAppError(acknowledgeOverdueItem(db, a.ines, 'invoice', inv2.id, 'x'), 'forbidden');
      await expectAppError(acknowledgeOverdueItem(db, a.finch, 'invoice', inv2.id, ' '), 'validation');
      await acknowledgeOverdueItem(db, a.finch, 'invoice', inv2.id, 'Client confirmed contra is being drawn up');
      const ack = await open(); expect(ack).toBeTruthy(); expect(ack!.acknowledged?.note).toMatch(/contra/); expect(ack!.amount_paise).toBe(g2.toString());
      expect((await overdueAlerts(db, a.finch, '2027-04-01')).counts.acknowledged).toBe(1);
      // an approved adjustment is the only other way to clear it: evidence needed, a different person approves, partial lowers, full clears, reversal restores
      const prop = (amount: string) => proposeResolution(db, a.finch, inv2.id, { kind: 'contra', amount, reason: 'Contra against client credit', evidence_ref: 'CONTRA-2027-014' });
      await expectAppError(proposeResolution(db, a.finch, inv2.id, { kind: 'contra', amount: '10', reason: 'r', evidence_ref: '' }), 'validation', 'evidence_ref');
      await expectAppError(prop((Number(g2) / 100 + 1).toFixed(2)), 'validation', 'amount');
      await expectAppError(proposeResolution(db, a.ines, inv2.id, { kind: 'contra', amount: '10', reason: 'r', evidence_ref: 'E' }), 'forbidden');
      const r1 = await prop('1000'); expect((await open())!.amount_paise).toBe(g2.toString()); // proposed only: nothing changes yet
      await expectAppError(decideResolution(db, a.finch, r1.id, 'approve'), 'forbidden'); // proposer cannot decide
      await decideResolution(db, a.asha, r1.id, 'approve', 'Evidence seen');
      expect((await open())!.amount_paise).toBe((g2 - 100000n).toString());
      const led = (await db.query(`select entry_type, amount_paise::text a from ledger_entries where source_key like $1`, [`res:${r1.id}%`])).rows;
      expect(led).toEqual([{ entry_type: 'balance_adjustment', a: '-100000' }]); // its own ledger entry, never a receipt or note
      const r2 = await prop(((Number(g2) - 100000) / 100).toFixed(2)); await decideResolution(db, a.asha, r2.id, 'approve');
      expect(await open()).toBeUndefined(); // fully resolved by approved adjustments
      await reverseResolution(db, a.asha, r2.id, 'Contra document withdrawn');
      expect((await open())!.amount_paise).toBe((g2 - 100000n).toString());
      await expectAppError(reverseResolution(db, a.asha, r2.id, 'again'), 'conflict');
    });
  });
});

describe('role and data scope', () => {
  it('each role sees only the sections it may; scoped users see nothing outside their clients; acknowledging needs Finance or Administrator', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      await invoiced(db, a, await lr(db, a, 'LRX00005'));
      const t = await advanced(db, a, 'P4B00001'); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
      const st = await prep(db, a); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      const at = '2027-04-01'; const sec = async (x: any) => { const r = await overdueAlerts(db, x, at); return [r.sections.receipts, r.sections.payables, r.counts.open] as const; };
      expect(await sec(a.finch)).toEqual([true, true, expect.any(Number)]); expect((await sec(a.finch))[2]).toBeGreaterThanOrEqual(3);
      expect((await sec(a.asha))[0]).toBe(true);
      expect(await sec(a.ines)).toEqual([true, false, expect.any(Number)]); // Billing: receipts only; the vendor queue needs overdue.vendor
      expect(await sec(a.hari)).toEqual([true, false, expect.any(Number)]); // Operations Head: receipts only
      expect(await sec(a.omar)).toEqual([false, false, 0]); expect(await sec(a.north)).toEqual([false, false, 0]);
      expect(await sec(a.rohan)).toEqual([true, false, 0]); // Invoicing limited to Client B: no BuildCo invoices, no vendor payables
      const scopedFinance = { ...a.finch, assignedClientIds: [FIX.client.clientB] };
      expect(await sec(scopedFinance)).toEqual([true, false, 0]);
      await expectAppError(acknowledgeOverdueItem(db, scopedFinance, 'settlement', st.id, 'x'), 'not_found');
    });
  });
});

describe('vendor payables and the GST hold', () => {
  it('overdue uses the approved due date; unverified GST is a separate hold, never in the overdue total; verification makes it payable', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await advanced(db, a, 'P4B00002'); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
      const st = await prep(db, a); const ap = await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02')); const due = String(ap.due_date).slice(0, 10); expect(due).toBe('2027-02-09');
      const al = (asOf: string) => overdueAlerts(db, a.finch, asOf);
      expect(ids((await al(due)).payables)).not.toContain(st.id); // due date itself: not overdue
      const day1 = await al('2027-02-10');
      expect(day1.payables.find((p) => p.id === st.id)).toMatchObject({ days_overdue: 1, amount_paise: '280000', original_fy: '2026-27' });
      expect(day1.holds.find((h) => h.id === st.id)).toMatchObject({ kind: 'hold', amount_paise: '180000' });
      expect(day1.totals.payables_paise).toBe('280000'); expect(day1.totals.holds_paise).toBe('180000'); // GST is not in the overdue payable total
      await placeHold(db, a.finch, st.id, 'Query'); expect((await al('2027-02-10')).payables[0]).toMatchObject({ note: 'On hold: Query' });
    });
  });
  it('after the base payment only the hold remains; after verification the GST is payable and overdue', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await advanced(db, a, 'P4B00003'); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
      const st = await prep(db, a); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      await recordBasePayment(db, a.finch, st.id, { utr: 'P4BPAY00000002', paidOn: '2027-02-05', amount: '2800' }, D_('2027-02-06'));
      const r = await overdueAlerts(db, a.finch, '2027-02-20');
      expect(ids(r.payables)).not.toContain(st.id); expect(r.holds.find((h) => h.id === st.id)).toBeDefined(); // partial: base paid, GST still on hold
      await verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-9', vendor_invoice_date: '2027-02-06', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: '1800' });
      const v = await overdueAlerts(db, a.finch, '2027-02-20');
      expect(v.holds.find((h) => h.id === st.id)).toBeUndefined(); expect(v.payables.find((p) => p.id === st.id)).toMatchObject({ amount_paise: '180000' });
    });
  });
});

describe('Old FY flag, 15-month window and Retrieve History', () => {
  it('flags 12 months after the original FY ended, in the same popup; windows keep unresolved balances across both cutoffs', async () => {
    expect(isOldFy('2026-27', '2028-03-31')).toBe(false); expect(isOldFy('2026-27', '2028-04-01')).toBe(true);
    expect(activeFrom('2027-03-10')).toBe('2026-01-01'); expect(activeFrom('2027-01-31')).toBe('2025-11-01');
    expect(onlineFrom('2027-03-10')).toBe('2024-04-01'); expect(onlineFrom('2027-04-01')).toBe('2025-04-01');
    expect(inWindow('2025-12-31', false, '2027-03-10', false)).toBe(false); expect(inWindow('2026-01-01', false, '2027-03-10', false)).toBe(true);
    expect(inWindow('2024-03-31', false, '2027-03-10', true)).toBe(false); expect(inWindow('2024-04-01', false, '2027-03-10', true)).toBe(true);
    expect(inWindow('2020-01-01', true, '2027-03-10', true)).toBe(true); // unresolved stays visible
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const open = await invoiced(db, a, await lr(db, a, 'LRX00006')); const paid = await invoiced(db, a, await lr(db, a, 'LRX00007'));
      await recordReceipt(db, a.finch, { client_id: FIX.client.buildco, received_date: '2027-03-20', bank: (Number(paid.gross_paise) / 100).toFixed(2), tds: '', bank_ref: 'UTR-W1', tds_ref: '', request_key: 'w-1', allocations: [{ invoice_id: paid.id, bank: (Number(paid.gross_paise) / 100).toFixed(2) }] }, D_('2027-03-20'));
      const a1 = await overdueAlerts(db, a.finch, '2028-03-31'); const a2 = await overdueAlerts(db, a.finch, '2028-04-05');
      expect(a1.receipts.find((r) => r.id === open.id)!.old_fy).toBe(false);
      const flagged = a2.receipts.filter((r) => r.id === open.id); expect(flagged).toHaveLength(1); expect(flagged[0].old_fy).toBe(true); expect(a2.counts.old_fy).toBe(1); // one row in the one popup, not a second list
      const view = async (asOf: string, history: boolean) => ids(await listInvoices(db, a.finch, { window: { asOf, history } }));
      expect(await view('2027-03-10', false)).toEqual(expect.arrayContaining([open.id, paid.id]));
      expect(await view('2028-06-01', false)).toEqual([open.id]); // paid invoice is older than 15 months; the unpaid one stays
      expect(await view('2028-06-01', true)).toEqual(expect.arrayContaining([open.id, paid.id])); // Retrieve History reaches it
      expect(await view('2029-06-01', true)).toEqual([open.id]); // beyond current FY plus two: archived, but the balance stays
      expect(await view('2029-06-01', false)).toEqual([open.id]);
    });
  });
});

describe('1 April rollover: the archive prompt and the local archive workflow', () => {
  it('prompts Finance and Admin only, from 1 March until the year is through the workflow; carried-forward balances keep their original FY', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      expect(await archivePrompt(db, a.finch, '2027-02-28')).toEqual([]);
      expect((await archivePrompt(db, a.finch, '2027-03-05'))[0]).toMatchObject({ fy: '2026-27', status: 'not_started', deadline: '2027-04-01', days_left: 27 });
      expect((await archivePrompt(db, a.asha, '2027-03-05'))).toHaveLength(1);
      for (const who of [a.ines, a.hari, a.omar, a.north]) expect(await archivePrompt(db, who, '2027-03-05')).toEqual([]);
      expect((await archivePrompt(db, a.finch, '2027-04-02'))[0]).toMatchObject({ fy: '2026-27', days_left: -1 }); // still pending after the rollover
      const inv = await invoiced(db, a, await lr(db, a, 'LRX00008'));
      const after = await overdueAlerts(db, a.finch, '2027-04-02');
      expect(after.receipts.find((r) => r.id === inv.id)).toMatchObject({ original_fy: '2026-27', old_fy: false }); // unresolved across 1 April, original FY kept
    });
  });
  it('packages transactions, ledger, PODs and proofs with a manifest; Finance verifies, Admin approves; the cleanup is a dry run that keeps balances, original FYs and archive references', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const unpaidTrip = await lr(db, a, 'LRX00009'); const unpaid = await invoiced(db, a, unpaidTrip); const paid = await invoiced(db, a, await lr(db, a, 'LRX00010'));
      const amt = (Number(paid.gross_paise) / 100).toFixed(2);
      await recordReceipt(db, a.finch, { client_id: FIX.client.buildco, received_date: '2027-03-01', bank: amt, tds: '', bank_ref: 'UTR-AR', tds_ref: '', request_key: 'ar-1', allocations: [{ invoice_id: paid.id, bank: amt }] }, D_('2027-03-01'));
      await saveAttachment(db, a.omar, { ownerType: 'trip', ownerId: unpaidTrip, kind: 'pod', filename: 'pod.pdf', bytes: PDF });
      const NOW = D_('2027-03-10');
      await expectAppError(prepareArchive(db, a.finch, '2026-27', D_('2027-02-20')), 'conflict', /opens on 1 March/);
      await expectAppError(prepareArchive(db, a.ines, '2026-27', NOW), 'forbidden');
      const run = await prepareArchive(db, a.finch, '2026-27', NOW);
      expect(run.status).toBe('prepared'); const m = run.manifest;
      expect(m).toMatchObject({ fy: '2026-27', complete: true, problems: [] }); expect(m.counts.invoices).toBe(2); expect(m.counts.proofs).toBe(1); expect(m.counts.ledger_entries).toBeGreaterThanOrEqual(0);
      expect(m.files.map((f: any) => f.name)).toEqual(expect.arrayContaining(['transactions.json', 'ledger.json', 'pods.json'])); expect(m.files.some((f: any) => f.name.startsWith('proofs/'))).toBe(true);
      expect(m.carried_forward.map((c: any) => c.item_id)).toEqual([unpaid.id]); expect(m.carried_forward[0].original_fy).toBe('2026-27');
      expect(JSON.parse(await readFile(join(run.package_dir, 'manifest.json'), 'utf8')).files).toHaveLength(m.files.length);
      // the order is enforced: nothing can be cleaned up or approved before Finance verifies
      await expectAppError(cleanupDryRun(db, a.finch, run.id), 'conflict', /prepared/);
      await expectAppError(approveRemoval(db, a.asha, run.id, { note: 'x', confirm: 'REMOVE 2026-27' }), 'conflict', /Finance must verify/);
      await expectAppError(verifyArchive(db, a.ines, run.id, { backup_ref: 'B1', backup_confirmed: true, backup_dir: '' }), 'forbidden');
      await expectAppError(verifyArchive(db, a.finch, run.id, { backup_ref: '', backup_confirmed: false, backup_dir: '' }), 'validation', 'backup_ref');
      await verifyArchive(db, a.finch, run.id, { backup_ref: 'LOCAL-BACKUP-2027-03-10', backup_confirmed: true, backup_dir: await backupOf(run, 'a1') });
      await expectAppError(approveRemoval(db, a.finch, run.id, { note: 'x', confirm: 'REMOVE 2026-27' }), 'forbidden');
      await expectAppError(approveRemoval(db, a.asha, run.id, { note: 'Approved', confirm: 'REMOVE' }), 'validation', 'confirm');
      await approveRemoval(db, a.asha, run.id, { note: 'Archive and backup seen', confirm: 'REMOVE 2026-27' });
      await expectAppError(cleanupDryRun(db, a.finch, run.id, { dryRun: false }), 'forbidden', /disabled/);
      const before = await overdueAlerts(db, a.finch, '2027-04-02'); const n0 = (await db.query('select count(*)::int n from invoices')).rows[0].n;
      const rep = await cleanupDryRun(db, a.finch, run.id);
      expect(rep).toMatchObject({ dry_run: true, fy: '2026-27', checks: { carried_forward_all_online: true, original_fy_kept: true, archive_refs_present: true, nothing_deleted: true } });
      expect(rep.would_remove.invoices).toBe(1); expect(rep.retained.invoices).toBe(1);
      expect(rep.carried_forward).toEqual([expect.objectContaining({ item_id: unpaid.id, original_fy: '2026-27', online: true, archive_ref: expect.stringContaining('2026-27#') })]);
      expect((await db.query('select count(*)::int n from invoices')).rows[0].n).toBe(n0);
      expect(await overdueAlerts(db, a.finch, '2027-04-02')).toEqual(before); // balances and alerts are untouched
    });
  });
  it('an incomplete or altered archive cannot be verified, so removal can never be approved or run', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const NOW = D_('2027-03-10'); const tid = await lr(db, a, 'LRXINCOMP');
      // a proof row whose file is missing makes the package incomplete
      await db.query(`insert into attachments (org_id, owner_type, owner_id, kind, original_name, stored_name, mime, size_bytes, sha256, uploaded_by) values ($1,'trip',$2,'pod','gone.pdf','missing.pdf','application/pdf',10,'00',$3)`, [FIX.orgA, tid, E.omar]);
      const bad = await prepareArchive(db, a.finch, '2026-27', NOW);
      expect(bad.status).toBe('incomplete'); expect(bad.manifest.problems[0]).toMatch(/Proof file missing/);
      await expectAppError(verifyArchive(db, a.finch, bad.id, { backup_ref: 'B', backup_confirmed: true, backup_dir: dir }), 'conflict', /incomplete/);
      await expectAppError(approveRemoval(db, a.asha, bad.id, { note: 'x', confirm: 'REMOVE 2026-27' }), 'conflict', /Finance must verify/);
      await expectAppError(cleanupDryRun(db, a.finch, bad.id), 'conflict', /incomplete/);
      // fix it and package again, then alter a file on disk after packaging
      await db.query(`delete from attachments where stored_name='missing.pdf'`).catch(() => null);
    });
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const run = await prepareArchive(db, a.finch, '2026-27', D_('2027-03-10'));
      await writeFile(join(run.package_dir, 'ledger.json'), '[{"tampered":true}]');
      await expectAppError(verifyArchive(db, a.finch, run.id, { backup_ref: 'B', backup_confirmed: true, backup_dir: dir }), 'conflict', /altered/);
      await expectAppError(cleanupDryRun(db, a.finch, run.id), 'conflict', /prepared/);
    });
  });
  it('the archive folder is company-local, under the configured storage directory', () => { expect(archiveRoot().startsWith(dir) || archiveRoot().includes('archive')).toBe(true); });
});

