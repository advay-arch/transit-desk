import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { salesReport } from '@/lib/reports';
import { istDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? '') ? sp.month! : today.slice(0, 7);
  const d = await runOrDenied(async (db, a) => ({ r: await salesReport(db, a, month, today), scope: a.assignedClientIds.length ? `${a.assignedClientIds.length} assigned client${a.assignedClientIds.length === 1 ? '' : 's'}` : 'All clients', exp: can(a, 'report.export'), margin: can(a, 'report.margin'),
    ok: { collections: can(a, 'report.money'), overdue: can(a, 'report.money'), billing: can(a, 'report.counts'), settle: can(a, 'settlement.view'), bank: can(a, 'bank.view'), ledger: can(a, 'report.money'), tally: can(a, 'tally.view') } }));
  if (!d) return <Denied />;
  const { r } = d; const g = r.grossMargin;
  const inv = `/invoices?status=approved&from=${r.from}&to=${r.to}`; const trips = (k: string, id: string) => `/trips?status=issued&${k}=${id}&from=${r.from}&to=${r.to}`;
  const row = (l: string, c: bigint, p: bigint) => <tr><td>{l}</td><td className="num">{formatInr(c)}</td><td className="num">{formatInr(p)}</td></tr>;
  const ask: [string, string, string, boolean][] = [
    ['How much did we sell?', '/reports', 'Sales: this page', true], ['Who owes us money, and how late is it?', '/collections', 'Collections: open, overdue, receipts', d.ok.collections], ['What is overdue today?', '/overdue', 'Overdue receipts and payables', d.ok.overdue],
    ['What is waiting to be billed?', '/billing', 'Billing queues by age', d.ok.billing], ['What do we owe vendors?', '/settlements', 'Vendor settlement', d.ok.settle], ['What is ready to pay or reconcile?', '/bank', 'Bank payments', d.ok.bank],
    ['What is behind a balance?', '/ledger', 'Client and vendor ledger', d.ok.ledger], ['What goes to accounts?', '/tally', 'Tally export', d.ok.tally]];
  return (<>
    <PageHead title="Reports" desc="Pick the question you are trying to answer. Every figure opens the rows it counts, and the screen, the drill-down and the Excel file use the same scope and period." action={d.exp ? <a href={`/api/reports/sales?month=${month}`} className="btn secondary">Export sales to Excel</a> : undefined} />
    <Panel title="Reports by question"><ul className="plainlist">{ask.filter((x) => x[3]).map(([q, h, l]) => <li key={h}>{h === '/reports' ? <strong>{q}</strong> : <Link href={h}>{q}</Link>} <span className="muted">· {l}</span></li>)}</ul></Panel>
    <p role="note" className="card" aria-label="Report basis"><strong>As of {today}</strong> · month {month} ({r.from} to {r.to}) · FY {r.fy} · scope: <strong>{d.scope}</strong> · figures exclude GST · export {d.exp ? <Pill tone="good">allowed</Pill> : <Pill>not granted</Pill>} · margin {d.margin ? <Pill tone="good">allowed</Pill> : <Pill>not granted</Pill>}</p>
    <form className="toolbar" action="/reports"><label>Month <input type="month" name="month" defaultValue={month} /></label><button>Apply</button></form>
    <Stats items={[{ label: 'Sales (ex GST)', value: <Link href={inv}>{formatInr(r.cur.sales)}</Link>, hint: `${r.cur.invoices} invoice(s) listed · ${r.from} to ${r.to}` }, { label: 'Same days last year', value: formatInr(r.prior.sales), hint: r.growthPct ? `${r.growthPct}% growth` : 'no prior base' }, { label: `FY ${r.fy} to date`, value: formatInr(r.ytd.sales), hint: `last year ${formatInr(r.priorYtd.sales)}` },
      { label: 'Overdue receivables', value: d.ok.overdue ? <Link href="/collections?view=overdue">{formatInr(r.overdueReceivables)}</Link> : formatInr(r.overdueReceivables), hint: 'as of today, past the due date' },
      { label: 'Gross margin', value: g.status === 'restricted' ? 'Restricted' : g.status === 'pending' ? 'Pending settlement' : formatInr(g.margin!), hint: g.status === 'restricted' ? 'needs the margin permission' : g.status === 'pending' ? 'no vendor settlement finalised yet' : `${g.finalisedLrs} of ${g.invoicedLrs} invoiced LRs settled${g.marginPct ? ` · ${g.marginPct}%` : ''}` }]} />
    <Panel title="Composition" sub="Open the invoices that make up the base.">
      <table><thead><tr><th></th><th className="num">{month}</th><th className="num">Same days last year</th></tr></thead><tbody>
        <tr><td><Link href={inv}>Invoice base ({r.cur.invoices} invoice(s))</Link></td><td className="num">{formatInr(r.cur.invoiceBase)}</td><td className="num">{formatInr(r.prior.invoiceBase)}</td></tr>
        {row(`Credit/debit notes net (${r.cur.notes})`, r.cur.notesNet, r.prior.notesNet)}<tr className="total"><td>Sales</td><td className="num">{formatInr(r.cur.sales)}</td><td className="num">{formatInr(r.prior.sales)}</td></tr></tbody></table>
      <p className="muted">Notes are summed here and listed on their invoices; the invoice list above shows the base only.</p></Panel>
    <div className="cards"><Panel title="LRs issued by client" sub="Open the LRs in this period."><table><tbody>{r.byClient.map((x: any) => <tr key={x.id}><td>{x.label}</td><td className="num"><Link href={trips('client', x.id)} aria-label={`${x.n} LRs for ${x.label}`}>{x.n}</Link></td></tr>)}</tbody></table></Panel>
      <Panel title="LRs issued by vendor" sub="Open the LRs in this period."><table><tbody>{r.byVendor.map((x: any) => <tr key={x.id}><td>{x.label}</td><td className="num"><Link href={trips('vendor', x.id)} aria-label={`${x.n} LRs for ${x.label}`}>{x.n}</Link></td></tr>)}</tbody></table></Panel></div>
    {r.notes.map((n) => <p key={n} className="note">{n}</p>)}
  </>);
}
