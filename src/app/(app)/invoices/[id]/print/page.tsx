import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { getInvoice } from '@/lib/invoices';
import { formatInr } from '@/lib/money';
import { billDoc } from '@/lib/bill-doc';
import { FreightBill } from './FreightBill';
import { GmiInvoice } from './GmiInvoice';
import { gmiDoc } from '@/lib/gmi';
import { gmiBlanks } from '@/lib/bill';
import { FillBlanks } from '../../FillBlanks';
import Link from 'next/link';
import { PrintButton } from '@/components/PrintButton';
import { can, isAdmin } from '@/lib/access';

/** The browser offers this as the file name under "Save as PDF". */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const no = await runOrDenied(async (db, a) => (await getInvoice(db, a, id)).invoice.invoice_no as string);
  return { title: no ? `Invoice ${no.replaceAll('/', '-')}` : 'TripPe' };
}

/** Printable view from the frozen snapshot. The legal tax-invoice layout is not in the repo, so every page is stamped SAMPLE. */
export default async function PrintInvoice({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await runOrDenied(async (db, a) => { const g = await getInvoice(db, a, id); return { ...g, canExport: can(a, 'report.export'), fill: { line: can(a, 'invoice.create') && (isAdmin(a) || g.invoice.created_by === a.employeeId), client: can(a, 'client.write'), company: can(a, 'workflow.write') }, doc: g.invoice.bill_format === 'jsw_cement' ? await billDoc(db, g) : null, gmi: g.invoice.bill_format === 'gmi' ? await gmiDoc(db, g) : null }; });
  if (!d) return <Denied />;
  const i = d.invoice;
  if (i.status === 'rejected' || (i.status !== 'approved' && !d.doc && !d.gmi)) return <p className="note">Only approved invoices can be printed.</p>;
  // a client-format bill can be checked against the client's sheet before approval; it says loudly that it is not issued
  const draft = i.status !== 'approved' && <p className="note"><strong>DRAFT, not approved.</strong> The invoice number is issued at approval. Do not send this copy.</p>;
  const blanks = d.gmi && i.status === 'pending_approval' ? gmiBlanks(d.gmi.letterhead, d.gmi.client, d.gmi.lines.map((l) => ({ id: l.id, lr_no: l.lr_no, bill: l }))) : [];
  const bar = <div className="noprint">
    <p className="actions"><Link className="btn secondary" href={`/invoices/${id}`}>Back to invoice</Link> <PrintButton label="Print or save as PDF" /> {d.canExport && <a className="btn secondary" href={`/api/reports/invoice?id=${id}`}>Download Excel</a>}</p>
    {blanks.length > 0 && <FillBlanks id={id} blanks={blanks} can={d.fill} />}
  </div>;
  if (d.doc) return <>{bar}{draft}<FreightBill b={d.doc} /></>;
  if (d.gmi) return <>{bar}{draft}<GmiInvoice b={d.gmi} /></>;
  return (<>{bar}<div className="print-sheet"><p className="note"><strong>SAMPLE — not a statutory tax invoice.</strong> The approved invoice layout and GST rate are pending owner confirmation.</p>
    <h2>Invoice {i.invoice_no}</h2><p>Date {i.invoice_date} · Billed to {i.billing_name}{i.billing_gstin ? ` · GSTIN ${i.billing_gstin}` : ''}</p>
    <table><thead><tr><th>LR</th><th>Hard copy</th><th>Trip date</th><th className="num">Amount</th></tr></thead><tbody>
      {i.incentive_month && <tr><td colSpan={3}>Incentive for {i.incentive_month}: {Number(i.incentive.tonnes).toFixed(3)} t delivered</td><td className="num">{formatInr(i.base_paise)}</td></tr>}
      {d.lrs.filter((l: any) => l.active).map((l: any) => <tr key={l.id}><td>{l.lr_no}</td><td>{l.hard_lr_ref}</td><td>{l.trip_date}</td><td className="num">{formatInr(BigInt(l.base_paise) + BigInt(l.adjustments_paise))}</td></tr>)}
      <tr className="total"><td colSpan={3}>Base</td><td className="num">{formatInr(i.base_paise)}</td></tr><tr><td colSpan={3}>GST {Number(i.tax_pct)}% (synthetic)</td><td className="num">{formatInr(i.tax_paise)}</td></tr><tr className="total"><td colSpan={3}>Gross</td><td className="num">{formatInr(i.gross_paise)}</td></tr></tbody></table>
    <p>Submitted {i.submitted_on ?? '—'} · Due {i.due_date ?? '—'}</p></div></>);
}
