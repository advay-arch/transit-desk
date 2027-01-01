import { gmiDoc, gmiWorkbook } from '@/lib/gmi';
import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { AppError, forbidden, invalid } from '@/lib/errors';
import { requireAbility } from '@/lib/access';
import { istDate, isValidDate } from '@/lib/time';
import { AGE_LABEL, QUEUES, bandOf, partyAgeing, queueRows, receivables, salesReport, type QueueKey } from '@/lib/reports';
import { getInvoice } from '@/lib/invoices';
import { billDoc, billWorkbook } from '@/lib/bill-doc';
import { eligibilityHandoff } from '@/lib/delivery';
import { tripSettlementInputs, vendorPaymentsReport } from '@/lib/settlement-inputs';
import { overdueAlerts } from '@/lib/overdue';
import { buildWorkbook, type Sheet } from '@/lib/xl';

export const dynamic = 'force-dynamic';
const status = { validation: 422, forbidden: 403, not_found: 404, conflict: 409, unauthenticated: 401 } as const;

// Every export re-applies the same scope and ability checks as the page; the UI cannot widen them.
export async function GET(req: Request, ctx: { params: Promise<{ kind: string }> }) {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const { kind } = await ctx.params; const q = new URL(req.url).searchParams;
  const asOf = q.get('asof') && isValidDate(q.get('asof')!) ? q.get('asof')! : istDate(new Date());
  try {
    let fileName = `${kind}-${asOf}`;
    const bytes = await withActor(s, async (db, a): Promise<Buffer> => {
      requireAbility(a, 'report.export'); // viewing a report and exporting it are separate grants
      if (kind === 'queue') {
        const key = q.get('queue') as QueueKey; if (!QUEUES[key]) throw invalid({ queue: 'Unknown queue' });
        const band = q.get('band'); const rows = (await queueRows(db, a, key, asOf)).filter((r) => !band || bandOf(r.age) === band);
        const money = (() => { try { requireAbility(a, 'report.money'); return true; } catch { return false; } })();
        return buildWorkbook(QUEUES[key].label, asOf, [{ name: 'Rows', columns: [{ header: 'Reference', key: 'ref', kind: 'id' }, { header: 'Client', key: 'client_name' }, { header: 'Route / LRs', key: 'route' }, { header: 'Age (days)', key: 'age', kind: 'int' }, { header: 'Age basis', key: 'basis' }, { header: 'Base date', key: 'baseDate', kind: 'date' }, ...(money ? [{ header: 'Pre-GST value', key: 'revenue', kind: 'money' as const }] : []), { header: 'Flag', key: 'note' }], rows: rows.map((r) => ({ ...r, route: r.route ?? r.lrCount, revenue: money ? r.revenue : undefined })) }]);
      }
      if (kind === 'receivables') {
        requireAbility(a, 'report.money');
        const rows = await receivables(db, a, asOf, { dueTodayInFirstBand: q.get('merge') === '1' });
        const sheets: Sheet[] = [{ name: 'Invoices', columns: [{ header: 'Invoice', key: 'invoice_no', kind: 'id' }, { header: 'Party', key: 'client_name' }, { header: 'Invoice date', key: 'invoice_date', kind: 'date' }, { header: 'Due date', key: 'due_date', kind: 'date' }, { header: 'Days past due', key: 'days_past_due', kind: 'int' }, { header: 'State / bucket', key: 'bucket' }, { header: 'Gross', key: 'gross', kind: 'money' }, { header: 'Bank received', key: 'bank', kind: 'money' }, { header: 'TDS', key: 'tds', kind: 'money' }, { header: 'Credits', key: 'credits', kind: 'money' }, { header: 'Outstanding', key: 'outstanding', kind: 'money' }], rows: rows.map((r) => ({ ...r, bucket: AGE_LABEL[r.bucket] ?? r.bucket })) },
          { name: 'Party ageing', columns: [{ header: 'Party', key: 'client_name' }, { header: 'Outstanding', key: 'total', kind: 'money' }], rows: partyAgeing(rows).map((p) => ({ client_name: p.client_name, total: p.total })) }];
        return buildWorkbook('Receivables and ageing', asOf, sheets);
      }
      if (kind === 'invoice') {
        const g = await getInvoice(db, a, q.get('id') ?? '');
        fileName = `Invoice ${String(g.invoice.invoice_no).replace(/[^A-Za-z0-9-]+/g, '-')}`;
        if (g.invoice.bill_format === 'jsw_cement') return billWorkbook(await billDoc(db, g));
        if (g.invoice.bill_format === 'gmi') return gmiWorkbook(await gmiDoc(db, g));
        return buildWorkbook(`Invoice ${g.invoice.invoice_no}`, asOf, [
          { name: 'Invoice', columns: [{ header: 'Invoice ID', key: 'id', kind: 'id' }, { header: 'Invoice no.', key: 'invoice_no', kind: 'id' }, { header: 'Client', key: 'billing_name' }, { header: 'Invoice date', key: 'invoice_date', kind: 'date' }, { header: 'Sent', key: 'submitted_on', kind: 'date' }, { header: 'Client recorded', key: 'client_recorded_on', kind: 'date' }, { header: 'Due', key: 'due_date', kind: 'date' }, { header: 'Base', key: 'base_paise', kind: 'money' }, { header: 'GST', key: 'tax_paise', kind: 'money' }, { header: 'Gross', key: 'gross_paise', kind: 'money' }, { header: 'Status', key: 'status' }], rows: [g.invoice] },
          { name: 'LRs', columns: [{ header: 'Trip ID', key: 'trip_id', kind: 'id' }, { header: 'LR no.', key: 'lr_no', kind: 'id' }, { header: 'Hard copy', key: 'hard_lr_ref', kind: 'id' }, { header: 'Trip date', key: 'trip_date', kind: 'date' }, { header: 'LR revenue', key: 'base_paise', kind: 'money' }, { header: 'Approved extras', key: 'adjustments_paise', kind: 'money' }, { header: 'Active', key: 'active' }], rows: g.lrs }]);
      }
      if (kind === 'sales') {
        const m = /^\d{4}-(0[1-9]|1[0-2])$/.test(q.get('month') ?? '') ? q.get('month')! : asOf.slice(0, 7);
        const r = await salesReport(db, a, m, asOf);
        const line = (label: string, x: typeof r.cur) => ({ label, invoices: x.invoices, invoice_base: x.invoiceBase, notes: x.notesNet, sales: x.sales });
        const g = r.grossMargin;
        return buildWorkbook(`Sales ${m} (FY ${r.fy})`, asOf, [{ name: 'Sales', columns: [{ header: 'Period', key: 'label' }, { header: 'Invoices', key: 'invoices', kind: 'int' }, { header: 'Invoice base', key: 'invoice_base', kind: 'money' }, { header: 'Notes net', key: 'notes', kind: 'money' }, { header: 'Sales ex GST', key: 'sales', kind: 'money' }],
          rows: [line(`${r.from} to ${r.to}`, r.cur), line('Same elapsed days last year', r.prior), line(`FY ${r.fy} to date`, r.ytd), line('FY to date last year', r.priorYtd)] },
          { name: 'Gross margin', columns: [{ header: 'Status', key: 'status' }, { header: 'Settled LRs', key: 'finalisedLrs', kind: 'int' }, { header: 'Invoiced LRs', key: 'invoicedLrs', kind: 'int' }, { header: 'Revenue', key: 'revenue', kind: 'money' }, { header: 'Vendor cost', key: 'vendorCost', kind: 'money' }, { header: 'Margin', key: 'margin', kind: 'money' }],
          rows: [{ status: g.status === 'pending' ? 'Pending vendor settlement' : g.status === 'restricted' ? 'Restricted' : g.status, finalisedLrs: (g as any).finalisedLrs, invoicedLrs: (g as any).invoicedLrs, revenue: (g as any).revenue, vendorCost: (g as any).vendorCost, margin: (g as any).margin }] }]);
      }
      if (kind === 'eligibility') {
        const rows = await eligibilityHandoff(db, a, q.get('month') ?? undefined);
        return buildWorkbook('Settlement eligibility handoff', asOf, [{ name: 'LRs', columns: [{ header: 'Trip ID', key: 'trip_id', kind: 'id' }, { header: 'LR no.', key: 'lr_no', kind: 'id' }, { header: 'Service month', key: 'service_month' }, { header: 'Qualifying receipt', key: 'qualifying_received_date', kind: 'date' }, { header: 'Accepted', key: 'accepted_date', kind: 'date' }, { header: 'Eligible month', key: 'eligible_month' }, { header: 'Rolled from', key: 'rolled_from_month' }, { header: 'Actual delivery missing', key: 'delivery_missing' }, { header: '45-day cutoff', key: 'cutoff_date', kind: 'date' }, { header: 'Vendor F&F forfeited', key: 'vendor_fnf_forfeited' }, { header: 'Forfeiture reason', key: 'forfeiture_reason' }], rows }]);
      }
      if (kind === 'overdue') {
        const al = await overdueAlerts(db, a, asOf);
        if (!al.sections.receipts && !al.sections.payables) throw forbidden('Overdue items are not available to your role');
        const cols = [{ header: 'Ref', key: 'ref', kind: 'id' as const }, { header: 'Party', key: 'party' }, { header: 'Due', key: 'due_date', kind: 'date' as const }, { header: 'Days overdue', key: 'days_overdue', kind: 'int' as const }, { header: 'Amount', key: 'amount_paise', kind: 'money' as const }, { header: 'Original FY', key: 'original_fy' }, { header: 'Old FY', key: 'old' }, { header: 'Note', key: 'note' }];
        const rows = (xs: typeof al.receipts) => xs.map((i) => ({ ...i, old: i.old_fy ? 'Old FY' : '', note: i.note ?? '' })) as unknown as Record<string, unknown>[];
        const sheets: Sheet[] = [];
        if (al.sections.receipts) sheets.push({ name: 'Customer receipts', columns: cols, rows: rows(al.receipts) });
        if (al.sections.payables) sheets.push({ name: 'Vendor payables', columns: cols, rows: rows(al.payables) }, { name: 'GST on hold', columns: cols, rows: rows(al.holds) });
        sheets.push({ name: 'Exceptions', columns: cols, rows: rows(al.exceptions) });
        return buildWorkbook('Overdue receipts and payables', asOf, sheets);
      }
      if (kind === 'vendorpay') {
        const rows = await vendorPaymentsReport(db, a);
        return buildWorkbook('Vendor advance payments', asOf, [{ name: 'Payments', columns: [{ header: 'LR no.', key: 'lr_no', kind: 'id' }, { header: 'Beneficiary', key: 'beneficiary' }, { header: 'UTR', key: 'utr', kind: 'id' }, { header: 'Paid on', key: 'paid_on', kind: 'date' }, { header: 'Kind', key: 'kind' }, { header: 'Status', key: 'status' }, { header: 'Linked existing UTR', key: 'linked' }, { header: 'Allocated to LR', key: 'allocated_paise', kind: 'money' }, { header: 'Batch', key: 'batch_no', kind: 'id' }], rows: rows.map((r) => ({ ...r, linked: r.linked_existing ? 'yes' : 'no' })) as unknown as Record<string, unknown>[] }]);
      }
      if (kind === 'tripinputs') {
        const x = await tripSettlementInputs(db, a, q.get('id') ?? '');
        const kv = (k: string, v: unknown) => ({ field: k, value: v === null || v === undefined ? '' : String(v) });
        return buildWorkbook(`Settlement inputs ${x.trip.lr_no}`, asOf, [{ name: 'Inputs', columns: [{ header: 'Field', key: 'field' }, { header: 'Value', key: 'value', kind: 'id' }], rows: [kv('LR', x.trip.lr_no), kv('Beneficiary', x.beneficiary?.name), kv('GST-billing vendor', x.beneficiary?.gst_billing_vendor), ...Object.entries(x.expected_vendor_balance_inputs).map(([k, v]) => kv(k, v))] }]);
      }
      throw forbidden('Unknown export');
    });
    return new NextResponse(new Uint8Array(bytes), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${fileName}.xlsx"`, 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: status[e.code] });
    throw e;
  }
}
