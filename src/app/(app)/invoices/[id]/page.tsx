import { Must } from '@/components/Must';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { GMI_EDIT, gmiBlanks } from '@/lib/bill';
import { gmiDoc } from '@/lib/gmi';
import { FillBlanks } from '../FillBlanks';
import { CHANNELS, INVOICE_LABEL, getInvoice } from '@/lib/invoices';
import { formatInr } from '@/lib/money';
import { formatIst, istDate } from '@/lib/time';
import { ActionForm } from '@/components/MasterForm';
import { Resubmit } from '@/components/Resubmit';
import { againFrom } from '@/lib/again';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';
import { invoiceBillAction, invoiceStepAction, invoiceSubmitAction, clientDateAction, noteProposeAction, noteReviewAction, invoiceFollowUpAction } from '@/app/actions-p3';

const BILL_EDIT: [string, string][] = [['consignor_invoice_no', 'Invoice no.'], ['consignor_invoice_date', 'Date'], ['sales_document', 'Sales document'], ['shipment_no', 'SH no.'], ['city_code', 'City code'], ['product', 'Bag / Bulk'], ['delivered', 'Delivered MT']];

export default async function InvoicePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; again?: string }> }) {
  const { id } = await params; const { tab: wantTab, again } = await searchParams;
  const d = await runOrDenied(async (db, a) => { const g = await getInvoice(db, a, id);
    const gmi = g.invoice.bill_format === 'gmi' && g.invoice.status === 'pending_approval' ? await gmiDoc(db, g) : null;
    return { ...g, again: await againFrom(db, a, again),
    blanks: gmi ? gmiBlanks(gmi.letterhead, gmi.client, gmi.lines.map((l) => ({ id: l.id, lr_no: l.lr_no, bill: l }))) : [],
    fill: { line: can(a, 'invoice.create') && (isAdmin(a) || g.invoice.created_by === a.employeeId), client: can(a, 'client.write'), company: can(a, 'workflow.write') }, canExport: can(a, 'report.export'), ledger: (await db.query(`select amount_paise::text amt, posted_at from ledger_entries where source_key=$1`, [`inv:${id}`])).rows[0] ?? null, ledgerNet: BigInt((await db.query(`select coalesce(sum(amount_paise),0)::text s from ledger_entries where invoice_id=$1`, [id])).rows[0].s), me: isAdmin(a) ? '' : a.employeeId, mine: g.invoice.created_by === a.employeeId && can(a, 'invoice.create') && !(isAdmin(a) && can(a, 'invoice.approve')), c: { record: can(a, 'receipt.record'), note: can(a, 'note.propose'), noteReview: can(a, 'note.review'), follow: can(a, 'followup.write') } }; });
  if (!d) return <Denied />;
  const i = d.invoice, b = d.balance, today = istDate(new Date());
  const nm = (u?: string | null) => (u ? d.names[u] ?? '—' : '—');
  const tab = ['overview', 'notes', 'trail', 'all'].includes(wantTab ?? '') ? wantTab! : 'overview'; const on = (k: string) => tab === 'all' || tab === k;
  const issued = i.status === 'approved', withdrawn = i.status === 'rejected' && i.rejected_by === i.created_by;
  const steps: [string, boolean, string][] = [
    ['Prepared', true, `${nm(i.created_by)} · ${i.invoice_date}`],
    [issued ? 'Approved and issued' : i.status === 'rejected' ? (withdrawn ? 'Withdrawn' : 'Rejected') : 'Awaiting Finance approval', issued, issued ? `${i.invoice_no} · ${nm(i.approved_by)}` : i.status === 'rejected' ? i.reject_reason ?? '' : 'Finance approves; the number is issued then'],
    ['Posted to client ledger', !!d.ledger, d.ledger ? `${formatInr(d.ledger.amt)} · once, on approval` : issued ? 'Not posted: contact Finance' : 'Posts when approved'],
    ['Sent to client', !!i.submitted_on, i.submitted_on ?? 'Not sent yet'],
    ['Client-booked date', !!i.client_recorded_on, i.client_recorded_on ? `${i.client_recorded_on} · due ${i.due_date ?? '—'}` : 'Credit days start on this date'],
    ['Collected', issued && b.outstanding === 0n, issued ? `outstanding ${formatInr(b.outstanding)}` : '—'],
  ];
  const current = steps.findIndex((x) => !x[1]);
  const nextStep = !i.submitted_on ? 'Billing sends it to the client' : !i.client_recorded_on ? 'Billing enters the client-booked date (credit days start then)' : b.outstanding > 0n ? 'Collect from the client' : 'Nothing: fully collected';
  const base0 = BigInt(i.gross_paise) - b.credits + b.debits; let run = base0;
  const recon = <div className="card" aria-label="Ledger reconciliation"><h4 style={{ marginTop: 0 }}>Ledger reconciliation</h4><dl className="kv"><dt>Invoice (gross, after notes)</dt><dd>{formatInr(base0)}</dd><dt>Bank received</dt><dd>− {formatInr(b.bank)}</dd><dt>Client TDS</dt><dd>− {formatInr(b.tds)}</dd><dt>Open balance</dt><dd><strong>{formatInr(b.outstanding)}</strong></dd><dt>Client ledger for this invoice</dt><dd>{formatInr(d.ledgerNet)} {d.ledgerNet === b.outstanding ? <Pill tone="good">matches the open balance</Pill> : <Pill tone="bad">differs from the open balance: review</Pill>}</dd></dl></div>;
  // only the person who prepared the bill may change it; everyone else reads the same columns
  const billForm = (label: string, table: React.ReactNode) => d.fill.line ? <ActionForm action={invoiceBillAction.bind(null, i.id)} label={label}>{table}</ActionForm> : table;
  return (<>
    <p className="back"><Link href="/invoices">← Invoices</Link></p>
    <PageHead title={i.invoice_no} meta={`${d.client.name} · invoice date ${i.invoice_date} · prepared by ${nm(i.created_by)}${i.status === 'pending_approval' ? ' · the invoice number is issued at approval' : ''}${i.gst_source === 'client' ? ' · client-specific GST treatment' : ''}`} action={<><Pill tone={i.status === 'approved' ? 'good' : i.status === 'rejected' ? 'bad' : 'warn'}>{INVOICE_LABEL[i.status]}</Pill> {i.status === 'approved' && <Link href={`/invoices/${i.id}/print`} className="btn secondary">Print{i.bill_format === 'standard' ? ' (sample)' : ' bill'}</Link>} {i.status === 'pending_approval' && i.bill_format !== 'standard' && <Link href={`/invoices/${i.id}/print`} className="btn secondary">Preview bill (draft)</Link>} {d.canExport && <a href={`/api/reports/invoice?id=${i.id}`} className="btn secondary">Excel</a>}</>} />
    {issued && <div className="next" role="status"><strong>Outstanding {formatInr(b.outstanding)}</strong> of {formatInr(i.gross_paise)} · Next: {nextStep}{d.c.record && b.outstanding > 0n && !!i.submitted_on && <> · <Link href={`/collections?client=${i.client_id}&view=record`}>Record a receipt →</Link></>}</div>}
    <Stats items={[{ label: 'Pre-GST base', value: formatInr(i.base_paise) }, { label: `GST ${Number(i.tax_pct)}%${i.bill_format === 'standard' ? ' (synthetic rate)' : ''}`, value: formatInr(i.tax_paise) }, { label: 'Gross', value: formatInr(i.gross_paise) },
      ...(i.status === 'approved' ? [{ label: 'Credit notes', value: formatInr(b.credits) }, { label: 'Received (bank + TDS)', value: formatInr(b.bank + b.tds), hint: `bank ${formatInr(b.bank)} · TDS ${formatInr(b.tds)}` }, { label: 'Outstanding', value: formatInr(b.outstanding) }] : [])]} />
    <ol className="steps" aria-label="Record trail">{steps.map(([label, done, note], n) => <li key={label} className={done ? 'done' : n === current ? 'current' : ''} aria-current={n === current ? 'step' : undefined}><strong>{label}</strong><span className="state">{done ? 'Done' : n === current ? 'Next' : 'Later'}</span><span className="muted">{note}</span></li>)}</ol>
    <nav className="tabs" aria-label="Invoice sections">{[['overview', 'Overview'], ...(issued ? [['notes', 'Notes, receipts & follow-up']] : []), ['trail', 'Ledger & history']].map(([k, l]) => <Link key={k} href={`/invoices/${i.id}?tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}</Link>)}</nav>
{on('overview') && <>
        {i.status === 'rejected' && <div className="blocker" role="alert">{withdrawn ? 'Withdrawn' : 'Rejected'} by {nm(i.rejected_by)}: {i.reject_reason}. Its LRs are free to invoice again; this record stays as history.{d.mine && !i.incentive_month && <p className="rowbtns"><Link className="btn sm" href={`/invoices/new?client=${i.client_id}&again=${i.id}`}>Correct and resubmit</Link></p>}</div>}
    {d.blanks.length > 0 && <FillBlanks id={i.id} blanks={d.blanks} can={d.fill} />}
    {i.status === 'pending_approval' && d.can.approve && <Panel title="Approval" sub="Maker and approver must be different people. The LRs, POD and amounts are re-checked at approval.">
      {i.created_by === d.me ? <p className="note">You prepared this invoice, so someone else must approve it.</p> : <div className="stack">
        {d.blanks.some((x) => !x.optional) ? <p className="note">Approval opens once the details above are filled.</p> : <ActionForm action={invoiceStepAction.bind(null, i.id, 'approve')} label="Approve invoice" />}
        <ActionForm action={invoiceStepAction.bind(null, i.id, 'reject')} label="Reject" danger><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must></ActionForm></div>}</Panel>}
    {i.status === 'approved' && <Panel title="Sending and due date" sub={`Credit: ${i.credit_days} calendar days from the date the CLIENT records the invoice in its system. The send date does not start the credit period.`}>
      <dl className="kv"><dt>Sent</dt><dd>{i.submitted_on ? `${i.submitted_on} · ${CHANNELS.find(([k]) => k === i.channel)?.[1] ?? i.channel}${i.submission_ref ? ` · ${i.submission_ref}` : ''} (${i.submission_count}×)` : <Pill tone="warn">Not sent yet</Pill>}</dd>
        <dt>Client recorded it</dt><dd>{i.client_recorded_on ?? (i.submitted_on ? <Pill tone="warn">Client date missing</Pill> : '—')}</dd>
        <dt>Due date</dt><dd>{i.due_date ?? <span className="muted">Pending: set when the client-recorded date is entered</span>}</dd></dl>
      {d.can.submit && <details open={!i.submitted_on}><summary>{i.submitted_on ? 'Record that it was sent again' : 'Record send'}</summary>
        <ActionForm action={invoiceSubmitAction.bind(null, i.id)} label="Save send details"><div className="grid2" style={{ width: '100%' }}>
          <label className="f"><Must>Sent on</Must><input type="date" name="submitted_on" defaultValue={today} max={today} /></label>
          <label className="f"><Must>Channel</Must><select name="channel">{CHANNELS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="f">Reference (not needed if handed over)<input name="reference" /></label>{i.submitted_on && <label className="f"><Must>Reason for sending again</Must><input name="reason" /></label>}</div></ActionForm></details>}
      {i.submitted_on && (i.client_recorded_on ? d.can.duedate : d.can.submit) && <details open={!i.client_recorded_on}><summary>{i.client_recorded_on ? 'Correct the client-recorded date (Finance)' : 'Enter the date the client recorded the invoice'}</summary>
        <ActionForm action={clientDateAction.bind(null, i.id)} label="Save client date"><Must><input type="date" name="client_recorded_on" max={today} aria-label="Date the client recorded the invoice" /></Must>{i.client_recorded_on && <Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must>}</ActionForm></details>}</Panel>}
    {i.status === 'pending_approval' && d.mine && <details className="fsec"><summary>Withdraw this invoice</summary><ActionForm action={invoiceStepAction.bind(null, i.id, 'reject')} label="Withdraw invoice" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm></details>}
    {i.bill_format === 'gmi' && i.status === 'pending_approval' && <Panel title="Invoice columns" sub="Check these against the client's dispatch papers before approval. The amounts come from each trip's saved price.">
      {billForm('Save invoice columns', <div className="scrollx" style={{ width: '100%' }}><table className="cardrows"><thead><tr><th>LR</th>{GMI_EDIT.map(([k, l]) => <th key={k}>{l}</th>)}</tr></thead><tbody>
        {d.lrs.filter((l: any) => l.active).map((l: any) => <tr key={l.id}><td>{l.lr_no}</td>{GMI_EDIT.map(([k, label]) => <td key={k} data-label={label}>{d.fill.line ? <input name={`${l.id}.${k}`} type={k.endsWith('_date') ? 'date' : 'text'} inputMode={k === 'weight' ? 'decimal' : undefined} defaultValue={l.bill[k]} aria-label={`${label}, ${l.lr_no}`} style={{ minWidth: k === 'packages' || k === 'weight' ? '6rem' : '9rem' }} /> : l.bill[k] || '—'}</td>)}</tr>)}</tbody></table></div>)}</Panel>}
    {i.bill_format === 'jsw_cement' && i.status === 'pending_approval' && <Panel title="Bill columns" sub="Check these against the client's dispatch papers before approval. Freight is the rate times the delivered quantity.">
      {billForm('Save bill columns', <div className="scrollx" style={{ width: '100%' }}><table className="cardrows"><thead><tr><th>LR</th>{BILL_EDIT.map(([k, l]) => <th key={k}>{l}</th>)}<th className="num">Rate / MT</th><th className="num">Freight</th></tr></thead><tbody>
        {d.lrs.filter((l: any) => l.active).map((l: any) => <tr key={l.id}><td>{l.lr_no}</td>{BILL_EDIT.map(([k, label]) => <td key={k} data-label={label}>{d.fill.line ? <input name={`${l.id}.${k}`} type={k === 'consignor_invoice_date' ? 'date' : 'text'} inputMode={k === 'delivered' ? 'decimal' : undefined} defaultValue={l.bill[k]} aria-label={`${label}, ${l.lr_no}`} style={{ minWidth: k === 'product' || k === 'city_code' || k === 'delivered' ? '6rem' : '9rem' }} /> : l.bill[k] || '—'}</td>)}
          <td className="num">{l.bill.rate_paise ? formatInr(l.bill.rate_paise) : 'Lump sum'}</td><td className="num">{formatInr(l.bill.freight_paise)}</td></tr>)}</tbody></table></div>)}</Panel>}
    {i.incentive_month ? <Panel title={`Incentive for ${i.incentive_month}`}><dl className="kv"><dt>Basis</dt><dd>{i.incentive.basis === 'fixed' ? `Fixed ${formatInr(i.incentive.amount_paise)} a month` : `${formatInr(i.incentive.amount_paise)} a tonne above ${Number(i.incentive.min_tonnes ?? 0)} t`}</dd><dt>Delivered</dt><dd>{Number(i.incentive.tonnes).toFixed(3)} t in {i.incentive.trips} deliveries</dd><dt>Incentive</dt><dd><strong>{formatInr(i.base_paise)}</strong></dd></dl></Panel> : <Panel title="LRs on this invoice">
      <table className="cardrows"><thead><tr><th>LR</th><th>Hard copy</th><th>Trip date</th><th className="num">LR revenue</th><th className="num">Approved extras</th><th>State</th></tr></thead><tbody>
        {d.lrs.map((l: any) => <tr key={l.id}><td><Link href={`/trips/${l.trip_id}`}>{l.lr_no}</Link></td><td>{l.hard_lr_ref}</td><td>{l.trip_date}</td><td className="num">{formatInr(l.base_paise)}</td><td className="num">{BigInt(l.adjustments_paise) > 0n ? formatInr(l.adjustments_paise) : '—'}</td><td>{l.active ? 'Reserved' : <span className="muted">Released: {l.release_reason}</span>}</td></tr>)}</tbody></table></Panel>}
    </>}
        {on('notes') && <>
    {i.status === 'approved' && <Panel title="Credit and debit notes" sub="Notes carry no GST here (tax-note variants are disabled until the owner approves them). A short payment stays outstanding.">
      <table className="cardrows"><thead><tr><th>No. (issued at approval)</th><th>Kind</th><th>Date</th><th className="num">Amount</th><th>Reason</th><th>Status</th><th></th></tr></thead><tbody>
        {d.notes.map((n: any) => <tr key={n.id}><td>{n.note_no}</td><td>{n.kind}{n.source === 'system' ? ' (from adjustment)' : ''}</td><td>{n.note_date}</td><td className="num">{formatInr(n.amount_paise)}</td><td>{n.reason}</td><td><Pill tone={n.status === 'approved' ? 'good' : n.status === 'rejected' ? 'bad' : 'warn'}>{n.status}</Pill></td>
          <td>{d.c.noteReview && n.status === 'proposed' && n.proposed_by !== d.me && <div className="stack"><ActionForm action={noteReviewAction.bind(null, i.id, n.id, 'approve')} label="Approve" /><ActionForm action={noteReviewAction.bind(null, i.id, n.id, 'reject')} label="Reject" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm></div>}</td></tr>)}
        {!d.notes.length && <tr><td colSpan={7} className="muted">None.</td></tr>}</tbody></table>
      {d.c.note && <details><summary>Propose a note</summary><ActionForm action={noteProposeAction.bind(null, i.id)} label={d.again ? 'Resubmit for review' : 'Send for review'}><Resubmit again={d.again} kind="note" /><div className="grid2" style={{ width: '100%' }}>
        <label className="f"><Must>Kind</Must><select name="kind"><option value="credit">Credit note</option><option value="debit">Debit note</option></select></label>
        <label className="f"><Must>Date</Must><input type="date" name="note_date" defaultValue={today} max={today} /></label><label className="f"><Must>Amount ₹</Must><input name="amount" inputMode="decimal" /></label><label className="f"><Must>Reason</Must><input name="reason" /></label></div></ActionForm></details>}</Panel>}
    {i.status === 'approved' && <Panel title="Receipts applied" sub="Bank receipt, client TDS and its certificate reference, and what was left after each.">
      <div className="scrollx"><table className="stacked cardrows"><thead><tr><th>Received</th><th>Bank ref</th><th>TDS certificate ref</th><th className="num">Bank</th><th className="num">TDS</th><th className="num">Balance after</th><th>State</th></tr></thead><tbody>
        {d.allocations.map((a: any) => { if (!a.reversed) run -= BigInt(a.bank_paise) + BigInt(a.tds_paise); return <tr key={a.id}><td data-label="Received">{a.received_date}</td><td data-label="Bank ref">{a.bank_ref ?? '—'}</td><td data-label="TDS ref">{a.tds_ref ?? '—'}</td><td data-label="Bank" className="num">{formatInr(a.bank_paise)}</td><td data-label="TDS" className="num">{formatInr(a.tds_paise)}</td><td data-label="Balance after" className="num">{a.reversed ? '—' : formatInr(run)}</td><td data-label="State">{a.reversed ? 'Reversed' : 'Applied'}</td></tr>; })}
        {!d.allocations.length && <tr><td colSpan={7} className="muted">No receipts yet.</td></tr>}</tbody></table></div>
      {recon}</Panel>}
    {i.status === 'approved' && <Panel title="Collection follow-up">
      {d.followups.map((f: any) => <p key={f.id}><strong>{formatIst(f.created_at).slice(0, 10)}</strong> · {f.owner_name ?? '—'}: {f.comment}{f.next_action && <span className="muted"> → next: {f.next_action}{f.next_date ? ` on ${f.next_date}` : ''}</span>}</p>)}
      {d.c.follow && <ActionForm action={invoiceFollowUpAction.bind(null, i.id)} label="Add follow-up"><Must><input name="comment" placeholder="What was said or done" aria-label="Comment" /></Must><input name="next_action" placeholder="Next action" aria-label="Next action" /><input type="date" name="next_date" aria-label="Next action date" /></ActionForm>}</Panel>}
    </>}
    {on('trail') && <>
    {issued && recon}
    <Panel title="Client ledger" sub="The invoice posts once to the client ledger when Finance approves it (source key inv:&lt;id&gt;).">{d.ledger ? <p><Pill tone="good">Posted</Pill> {formatInr(d.ledger.amt)} · {formatIst(d.ledger.posted_at)}</p> : <p className="muted">{issued ? 'No ledger posting found for this approved invoice.' : 'Not posted: only an approved invoice posts.'}</p>}</Panel>
    <Panel title="History"><ul className="events">{d.events.map((e: any) => <li key={e.id}>{formatIst(e.at)} · {e.kind.replace(/_/g, ' ')} · {e.actor_name ?? '—'}{e.reason ? ` — ${e.reason}` : ''}</li>)}</ul></Panel>
  </>}
  </>);
}
