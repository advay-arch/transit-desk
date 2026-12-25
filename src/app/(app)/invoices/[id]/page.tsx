import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { CHANNELS, INVOICE_LABEL, getInvoice } from '@/lib/invoices';
import { formatInr } from '@/lib/money';
import { istDate } from '@/lib/time';
import { ActionForm } from '@/components/MasterForm';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';
import { invoiceStepAction, invoiceSubmitAction, clientDateAction, noteProposeAction, noteReviewAction, invoiceFollowUpAction } from '@/app/actions-p3';

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await runOrDenied(async (db, a) => ({ ...(await getInvoice(db, a, id)), me: a.employeeId, c: { note: can(a, 'note.propose'), noteReview: can(a, 'note.review'), follow: can(a, 'followup.write') } }));
  if (!d) return <Denied />;
  const i = d.invoice, b = d.balance, today = istDate(new Date());
  const nm = (u?: string | null) => (u ? d.names[u] ?? '—' : '—');
  return (<>
    <p><Link href="/invoices">← Invoices</Link></p>
    <PageHead title={i.invoice_no} desc={`${d.client.name} · invoice date ${i.invoice_date} · prepared by ${nm(i.created_by)}${i.status === 'pending_approval' ? ' · the invoice number is issued at approval' : ''}${i.gst_source === 'client' ? ' · client-specific GST treatment' : ''}`} action={<><Pill tone={i.status === 'approved' ? 'good' : i.status === 'rejected' ? 'bad' : 'warn'}>{INVOICE_LABEL[i.status]}</Pill> {i.status === 'approved' && <Link href={`/invoices/${i.id}/print`} className="btn secondary">Print (sample)</Link>} <Link href={`/api/reports/invoice?id=${i.id}`} className="btn secondary">Excel</Link></>} />
    <Stats items={[{ label: 'Pre-GST base', value: formatInr(i.base_paise) }, { label: `GST ${Number(i.tax_pct)}% (synthetic rate)`, value: formatInr(i.tax_paise) }, { label: 'Gross', value: formatInr(i.gross_paise) },
      ...(i.status === 'approved' ? [{ label: 'Credit notes', value: formatInr(b.credits) }, { label: 'Received (bank + TDS)', value: formatInr(b.bank + b.tds), hint: `bank ${formatInr(b.bank)} · TDS ${formatInr(b.tds)}` }, { label: 'Outstanding', value: formatInr(b.outstanding) }] : [])]} />
    {i.status === 'rejected' && <div className="blocker" role="alert">Rejected by {nm(i.rejected_by)}: {i.reject_reason}. Its LRs are free to invoice again; this record stays as history.</div>}
    {i.status === 'pending_approval' && d.can.approve && <Panel title="Approval" sub="Maker and approver must be different people. The LRs, POD and amounts are re-checked at approval.">
      {i.created_by === d.me ? <p className="note">You prepared this invoice, so someone else must approve it.</p> : <div className="stack">
        <ActionForm action={invoiceStepAction.bind(null, i.id, 'approve')} label="Approve invoice" />
        <ActionForm action={invoiceStepAction.bind(null, i.id, 'reject')} label="Reject" danger><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></ActionForm></div>}</Panel>}
    {i.status === 'approved' && <Panel title="Sending and due date" sub={`Credit: ${i.credit_days} calendar days from the date the CLIENT records the invoice in its system. The send date does not start the credit period.`}>
      <dl className="kv"><dt>Sent</dt><dd>{i.submitted_on ? `${i.submitted_on} · ${CHANNELS.find(([k]) => k === i.channel)?.[1] ?? i.channel}${i.submission_ref ? ` · ${i.submission_ref}` : ''} (${i.submission_count}×)` : <Pill tone="warn">Not sent yet</Pill>}</dd>
        <dt>Client recorded it</dt><dd>{i.client_recorded_on ?? (i.submitted_on ? <Pill tone="warn">Client date missing</Pill> : '—')}</dd>
        <dt>Due date</dt><dd>{i.due_date ?? <span className="muted">Pending: set when the client-recorded date is entered</span>}</dd></dl>
      {d.can.submit && <details open={!i.submitted_on}><summary>{i.submitted_on ? 'Record that it was sent again' : 'Record send'}</summary>
        <ActionForm action={invoiceSubmitAction.bind(null, i.id)} label="Save send details"><div className="grid2" style={{ width: '100%' }}>
          <label className="f">Sent on<input type="date" name="submitted_on" defaultValue={today} max={today} /></label>
          <label className="f">Channel<select name="channel">{CHANNELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="f">Reference<input name="reference" /></label>{i.submitted_on && <label className="f">Reason for sending again<input name="reason" /></label>}</div></ActionForm></details>}
      {i.submitted_on && (d.can.submit && !i.client_recorded_on || d.can.duedate) && <details open={!i.client_recorded_on}><summary>{i.client_recorded_on ? 'Correct the client-recorded date (Finance)' : 'Enter the date the client recorded the invoice'}</summary>
        <ActionForm action={clientDateAction.bind(null, i.id)} label="Save client date"><input type="date" name="client_recorded_on" max={today} aria-label="Date the client recorded the invoice" />{i.client_recorded_on && <input name="reason" placeholder="Reason (required)" aria-label="Reason" />}</ActionForm></details>}</Panel>}
    <Panel title="LRs on this invoice">
      <table><thead><tr><th>LR</th><th>Hard copy</th><th>Trip date</th><th className="num">LR revenue</th><th className="num">Approved extras</th><th>State</th></tr></thead><tbody>
        {d.lrs.map((l: any) => <tr key={l.id}><td><Link href={`/trips/${l.trip_id}`}>{l.lr_no}</Link></td><td>{l.hard_lr_ref}</td><td>{l.trip_date}</td><td className="num">{formatInr(l.base_paise)}</td><td className="num">{BigInt(l.adjustments_paise) > 0n ? formatInr(l.adjustments_paise) : '—'}</td><td>{l.active ? 'Reserved' : <span className="muted">Released: {l.release_reason}</span>}</td></tr>)}</tbody></table></Panel>
    {i.status === 'approved' && <Panel title="Credit and debit notes" sub="Notes carry no GST here (tax-note variants are disabled until the owner approves them). A short payment stays outstanding.">
      <table><thead><tr><th>No. (issued at approval)</th><th>Kind</th><th>Date</th><th className="num">Amount</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>
        {d.notes.map((n: any) => <tr key={n.id}><td>{n.note_no}</td><td>{n.kind}{n.source === 'system' ? ' (from adjustment)' : ''}</td><td>{n.note_date}</td><td className="num">{formatInr(n.amount_paise)}</td><td>{n.reason}</td><td><Pill tone={n.status === 'approved' ? 'good' : n.status === 'rejected' ? 'bad' : 'warn'}>{n.status}</Pill></td>
          <td>{d.c.noteReview && n.status === 'proposed' && n.proposed_by !== d.me && <div className="stack"><ActionForm action={noteReviewAction.bind(null, i.id, n.id, 'approve')} label="Approve" /><ActionForm action={noteReviewAction.bind(null, i.id, n.id, 'reject')} label="Reject" danger><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm></div>}</td></tr>)}
        {!d.notes.length && <tr><td colSpan={7} className="muted">None.</td></tr>}</tbody></table>
      {d.c.note && <details><summary>Propose a note</summary><ActionForm action={noteProposeAction.bind(null, i.id)} label="Send for review"><div className="grid2" style={{ width: '100%' }}>
        <label className="f">Kind<select name="kind"><option value="credit">Credit note</option><option value="debit">Debit note</option></select></label>
        <label className="f">Date<input type="date" name="note_date" defaultValue={today} max={today} /></label><label className="f">Amount ₹<input name="amount" inputMode="decimal" /></label><label className="f">Reason<input name="reason" /></label></div></ActionForm></details>}</Panel>}
    {i.status === 'approved' && <Panel title="Receipts applied">
      <table><thead><tr><th>Received</th><th>Bank ref</th><th className="num">Bank</th><th className="num">TDS</th><th>State</th></tr></thead><tbody>
        {d.allocations.map((a: any) => <tr key={a.id}><td>{a.received_date}</td><td>{a.bank_ref ?? '—'}</td><td className="num">{formatInr(a.bank_paise)}</td><td className="num">{formatInr(a.tds_paise)}</td><td>{a.reversed ? 'Reversed' : 'Applied'}</td></tr>)}
        {!d.allocations.length && <tr><td colSpan={5} className="muted">No receipts yet.</td></tr>}</tbody></table></Panel>}
    {i.status === 'approved' && <Panel title="Collection follow-up">
      {d.followups.map((f: any) => <p key={f.id}><strong>{String(f.created_at.toISOString()).slice(0, 10)}</strong> · {f.owner_name ?? '—'}: {f.comment}{f.next_action && <span className="muted"> → next: {f.next_action}{f.next_date ? ` on ${f.next_date}` : ''}</span>}</p>)}
      {d.c.follow && <ActionForm action={invoiceFollowUpAction.bind(null, i.id)} label="Add follow-up"><input name="comment" placeholder="What was said or done" aria-label="Comment" /><input name="next_action" placeholder="Next action" aria-label="Next action" /><input type="date" name="next_date" aria-label="Next action date" /></ActionForm>}</Panel>}
    <Panel title="History"><ul className="events">{d.events.map((e: any) => <li key={e.id}>{e.at.toISOString().slice(0, 16).replace('T', ' ')} UTC · {e.kind.replace(/_/g, ' ')} · {e.actor_name ?? '—'}{e.reason ? ` — ${e.reason}` : ''}</li>)}</ul></Panel>
  </>);
}
