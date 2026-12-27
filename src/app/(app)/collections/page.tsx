import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { bankMatchingFeed, listReceipts } from '@/lib/collections';
import { receivables, financeWork } from '@/lib/reports';
import { effectiveSettings } from '@/lib/workflow';
import { istDate, isValidDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { receiptAction, receiptReversalAction } from '@/app/actions-p3';
import { ActionForm } from '@/components/MasterForm';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';
import { ReceiptForm } from './ReceiptForm';

export default async function Collections({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date()); const asOf = sp.asof && isValidDate(sp.asof) ? sp.asof : today;
  const d = await runOrDenied(async (db, a) => {
    const rec = await receivables(db, a, asOf);
    return { rec, receipts: await listReceipts(db, a, { asOf: today, history: sp.history === '1' }), feed: await bankMatchingFeed(db, a), work: await financeWork(db, a, asOf), me: isAdmin(a) ? '' : a.employeeId, canRecord: can(a, 'receipt.record'), canRev: can(a, 'receipt.reverse.request'), canApprove: can(a, 'receipt.reverse.approve'),
      clients: (await db.query(`select id, name from clients where status='active' order by name`)).rows, mixedOk: (await effectiveSettings(db)).p3_policy.mixed_invoice_receipts === 'yes' };
  });
  if (!d) return <Denied />;
  const client = sp.client ?? '';
  const open = d.rec.filter((r) => r.client_id === client);
  const view = sp.view === 'dates' || sp.view === 'overdue' || sp.view === 'receipts' || sp.view === 'record' ? sp.view : client ? 'record' : 'open';
  const dates = d.rec.filter((r) => r.bucket === 'client_date_missing');
  const overdue = d.rec.filter((r) => (r.days_past_due ?? 0) > 0);
  const tabs: [string, string, number | null][] = [['open', 'Open balances', d.rec.length], ['dates', 'Awaiting client-booked date', dates.length], ['overdue', 'Overdue', overdue.length], ['receipts', 'Completed receipts', d.receipts.length], ['record', 'Record a receipt', null]];
  const nextOf = (r: (typeof d.rec)[number]) => !r.submitted_on ? 'Billing: send the invoice' : !r.due_date ? 'Billing: enter the client-booked date' : (r.days_past_due ?? 0) > 0 ? 'Follow up: overdue' : 'Collect on the due date';
  const list = (rows: typeof d.rec, empty: string) => <table className="stacked"><thead><tr><th>Invoice</th><th>Client</th><th>Due</th><th className="num">Outstanding</th><th>Status and next step</th><th>Action</th></tr></thead><tbody>
    {rows.map((r) => <tr key={r.invoice_id}><td data-label="Invoice"><Link href={`/invoices/${r.invoice_id}`}>{r.invoice_no}</Link></td><td data-label="Client">{r.client_name}</td><td data-label="Due">{r.due_date ?? 'not set'}{(r.days_past_due ?? 0) > 0 && <div className="muted">{r.days_past_due} d past due</div>}</td>
      <td data-label="Outstanding" className="num"><strong>{formatInr(r.outstanding)}</strong>{r.short_payment && <div><Pill tone="warn">short payment</Pill></div>}{(BigInt(r.bank) + BigInt(r.tds)) > 0n && <div className="muted">received {formatInr(BigInt(r.bank) + BigInt(r.tds))} (TDS {formatInr(r.tds)})</div>}</td>
      <td data-label="Next step">{nextOf(r)}{r.next_action && <div className="muted">Logged: {r.next_action}</div>}</td>
      <td data-label="Action">{d.canRecord && <Link href={`/collections?client=${r.client_id}&view=record`} className="btn secondary sm">Record receipt</Link>}</td></tr>)}
    {!rows.length && <tr><td colSpan={6} className="muted">{empty}</td></tr>}</tbody></table>;
  return (<>
    <PageHead title="Collections" desc="What clients still owe, what waits on the client's booked date, what is overdue, and the receipts recorded. Re-submitting a receipt never counts it twice." action={<a href={`/api/reports/receivables?asof=${asOf}`} className="btn secondary">Export receivables</a>} />
    <Stats items={[{ label: 'Open invoices', value: d.rec.length }, { label: 'Outstanding', value: formatInr(d.rec.reduce((s, r) => s + BigInt(r.outstanding), 0n)) }, { label: 'Short payments', value: d.work.shortPayments.length, hint: 'stay outstanding' }, { label: 'Notes awaiting review', value: d.work.notesAwaiting.length }, { label: 'Reversals awaiting approval', value: d.work.reversalsPending.length }]} />
    <nav className="tabs" aria-label="Collections views">{tabs.map(([k, l, n]) => <Link key={k} href={`/collections?view=${k}${client && k === 'record' ? `&client=${client}` : ''}`} scroll={false} aria-current={view === k ? 'page' : undefined}>{l}{n !== null && <small>{n}</small>}</Link>)}</nav>
    {view === 'open' && <Panel title="Open balances" sub="Every approved invoice with money still owed, whatever its trip's operational status.">{list(d.rec, 'Nothing is owed.')}</Panel>}
    {view === 'dates' && <Panel title="Awaiting client-booked date" sub="Sent, but the date the client recorded the invoice is not entered, so there is no due date and credit days have not started. Billing enters it on the invoice.">{list(dates, 'No invoice is waiting for a client-booked date.')}</Panel>}
    {view === 'overdue' && <Panel title="Overdue" sub="Past the due date (client-booked date + credit days).">{list(overdue, 'Nothing is overdue.')}</Panel>}
    {view === 'record' && <Panel title="Record a receipt" sub="Choose the paying client, then split the receipt over its open invoices. Review shows bank, TDS, certificate reference and the balance left.">
      <form className="toolbar" action="/collections"><input type="hidden" name="view" value="record" /><select name="client" defaultValue={client} aria-label="Client" required><option value="">Select client…</option>{d.clients.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><button>Show open invoices</button></form>
      {client && <ReceiptForm key={client} requestKey={`rcpt-${randomUUID()}`} action={receiptAction} clientId={client} today={today} mixedOk={d.mixedOk} invoices={open.map((r) => ({ id: r.invoice_id, invoice_no: r.invoice_no, due_date: r.due_date, outstanding: r.outstanding }))} />}</Panel>}
    {view === 'receipts' && <>
    {d.work.adjustments.length > 0 && <Panel title="Adjustments awaiting Finance"><ul>{d.work.adjustments.map((a: any) => <li key={a.id}><Link href={`/trips/${a.trip_id}`}>{a.lr_no} · {a.category}</Link> {a.status === 'proposed' ? 'awaiting review' : <Pill tone="warn">mismatch {formatInr(a.mismatch)}</Pill>}</li>)}</ul></Panel>}
    <Panel title="Completed receipts" sub="Bank and TDS applied to invoices; a reversal needs a second Finance approver.">
      <table><thead><tr><th>Received</th><th>Client</th><th>Invoices</th><th>Bank ref</th><th>TDS ref</th><th className="num">Bank</th><th className="num">TDS</th><th>Status</th><th></th></tr></thead><tbody>
        {d.receipts.map((r: any) => <tr key={r.id}><td>{r.received_date}</td><td>{r.client_name}</td><td>{r.invoices}</td><td>{r.bank_ref ?? '—'}</td><td>{r.tds_ref ?? '—'}</td><td className="num">{formatInr(r.bank_paise)}</td><td className="num">{formatInr(r.tds_paise)}</td>
          <td><Pill tone={r.status === 'active' ? 'good' : r.status === 'reversed' ? 'bad' : 'warn'}>{r.status.replace('_', ' ')}</Pill>{r.reversal_reason && <div className="muted">{r.reversal_reason}</div>}</td>
          <td>{r.status === 'active' && d.canRev && <ActionForm action={receiptReversalAction.bind(null, r.id, 'request')} label="Request reversal"><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm>}
            {r.status === 'reversal_pending' && d.canApprove && r.reversal_requested_by !== d.me && <div className="stack"><ActionForm action={receiptReversalAction.bind(null, r.id, 'approve')} label="Approve reversal" danger /><ActionForm action={receiptReversalAction.bind(null, r.id, 'reject')} label="Keep receipt"><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm></div>}</td></tr>)}
        {!d.receipts.length && <tr><td colSpan={9} className="muted">No receipts yet.</td></tr>}</tbody></table></Panel>
    <Panel title="Bank-matching feed (Phase 4 input)" sub="Bank amount only. TDS is never offered to bank matching.">
      <table><thead><tr><th>Received</th><th>Client</th><th>Bank ref</th><th className="num">Bank amount</th></tr></thead><tbody>{d.feed.map((f: any) => <tr key={f.receipt_id}><td>{f.received_date}</td><td>{f.client_name}</td><td>{f.bank_ref ?? '—'}</td><td className="num">{formatInr(f.bank_paise)}</td></tr>)}{!d.feed.length && <tr><td colSpan={4} className="muted">Nothing to match.</td></tr>}</tbody></table></Panel>
    </>}
  </>);
}
