import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { createBatch, financeDecide, recordPayment, saveAdvance, submitAdvance, verifyBatch } from '../src/lib/advances';
import { approveInvoice, createInvoice, eligibleLrs, rejectInvoice } from '../src/lib/invoices';
import { approveSettlement, recordBasePayment, verifyVendorGst } from '../src/lib/settlements';
import { proposeAdjustment, reviewAdjustment } from '../src/lib/adjustments';
import { approvalQueues } from '../src/lib/approvals';
import { salesReport } from '../src/lib/reports';
import { confirmZeroAdvance } from '../src/lib/trips';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, issue, pod, prep, D_, TODAY, V } from './settlement-helpers';

const org = (fn: (db: Db, a: Awaited<ReturnType<typeof actors>>) => Promise<void>) => () => inOrg(FIX.orgA, async (db) => { const a = await actors(db); await settings(db, a); await fn(db, a); });
const rs = (p: unknown) => (Number(p) / 100).toFixed(2);

describe('finance links', () => {
  it('a UTR used for a vendor F&F is refused on an advance, and a payment cannot predate the approval', org(async (db, a) => {
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23'); const st = await prep(db, a); await approveSettlement(db, a.finch, st.id);
    await expectAppError(recordBasePayment(db, a.finch, st.id, { utr: 'FNFUTR000001', paidOn: '2026-12-01', amount: rs(st.base_payable_paise) }), 'validation', 'paid_on');
    await recordBasePayment(db, a.finch, st.id, { utr: 'FNFUTR000001', paidOn: TODAY, amount: rs(st.base_payable_paise) });
    const t2 = await issue(db, a); const adv = await saveAdvance(db, a.hari, t2.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
    const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b.id, 'verify');
    const amount = rs((await db.query('select bank_paise from advances where id=$1', [adv.id])).rows[0].bank_paise);
    await expectAppError(recordPayment(db, a.finch, b.id, { vendorId: V.roadFleet, utr: 'fnfutr000001', paidOn: TODAY, amount }), 'validation', 'utr');
    await recordPayment(db, { ...a.finch, role: 'finance_executive', overrides: {} }, b.id, { vendorId: V.roadFleet, utr: 'ADVUTR000002', paidOn: TODAY, amount });
  }));
  it('one vendor invoice cannot release GST on two settlements', org(async (db, a) => {
    const inv = { vendor_invoice_no: 'VI-77', vendor_invoice_date: '2027-02-03', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02' };
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23'); const s1 = await prep(db, a); await approveSettlement(db, a.finch, s1.id);
    await verifyVendorGst(db, a.finch, s1.id, { ...inv, gst_amount: rs(s1.gst_paise) });
    const t2 = await issue(db, a, '2027-01-30'); await pod(db, a, t2.id, '2027-02-01', '2027-02-20'); const s2 = await prep(db, a, '2027-02'); await approveSettlement(db, a.finch, s2.id, {}, D_('2027-02-21'));
    await expectAppError(verifyVendorGst(db, a.finch, s2.id, { ...inv, vendor_invoice_no: 'vi-77', gst_amount: rs(s2.gst_paise) }), 'validation', 'vendor_invoice_no');
  }));
  it('the preparer can withdraw an unapproved invoice, which frees its LR and is not reported back as turned down', org(async (db, a) => {
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23', '2027-01-23', false);
    await confirmZeroAdvance(db, a.finch, t.id, 'None needed'); const mk = () => createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-23', trip_ids: [t.id] }, D_('2027-01-23'));
    const inv = await mk(); await expectAppError(rejectInvoice(db, a.ines, inv.id, ' '), 'validation', 'reason');
    await rejectInvoice(db, a.ines, inv.id, 'Wrong date'); expect((await eligibleLrs(db, a.ines)).map((x) => x.id)).toContain(t.id);
    expect((await approvalQueues(db, a.ines)).find((q) => q.key === 'sent-back')!.items.some((x) => x.todo === 'Wrong date')).toBe(false);
    const again = await mk(); await approveInvoice(db, a.finch, again.id, D_('2027-01-23')); await expectAppError(rejectInvoice(db, a.ines, again.id, 'late'), 'conflict');
  }));
  it('margin uses what was billed, and drops the cost when a later recovery is deducted', org(async (db, a) => {
    const before = (await salesReport(db, a.finch, '2027-01', '2027-01-31')).grossMargin as any;
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23'); const s1 = await prep(db, a); await approveSettlement(db, a.finch, s1.id);
    const il = (await db.query(`select l.base_paise, l.adjustments_paise, i.invoice_date::text d from invoice_lrs l join invoices i on i.id=l.invoice_id where l.trip_id=$1 and l.active`, [t.id])).rows[0];
    const g = async () => (await salesReport(db, a.finch, il.d.slice(0, 7), `${il.d.slice(0, 7)}-28`)).grossMargin as any; const one = await g();
    expect(Number(one.revenue) - Number(before.revenue ?? 0)).toBe(Number(il.base_paise) + Number(il.adjustments_paise));
    const r = await proposeAdjustment(db, a.ines, t.id, { category: 'other', vendor_effect: 'recovery', vendor_amount: '300', reason: 'Late claim' }); await reviewAdjustment(db, a.finch, r.id, 'approve');
    const t2 = await issue(db, a, '2027-01-30'); await pod(db, a, t2.id, '2027-02-01', '2027-02-20'); const s2 = await prep(db, a, '2027-02'); await approveSettlement(db, a.finch, s2.id, {}, D_('2027-02-21'));
    expect(Number(one.vendorCost) - Number((await g()).vendorCost)).toBe(30000);
  }));
});
