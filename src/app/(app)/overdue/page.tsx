import { Must } from '@/components/Must';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { overdueAlerts, type AlertItem } from '@/lib/overdue';
import { listResolutions } from '@/lib/resolutions';
import { formatInr } from '@/lib/money';
import { istDate } from '@/lib/time';
import { Resubmit } from '@/components/Resubmit';
import { againFrom } from '@/lib/again';
import { PageHead, Pill, Tiles } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { acknowledgeAction, resolutionAction } from '@/app/actions-p4';
import { Pager, pageOf } from '@/components/Pager';

export default async function Overdue({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => {
    const al = await overdueAlerts(db, a, istDate(new Date()));
    if (!al.sections.receipts && !al.sections.payables) return null;
    const canRes = can(a, 'resolution.propose') || can(a, 'resolution.approve');
    return { al, again: await againFrom(db, a, sp.again), me: isAdmin(a) ? '' : a.employeeId, ack: can(a, 'overdue.acknowledge'), propose: can(a, 'resolution.propose'), approve: can(a, 'resolution.approve'), exp: can(a, 'report.export'), res: canRes ? await listResolutions(db, a) : [] };
  });
  if (!d) return <Denied />;
  const { al } = d;
  const table = (items: AlertItem[], title: string, hold?: boolean) => <section className="panel"><div className="panelhead"><h3>{title} ({items.length})</h3></div>{!items.length ? <p className="allclear">Nothing here.</p> : <div className="scrollx"><table className="stacked cardrows"><thead><tr><th>Ref</th><th>Party</th><th>Due</th><th className="num">Amount</th><th>Flags</th>{d.ack && !hold && <th>Follow-up</th>}</tr></thead><tbody>
    {pageOf(items, sp.page).rows.map((i) => <tr key={`${i.kind}${i.id}`}><td data-label="Ref"><Link href={i.href}>{i.ref}</Link></td><td data-label="Party">{i.party}</td><td data-label="Due"><span>{i.due_date ?? '—'}{!hold && i.days_overdue != null && <div className="muted">{i.days_overdue} days late</div>}</span></td><td data-label="Amount" className="num">{formatInr(i.amount_paise)}</td>
      <td data-label="Flags"><span>{i.old_fy && <span className="badge bad">Old FY {i.original_fy}</span>} {i.note} {i.acknowledged && <Pill tone="warn">Acknowledged by {i.acknowledged.by}: {i.acknowledged.note}</Pill>}</span></td>
      {d.ack && !hold && <td data-label="Follow-up"><details className="later"><summary>Acknowledge</summary><ActionForm action={acknowledgeAction.bind(null, i.item_type, i.id)} label="Acknowledge"><Must><input name="note" placeholder="What is being done" aria-label="Note" /></Must></ActionForm></details></td>}</tr>)}</tbody></table></div>}<Pager of={pageOf(items, sp.page)} path="/overdue" sp={sp} /></section>;
  const sections = [
    al.sections.receipts && { key: 'receipts', label: 'Customer receipts', title: 'Customer receipts overdue', items: al.receipts, value: formatInr(al.totals.receipts_paise) },
    al.sections.payables && { key: 'payables', label: 'Vendor payables', title: 'Approved vendor payables overdue', items: al.payables, value: formatInr(al.totals.payables_paise) },
    al.sections.payables && { key: 'holds', label: 'GST on hold', title: 'GST awaiting GSTR-2B (not in overdue totals)', items: al.holds, value: formatInr(al.totals.holds_paise), hold: true },
    { key: 'exceptions', label: 'Setup problems', title: 'Configuration exceptions', items: al.exceptions, value: null },
  ].filter(Boolean) as { key: string; label: string; title: string; items: AlertItem[]; value: string | null; hold?: boolean }[];
  const adjust = d.propose || d.approve;
  const show = sp.show === 'adjustments' && adjust ? null : sections.find((x) => x.key === sp.show) ?? sections.find((x) => x.items.length) ?? sections[0];
  const adj = pageOf(d.res, sp.pa);
  return (<>
    <PageHead title="Client overdue" action={d.exp ? <a className="btn secondary" href="/api/reports/overdue">Export Excel</a> : undefined} />
    <Tiles label="Overdue lists" items={[...sections.map((x) => ({ href: `/overdue?show=${x.key}`, label: x.label, n: x.items.length, value: x.value, on: show?.key === x.key })), ...(adjust ? [{ href: '/overdue?show=adjustments', label: 'Adjustments', n: d.res.length, value: null, on: !show }] : [])]} />
    {show && table(show.items, show.title, show.hold)}
    {!show && <section className="panel"><div className="panelhead"><h3>Balance adjustments</h3></div>
      {!d.res.length ? <p className="allclear">No adjustments proposed.</p> : <><div className="scrollx"><table className="stacked cardrows"><thead><tr><th>Invoice</th><th>Kind</th><th className="num">Amount</th><th>Evidence</th><th>Status</th><th>Decision</th></tr></thead><tbody>
        {adj.rows.map((r: any) => <tr key={r.id}><td data-label="Invoice">{r.invoice_no}</td><td data-label="Kind">{String(r.kind).replace('_', '-')}</td><td data-label="Amount" className="num">{formatInr(r.amount_paise)}</td><td data-label="Evidence">{r.evidence_ref}</td><td data-label="Status"><Pill tone={r.status === 'approved' ? 'good' : r.status === 'proposed' ? 'warn' : 'bad'}>{r.status}</Pill></td>
          <td data-label="Decision"><span>{r.status === 'proposed' && d.approve && r.proposed_by !== d.me && <><ActionForm action={resolutionAction.bind(null, 'approve', r.id)} label="Approve"><input name="reason" placeholder="Note (optional)" aria-label="Note" /></ActionForm><ActionForm action={resolutionAction.bind(null, 'reject', r.id)} label="Reject" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm></>}
            {r.status === 'approved' && d.approve && <ActionForm action={resolutionAction.bind(null, 'reverse', r.id)} label="Reverse" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm>}</span></td></tr>)}</tbody></table></div><Pager of={adj} path="/overdue" sp={sp} param="pa" /></>}
      {d.propose && d.al.receipts.length > 0 && <details className="fsec"><summary>Propose an adjustment</summary><ActionForm className="stack-form" action={resolutionAction.bind(null, 'propose', '')} label={d.again ? 'Resubmit adjustment' : 'Propose adjustment'}><Resubmit again={d.again} kind="balance" /><div className="grid2"><label className="f"><Must>Invoice</Must><select name="invoice_id" required defaultValue=""><option value="">Choose an invoice</option>{d.al.receipts.map((x) => <option key={x.id} value={x.id}>{x.ref} · {x.party} · {formatInr(x.amount_paise)}</option>)}</select></label><label className="f"><Must>Kind</Must><select name="kind"><option value="write_off">Write-off</option><option value="contra">Contra</option><option value="other">Other approved</option></select></label><label className="f"><Must>Amount ₹</Must><input name="amount" inputMode="decimal" /></label><label className="f"><Must>Reason</Must><input name="reason" /></label><label className="f"><Must>Evidence reference</Must><input name="evidence_ref" /></label></div></ActionForm></details>}</section>}
  </>);
}
