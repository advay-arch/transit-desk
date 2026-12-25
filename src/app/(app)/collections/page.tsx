import Link from 'next/link';
import { randomUUID } from 'node:crypto';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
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
    return { rec, receipts: await listReceipts(db, a, { asOf: today, history: sp.history === '1' }), feed: await bankMatchingFeed(db, a), work: await financeWork(db, a, asOf), me: a.employeeId, canRev: can(a, 'receipt.reverse.request'), canApprove: can(a, 'receipt.reverse.approve'),
      clients: (await db.query(`select id, name from clients where status='active' order by name`)).rows, mixedOk: (await effectiveSettings(db)).p3_policy.mixed_invoice_receipts === 'yes' };
  });
  if (!d) return <Denied />;
  const client = sp.client ?? '';
  const open = d.rec.filter((r) => r.client_id === client);
  return (<>
    <PageHead title="Collections" desc="Bank and TDS receipts applied to approved invoices. Exact to the paisa, safe to resubmit." action={<Link href={`/api/reports/receivables?asof=${asOf}`} className="btn secondary">Export receivables</Link>} />
    <p className="muted">{sp.history === '1' ? <>Showing the current financial year plus the previous two, and anything unresolved. <Link href="/collections">Back to the latest 15 months</Link></> : <>Showing the latest 15 months and anything unresolved (searching and filtering reach the full online history). <Link href="/collections?history=1">Retrieve History</Link></>}</p>
    <Stats items={[{ label: 'Open invoices', value: d.rec.length }, { label: 'Outstanding', value: formatInr(d.rec.reduce((s, r) => s + BigInt(r.outstanding), 0n)) }, { label: 'Short payments', value: d.work.shortPayments.length, hint: 'stay outstanding' }, { label: 'Notes awaiting review', value: d.work.notesAwaiting.length }, { label: 'Reversals awaiting approval', value: d.work.reversalsPending.length }]} />
    <Panel title="Record a receipt" sub="Choose the paying client, then split the receipt over its open invoices.">
      <form className="toolbar" action="/collections"><select name="client" defaultValue={client} aria-label="Client" required><option value="">Select client…</option>{d.clients.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><button>Show open invoices</button></form>
      {client && <ReceiptForm key={client} requestKey={`rcpt-${randomUUID()}`} action={receiptAction} clientId={client} today={today} mixedOk={d.mixedOk} invoices={open.map((r) => ({ id: r.invoice_id, invoice_no: r.invoice_no, due_date: r.due_date, outstanding: r.outstanding }))} />}</Panel>
    {d.work.adjustments.length > 0 && <Panel title="Adjustments awaiting Finance"><ul>{d.work.adjustments.map((a: any) => <li key={a.id}><Link href={`/trips/${a.trip_id}`}>{a.lr_no} · {a.category}</Link> {a.status === 'proposed' ? 'awaiting review' : <Pill tone="warn">mismatch {formatInr(a.mismatch)}</Pill>}</li>)}</ul></Panel>}
    <Panel title="Receipts">
      <table><thead><tr><th>Received</th><th>Client</th><th>Invoices</th><th>Bank ref</th><th className="num">Bank</th><th className="num">TDS</th><th>Status</th><th></th></tr></thead><tbody>
        {d.receipts.map((r: any) => <tr key={r.id}><td>{r.received_date}</td><td>{r.client_name}</td><td>{r.invoices}</td><td>{r.bank_ref ?? '—'}</td><td className="num">{formatInr(r.bank_paise)}</td><td className="num">{formatInr(r.tds_paise)}</td>
          <td><Pill tone={r.status === 'active' ? 'good' : r.status === 'reversed' ? 'bad' : 'warn'}>{r.status.replace('_', ' ')}</Pill>{r.reversal_reason && <div className="muted">{r.reversal_reason}</div>}</td>
          <td>{r.status === 'active' && d.canRev && <ActionForm action={receiptReversalAction.bind(null, r.id, 'request')} label="Request reversal"><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm>}
            {r.status === 'reversal_pending' && d.canApprove && r.reversal_requested_by !== d.me && <div className="stack"><ActionForm action={receiptReversalAction.bind(null, r.id, 'approve')} label="Approve reversal" danger /><ActionForm action={receiptReversalAction.bind(null, r.id, 'reject')} label="Keep receipt"><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm></div>}</td></tr>)}
        {!d.receipts.length && <tr><td colSpan={8} className="muted">No receipts yet.</td></tr>}</tbody></table></Panel>
    <Panel title="Bank-matching feed (Phase 4 input)" sub="Bank amount only. TDS is never offered to bank matching.">
      <table><thead><tr><th>Received</th><th>Client</th><th>Bank ref</th><th className="num">Bank amount</th></tr></thead><tbody>{d.feed.map((f: any) => <tr key={f.receipt_id}><td>{f.received_date}</td><td>{f.client_name}</td><td>{f.bank_ref ?? '—'}</td><td className="num">{formatInr(f.bank_paise)}</td></tr>)}{!d.feed.length && <tr><td colSpan={4} className="muted">Nothing to match.</td></tr>}</tbody></table></Panel>
  </>);
}
