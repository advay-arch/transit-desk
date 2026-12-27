// Phase 4C: synthetic HDFC batch and Tally export. Files are labelled synthetic; generating a bank file records no payment.
import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../src/lib/db';
import { prepareSettlement, approveSettlement, recordBasePayment, verifyVendorGst, placeHold, releaseHold, previewSettlement } from '../src/lib/settlements';
import { createInvoice } from '../src/lib/invoices';
import { previewBankBatch, prepareBankBatch, approveBankBatch, reconcileBatch, downloadBankBatch, cancelBankBatch, bankAudit } from '../src/lib/bank';
import { SYNTHETIC_MAP, previewTally, generateTally, downloadTally, cancelTally, tallyAudit, recordTallyOutcome, tallyStatus, validateMonthAgainstSample } from '../src/lib/tally';
import { FIX, inOrg, expectAppError } from './helpers';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment } from '../src/lib/advances';
import { D_, V, actors, settings, advanced, pod, issue, type A } from './settlement-helpers';

let dir = ''; const prev = process.env.STORAGE_DIR;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'td-p4c-')); process.env.STORAGE_DIR = dir; });
afterAll(async () => { if (prev === undefined) delete process.env.STORAGE_DIR; else process.env.STORAGE_DIR = prev; await rm(dir, { recursive: true, force: true }); });

async function approved(db: Db, a: A, tag: string) {
  await settings(db, a); const t = await advanced(db, a, tag); await pod(db, a, t.id, '2027-01-21', '2027-01-22');
  const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }, D_('2027-02-01')); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
  return { t, st, row: (await db.query('select base_payable_paise::text b, gst_paise::text g from vendor_settlements where id=$1', [st.id])).rows[0] };
}
const rs = (x: string) => (Number(x) / 100).toFixed(2);

/** An advance sheet that is verified but not yet paid: ₹5,000 bank plus 20 L diesel, for the HDFC advance lines. */
async function unpaidSheet(db: Db, a: A) {
  await settings(db, a); const t = await issue(db, a); const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '5152.60', diesel_litres: '20.00', pump_id: FIX.pump.sample });
  await submitAdvance(db, a.omar, adv.id); await financeDecide(db, a.finch, adv.id, 'accept'); const bt = await createBatch(db, a.finch, { sheetDate: '2027-02-01', advanceIds: [adv.id] }, D_('2027-02-01')); await verifyBatch(db, a.casey, bt.id, 'verify');
  return { t, adv, bt, a: (await db.query('select bank_paise::text b, diesel_paise::text d from advance_batch_rows where advance_id=$1', [adv.id])).rows[0] };
}

describe('HDFC batch: maker/checker (synthetic template)', () => {
  it('prepare freezes, a different Finance user approves, release is separate from payment; roles and replays are enforced', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const { st, row } = await approved(db, a, 'LRH00001');
      await expectAppError(previewBankBatch(db, a.ines), 'forbidden'); await expectAppError(prepareBankBatch(db, a.asha, [`${st.id}:base`]), 'forbidden');
      const pv = await previewBankBatch(db, a.asha); expect(pv.lines.find((l) => l.key === `${st.id}:base`)).toMatchObject({ ok: true, amount_paise: row.b }); expect(pv.lines.some((l) => l.key === `${st.id}:gst`)).toBe(false);
      await expectAppError(prepareBankBatch(db, a.finch, []), 'validation'); await expectAppError(prepareBankBatch(db, a.finch, [`${st.id}:gst`]), 'validation');
      const n0 = (await db.query('select count(*)::int n from settlement_payments')).rows[0].n;
      const b = await prepareBankBatch(db, a.finch, [`${st.id}:base`], D_('2027-02-03'));
      expect(b).toMatchObject({ status: 'prepared', line_count: 1, total_paise: row.b, approved_by: null }); expect(b.frozen_hash).toMatch(/^[0-9a-f]{64}$/);
      await expectAppError(downloadBankBatch(db, a.finch, b.id), 'conflict', /not been approved/); // no file before approval
      await expectAppError(approveBankBatch(db, a.finch, b.id), 'forbidden', /different Finance user/); // the maker cannot check
      await expectAppError(approveBankBatch(db, a.asha, b.id), 'forbidden'); // Admin reviews, does not approve
      await expectAppError(prepareBankBatch(db, a.casey, [`${st.id}:base`]), 'validation'); // the line is already frozen in a live batch
      await approveBankBatch(db, a.casey, b.id); await expectAppError(approveBankBatch(db, a.casey, b.id), 'conflict');
      await expectAppError(downloadBankBatch(db, a.asha, b.id), 'forbidden'); // full account numbers stay with Finance
      const file = await downloadBankBatch(db, a.casey, b.id, D_('2027-02-03')); const text = file.body.toString();
      expect(text).toMatch(/NOT FOR BANK UPLOAD/); expect(text).toContain(rs(row.b)); expect(text).toMatch(/TEST0000001/);
      expect((await db.query('select count(*)::int n from settlement_payments')).rows[0].n).toBe(n0); // releasing records no payment
      expect(await reconcileBatch(db, a.asha, b.id)).toMatchObject({ total_matches: true, mismatches: 0, awaiting_paise: row.b, paid_paise: '0' });
      await downloadBankBatch(db, a.finch, b.id); // a replay re-verifies and is audited, it does not rewrite the file
      expect((await bankAudit(db, a.asha, b.id)).map((x) => x.action)).toEqual(['prepare', 'approve', 'release', 'download', 'download']);
      expect(JSON.stringify(await bankAudit(db, a.asha, b.id)).replace(/[0-9a-f]{64}/g, "")).not.toMatch(/\d{9,18}/); // (hashes are random hex and can hold digit runs) no full account number in the trail
      await recordBasePayment(db, a.finch, st.id, { utr: 'HDFCUTR000001', paidOn: '2027-02-04', amount: rs(row.b) }, D_('2027-02-05'));
      const rec = await reconcileBatch(db, a.finch, b.id); expect(rec.rows[0]).toMatchObject({ state: 'paid', utr: 'HDFCUTR000001' });
      await expectAppError(cancelBankBatch(db, a.finch, b.id, 'oops'), 'conflict'); await expectAppError(cancelBankBatch(db, a.finch, b.id, ' '), 'validation');
      // the GST leg is its own line after the GSTR-2B verification, in its own batch
      await verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-H', vendor_invoice_date: '2027-02-06', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: rs(row.g) });
      const b2 = await prepareBankBatch(db, a.casey, [`${st.id}:gst`], D_('2027-02-07')); expect(b2.total_paise).toBe(row.g); await approveBankBatch(db, a.finch, b2.id);
      const f2 = await downloadBankBatch(db, a.casey, b2.id); await writeFile(join(dir, (await db.query('select file_path from bank_batches where id=$1', [b2.id])).rows[0].file_path), 'tampered'); void f2;
      await expectAppError(downloadBankBatch(db, a.casey, b2.id), 'conflict', /checksum/);
      await cancelBankBatch(db, a.finch, b2.id, 'Regenerate'); expect((await previewBankBatch(db, a.finch)).lines.find((l) => l.key === `${st.id}:gst`)?.ok).toBe(true); // freed
    });
  });
  it('revalidates at approval and at release: a hold, a changed beneficiary bank or a payment after preparation stops the batch', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const { st, row } = await approved(db, a, 'LRH00002');
      const k = `${st.id}:base`;
      // a hold placed after preparation blocks approval
      const b1 = await prepareBankBatch(db, a.finch, [k], D_('2027-02-03')); await placeHold(db, a.finch, st.id, 'Vendor invoice query');
      await expectAppError(approveBankBatch(db, a.casey, b1.id), 'conflict', /no longer payable/); expect((await db.query('select status from bank_batches where id=$1', [b1.id])).rows[0].status).toBe('prepared');
      await releaseHold(db, a.finch, st.id); await approveBankBatch(db, a.casey, b1.id);
      // a hold between approval and release blocks the file
      await placeHold(db, a.finch, st.id, 'Second query'); await expectAppError(downloadBankBatch(db, a.casey, b1.id), 'conflict', /Not released/); await releaseHold(db, a.finch, st.id);
      // a bank detail change after preparation is caught by the frozen snapshot
      await db.query(`update vendor_banks set account_holder='Someone Else' where vendor_id=$1`, [V.roadFleet]);
      await expectAppError(downloadBankBatch(db, a.casey, b1.id), 'conflict', /bank details changed/);
      await db.query(`update vendor_banks set account_holder='Placeholder Holder' where vendor_id=$1`, [V.roadFleet]);
      // a bad IFSC blocks a new line outright
      await cancelBankBatch(db, a.finch, b1.id, 'redo'); await db.query(`update vendor_banks set ifsc='BAD' where vendor_id=$1`, [V.roadFleet]);
      expect((await previewBankBatch(db, a.finch)).lines.find((l) => l.key === k)!.problems.join()).toMatch(/IFSC/); await expectAppError(prepareBankBatch(db, a.finch, [k]), 'validation', 'lines');
      await db.query(`update vendor_banks set ifsc='TEST0000001' where vendor_id=$1`, [V.roadFleet]);
      // a payment recorded outside the batch makes an unreleased batch unapprovable, and a mismatch on a released one is flagged
      const b2 = await prepareBankBatch(db, a.finch, [k], D_('2027-02-04')); await approveBankBatch(db, a.casey, b2.id); await downloadBankBatch(db, a.casey, b2.id);
      await placeHold(db, a.finch, st.id, 'Held after release'); expect((await reconcileBatch(db, a.finch, b2.id)).warnings).toBe(1); await releaseHold(db, a.finch, st.id);
      await recordBasePayment(db, a.finch, st.id, { utr: 'HDFCUTR000003', paidOn: '2027-02-04', amount: rs(row.b) }, D_('2027-02-05'));
      await db.query(`update bank_batch_lines set amount_paise = amount_paise + 100 where batch_id=$1`, [b2.id]); expect((await reconcileBatch(db, a.finch, b2.id)).mismatches).toBe(1);
    });
  });
  it('advance-sheet lines: bank part only (diesel excluded), LR detail kept, and no duplicate across advance, settlement or batches', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const sh = await unpaidSheet(db, a); const key = `adv:${sh.bt.id}:${V.roadFleet}`;
      expect(BigInt(sh.a.d)).toBeGreaterThan(0n); const bank = sh.a.b;
      const line = (await previewBankBatch(db, a.finch)).lines.find((l) => l.key === key)!; expect(line).toMatchObject({ ok: true, kind: 'advance', amount_paise: bank, diesel_paise: sh.a.d }); expect(line.lrs).toHaveLength(1);
      const b = await prepareBankBatch(db, a.finch, [key], D_('2027-02-03')); expect(b.total_paise).toBe(bank); // diesel is not in the bank total
      await approveBankBatch(db, a.casey, b.id); const text = (await downloadBankBatch(db, a.casey, b.id)).body.toString(); expect(text).toContain(rs(bank)); expect(text).not.toContain(rs(sh.a.d));
      expect((await db.query('select count(*)::int n from bank_batch_line_lrs l join bank_batch_lines x on x.id=l.line_id where x.batch_id=$1 and l.trip_id=$2', [b.id, sh.t.id])).rows[0].n).toBe(1); // the LR is its own row
      await expectAppError(prepareBankBatch(db, a.finch, [key]), 'validation'); // not twice
      // recording the sheet payment (the existing, separate step) moves it from awaiting to paid and removes it from new previews
      await recordPayment(db, a.finch, sh.bt.id, { vendorId: V.roadFleet, utr: 'ADVHDFC00001', paidOn: '2027-02-02', amount: rs(bank) }, D_('2027-02-03'));
      expect((await reconcileBatch(db, a.finch, b.id)).rows[0]).toMatchObject({ state: 'paid', utr: 'ADVHDFC00001' }); expect((await previewBankBatch(db, a.finch)).lines.some((l) => l.key === key)).toBe(false);
      // an LR whose advance is still unpaid cannot be invoiced, so it can never reach a vendor settlement while its advance line is open
      const sh2 = await unpaidSheet(db, a); await pod(db, a, sh2.t.id, '2027-01-21', '2027-01-22', '2027-01-22', false);
      const pre = await previewSettlement(db, a.ines, V.roadFleet, '2027-01'); expect(pre.excluded.find((x: any) => x.trip_id === sh2.t.id)).toMatchObject({ code: 'invoice_pending' });
      await expectAppError(createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-22', trip_ids: [sh2.t.id] }, D_('2027-01-22')), 'validation', 'trip_ids');
    });
  });
});

describe('Tally export (synthetic mapping)', () => {
  it('maps ledger entries to balanced vouchers, never exports an entry twice, and keeps an audit trail', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const { st, row } = await approved(db, a, 'LRT00001');
      await recordBasePayment(db, a.finch, st.id, { utr: 'TALUTR0000001', paidOn: '2027-02-04', amount: rs(row.b) }, D_('2027-02-05'));
      const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      await expectAppError(previewTally(db, a.ines, today, today), 'forbidden'); await expectAppError(generateTally(db, a.asha, today, today), 'forbidden');
      await expectAppError(previewTally(db, a.finch, '2027-05-01', '2027-04-01'), 'validation');
      const pv = await previewTally(db, a.asha, today, today); expect(pv.problems).toEqual([]); expect(pv.vouchers.length).toBeGreaterThan(0);
      const pay = pv.vouchers.find((v) => v.voucher_type === 'Payment')!; expect(pay).toMatchObject({ debit: 'RoadFleet', credit: 'SYN HDFC Bank', amount_paise: row.b }); // a payment debits the vendor, credits the bank
      const stl = pv.vouchers.find((v) => v.source_key.endsWith(':cost'))!; expect(stl.credit).toBe('RoadFleet'); // a settlement credits the vendor payable
      expect(pv.debit_total_paise).toBe(pv.credit_total_paise);
      const e = await generateTally(db, a.finch, today, today); expect(e).toMatchObject({ status: 'generated', voucher_count: pv.vouchers.length }); expect(e.mapping_label).toMatch(/SYNTHETIC/);
      const f = await downloadTally(db, a.finch, e.id); expect(f.body.toString()).toMatch(/NOT FOR IMPORT/); expect(f.body.toString()).toContain(`${e.export_no}-0001`);
      // no duplicates: the same period again has nothing new, and a wider period exports only what is new
      expect((await previewTally(db, a.finch, today, today)).vouchers).toHaveLength(0); expect((await previewTally(db, a.finch, today, today)).exported.length).toBe(pv.vouchers.length);
      await expectAppError(generateTally(db, a.finch, today, today), 'conflict', /already exported/);
      expect((await db.query('select count(*)::int n from (select ledger_entry_id from tally_export_entries where active group by 1 having count(*) > 1) x')).rows[0].n).toBe(0);
      await expect(db.query(`insert into tally_export_entries (org_id, export_id, ledger_entry_id, voucher_no, voucher_type, debit_ledger, credit_ledger, amount_paise) select org_id, export_id, ledger_entry_id, 'X', 'Journal', 'a', 'b', 1 from tally_export_entries limit 1`)).rejects.toThrow(); // the database also refuses a second live export
    });
  });
  it('blocks the period on an unmapped entry; cancelling an export frees its entries; the trail records every step', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const { st } = await approved(db, a, 'LRT00002'); const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
      const e = await generateTally(db, a.finch, today, today); await downloadTally(db, a.finch, e.id);
      await expectAppError(cancelTally(db, a.finch, e.id, ' '), 'validation'); await cancelTally(db, a.finch, e.id, 'Tally rejected the layout');
      expect((await previewTally(db, a.finch, today, today)).vouchers.length).toBe(e.voucher_count); await expectAppError(downloadTally(db, a.finch, e.id), 'conflict');
      expect((await tallyAudit(db, a.asha, e.id)).map((x) => x.action)).toEqual(['generate', 'download', 'cancel']);
      const e2 = await generateTally(db, a.finch, today, today); expect(e2.export_no).not.toBe(e.export_no);
      await writeFile(join(dir, e2.file_path), 'x'); await expectAppError(downloadTally(db, a.finch, e2.id), 'conflict', /checksum/);
      // an entry type with no mapping blocks the period instead of exporting a wrong voucher
      await cancelTally(db, a.finch, e2.id, 'redo'); const saved = SYNTHETIC_MAP.vendor_tds; delete SYNTHETIC_MAP.vendor_tds;
      try { expect((await previewTally(db, a.finch, today, today)).problems.some((p) => /no ledger mapping/.test(p))).toBe(true); await expectAppError(generateTally(db, a.finch, today, today), 'validation', 'period'); } finally { SYNTHETIC_MAP.vendor_tds = saved; }
      expect(st.id).toBeTruthy();
    });
  });
});

describe('Tally: exported, accepted and rejected outcomes', () => {
  it('records the test-company import per voucher; replays and retries never duplicate accepted vouchers; accepted exports cannot be cancelled; a month ties to an approved sample', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const { st, row } = await approved(db, a, 'LRT00003'); await recordBasePayment(db, a.finch, st.id, { utr: 'TALUTR0000003', paidOn: '2027-02-04', amount: rs(row.b) }, D_('2027-02-05'));
      const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); const e = await generateTally(db, a.finch, today, today); const rows = (await db.query('select voucher_no from tally_export_entries where export_id=$1 order by voucher_no', [e.id])).rows.map((r) => r.voucher_no as string);
      expect(rows.length).toBeGreaterThanOrEqual(3); expect(await tallyStatus(db, a.asha, e.id)).toMatchObject({ reconciled: true, exported: { n: rows.length }, accepted: { n: 0 } });
      await expectAppError(recordTallyOutcome(db, a.asha, e.id, { company: 'SYN Test Co', evidence_ref: 'LOG-1', results: [{ voucher_no: rows[0], outcome: 'accepted', tally_ref: 'T-1' }] }), 'forbidden');
      await expectAppError(recordTallyOutcome(db, a.finch, e.id, { company: '', evidence_ref: '', results: [{ voucher_no: rows[0], outcome: 'accepted', tally_ref: 'T-1' }] }), 'validation');
      await expectAppError(recordTallyOutcome(db, a.finch, e.id, { company: 'SYN Test Co', evidence_ref: 'LOG-1', results: [{ voucher_no: rows[0], outcome: 'accepted' }] }), 'validation');
      const res = [{ voucher_no: rows[0], outcome: 'accepted' as const, tally_ref: 'T-1' }, { voucher_no: rows[1], outcome: 'accepted' as const, tally_ref: 'T-2' }, { voucher_no: rows[2], outcome: 'rejected' as const, reason: 'Ledger SYN HDFC Bank not found' }];
      const s1 = await recordTallyOutcome(db, a.finch, e.id, { company: 'SYN Test Co', evidence_ref: 'LOG-1', results: res });
      expect(s1).toMatchObject({ accepted: { n: 2 }, rejected: { n: 1 }, reconciled: true, company: 'SYN Test Co', evidence_ref: 'LOG-1' });
      expect(await recordTallyOutcome(db, a.finch, e.id, { company: 'SYN Test Co', evidence_ref: 'LOG-1', results: res })).toMatchObject({ accepted: { n: 2 }, rejected: { n: 1 } }); // replay: no change
      await expectAppError(recordTallyOutcome(db, a.finch, e.id, { company: 'C', evidence_ref: 'L', results: [{ voucher_no: rows[0], outcome: 'accepted', tally_ref: 'T-9' }] }), 'conflict', /already accepted/); // a different identifier is refused
      await expectAppError(recordTallyOutcome(db, a.finch, e.id, { company: 'C', evidence_ref: 'L', results: [{ voucher_no: rows[1], outcome: 'rejected', reason: 'x' }] }), 'conflict', /reversal path/);
      await expectAppError(recordTallyOutcome(db, a.finch, e.id, { company: 'C', evidence_ref: 'L', results: [{ voucher_no: rows[0], outcome: 'accepted', tally_ref: 'T-2' }] }), 'conflict'); // Tally ids are unique
      // retry: only the rejected entry returns to the preview; accepted ones are never offered again
      const retry = await previewTally(db, a.finch, today, today); expect(retry.vouchers).toHaveLength(1); expect(retry.exported.length).toBe(rows.length - 1);
      const e2 = await generateTally(db, a.finch, today, today); expect(e2.voucher_count).toBe(1);
      expect((await db.query(`select count(*)::int n from tally_export_entries where active and outcome <> 'rejected' group by ledger_entry_id having count(*) > 1`)).rowCount).toBe(0);
      await expectAppError(cancelTally(db, a.finch, e.id, 'undo'), 'conflict', /reversal/); // the first export has accepted vouchers
      await cancelTally(db, a.finch, e2.id, 'Tally closed for the day'); // the retry has none and can be cancelled
      expect((await tallyAudit(db, a.asha, e.id)).map((x) => x.action)).toEqual(['generate', 'record_outcome', 'record_outcome']);
      // closed-month validation against a sample
      const month = today.slice(0, 7); const ok = await validateMonthAgainstSample(db, a.finch, month, { voucher_count: 2, total_paise: s1.accepted.paise });
      expect(ok).toMatchObject({ matches: true, accepted_count: 2 }); expect((await validateMonthAgainstSample(db, a.finch, month, { voucher_count: 3, total_paise: s1.accepted.paise })).matches).toBe(false);
    });
  });
});
