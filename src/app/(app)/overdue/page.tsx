import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { overdueAlerts, type AlertItem } from '@/lib/overdue';
import { listResolutions } from '@/lib/resolutions';
import { formatInr } from '@/lib/money';
import { istDate } from '@/lib/time';
import { PageHead, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { acknowledgeAction, resolutionAction } from '@/app/actions-p4';

export default async function Overdue() {
  const d = await runOrDenied(async (db, a) => {
    const al = await overdueAlerts(db, a, istDate(new Date()));
    if (!al.sections.receipts && !al.sections.payables) return null;
    const canRes = can(a, 'resolution.propose') || can(a, 'resolution.approve');
    return { al, ack: can(a, 'overdue.acknowledge'), propose: can(a, 'resolution.propose'), approve: can(a, 'resolution.approve'), exp: can(a, 'report.export'), res: canRes ? await listResolutions(db, a) : [] };
  });
  if (!d) return <Denied />;
  const table = (items: AlertItem[], title: string, hold?: boolean) => (<><h3>{title} ({items.length})</h3><table><thead><tr><th>Ref</th><th>Party</th><th>Due</th>{!hold && <th className="num">Days overdue</th>}<th className="num">Amount</th><th>Flags</th>{d.ack && <th></th>}</tr></thead><tbody>
    {items.map((i) => <tr key={`${i.kind}${i.id}`}><td><Link href={i.href}>{i.ref}</Link></td><td>{i.party}</td><td>{i.due_date ?? '—'}</td>{!hold && <td className="num">{i.days_overdue ?? '—'}</td>}<td className="num">{formatInr(i.amount_paise)}</td>
      <td>{i.old_fy && <span className="badge bad">Old FY {i.original_fy}</span>} {i.note} {i.acknowledged && <Pill tone="warn">Acknowledged by {i.acknowledged.by}: {i.acknowledged.note}</Pill>}</td>
      {d.ack && <td>{!hold && <ActionForm action={acknowledgeAction.bind(null, i.item_type, i.id)} label="Acknowledge"><input name="note" placeholder="What is being done" aria-label="Note" /></ActionForm>}</td>}</tr>)}
    {!items.length && <tr><td colSpan={7} className="muted">None.</td></tr>}</tbody></table></>);
  return (<>
    <PageHead title="Overdue receipts and payables" desc="An item clears only when its balance is resolved by a linked record: a receipt, a recorded payment or an approved adjustment. Acknowledging keeps it visible as overdue." action={d.exp ? <a className="btn" href="/api/reports/overdue">Export Excel</a> : undefined} />
    {d.al.sections.receipts && table(d.al.receipts, `Customer receipts overdue · ${formatInr(d.al.totals.receipts_paise)}`)}
    {d.al.sections.payables && table(d.al.payables, `Approved vendor payables overdue · ${formatInr(d.al.totals.payables_paise)}`)}
    {d.al.sections.payables && table(d.al.holds, `GST awaiting GSTR-2B (hold, not in overdue totals) · ${formatInr(d.al.totals.holds_paise)}`, true)}
    {table(d.al.exceptions, 'Configuration exceptions')}
    {(d.propose || d.approve) && <><h3>Balance adjustments (shown separately in the ledger)</h3>
      {d.propose && d.al.receipts.length > 0 && <ActionForm action={resolutionAction.bind(null, 'propose', d.al.receipts[0].id)} label="Propose adjustment for the first overdue invoice"><label className="f">Kind<select name="kind"><option value="write_off">Write-off</option><option value="contra">Contra</option><option value="other">Other approved</option></select></label><label className="f">Amount ₹<input name="amount" /></label><label className="f">Reason<input name="reason" /></label><label className="f">Evidence reference<input name="evidence_ref" /></label></ActionForm>}
      <table><thead><tr><th>Invoice</th><th>Kind</th><th className="num">Amount</th><th>Evidence</th><th>Status</th><th></th></tr></thead><tbody>
        {d.res.map((r: any) => <tr key={r.id}><td>{r.invoice_no}</td><td>{r.kind}</td><td className="num">{formatInr(r.amount_paise)}</td><td>{r.evidence_ref}</td><td>{r.status}</td>
          <td>{r.status === 'proposed' && d.approve && <><ActionForm action={resolutionAction.bind(null, 'approve', r.id)} label="Approve"><input name="reason" placeholder="Note" aria-label="Note" /></ActionForm><ActionForm action={resolutionAction.bind(null, 'reject', r.id)} label="Reject" danger><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm></>}
            {r.status === 'approved' && d.approve && <ActionForm action={resolutionAction.bind(null, 'reverse', r.id)} label="Reverse" danger><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm>}</td></tr>)}
        {!d.res.length && <tr><td colSpan={6} className="muted">None.</td></tr>}</tbody></table></>}
  </>);
}
