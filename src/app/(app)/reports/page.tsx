import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { salesReport } from '@/lib/reports';
import { istDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { PageHead, Panel, Stats } from '@/components/ui';

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? '') ? sp.month! : today.slice(0, 7);
  const r = await runOrDenied((db, a) => salesReport(db, a, month, today));
  if (!r) return <Denied />;
  const row = (l: string, c: bigint, p: bigint) => <tr><td>{l}</td><td className="num">{formatInr(c)}</td><td className="num">{formatInr(p)}</td></tr>;
  const g = r.grossMargin;
  return (<>
    <PageHead title="Sales" desc={`FY ${r.fy} (April–March). ${month} up to ${r.to}, compared with the same elapsed days last year. Excludes GST.`} action={<Link href={`/api/reports/sales?month=${month}`} className="btn secondary">Export Excel</Link>} />
    <form className="toolbar" action="/reports"><label>Month <input type="month" name="month" defaultValue={month} /></label><button>Apply</button></form>
    <Stats items={[{ label: 'Sales (ex GST)', value: formatInr(r.cur.sales), hint: `${r.from} to ${r.to}` }, { label: 'Same days last year', value: formatInr(r.prior.sales), hint: r.growthPct ? `${r.growthPct}% growth` : 'no prior base' }, { label: `FY ${r.fy} to date`, value: formatInr(r.ytd.sales), hint: `last year ${formatInr(r.priorYtd.sales)}` }, { label: 'Overdue receivables', value: formatInr(r.overdueReceivables) },
      { label: 'Gross margin', value: g.status === 'restricted' ? 'Restricted' : g.status === 'pending' ? 'Pending settlement' : formatInr(g.margin!), hint: g.status === 'restricted' ? 'needs the margin permission' : g.status === 'pending' ? 'no vendor settlement finalised yet' : `${g.finalisedLrs} of ${g.invoicedLrs} invoiced LRs settled${g.marginPct ? ` · ${g.marginPct}%` : ''}` }]} />
    <Panel title="Composition"><table><thead><tr><th></th><th className="num">{month}</th><th className="num">Same days last year</th></tr></thead><tbody>
      {row(`Invoice base (${r.cur.invoices} invoice(s))`, r.cur.invoiceBase, r.prior.invoiceBase)}{row(`Credit/debit notes net (${r.cur.notes})`, r.cur.notesNet, r.prior.notesNet)}<tr className="total"><td>Sales</td><td className="num">{formatInr(r.cur.sales)}</td><td className="num">{formatInr(r.prior.sales)}</td></tr></tbody></table></Panel>
    <div className="cards"><Panel title="LRs issued by client"><table><tbody>{r.byClient.map((x: any) => <tr key={x.label}><td>{x.label}</td><td className="num">{x.n}</td></tr>)}</tbody></table></Panel>
      <Panel title="LRs issued by vendor"><table><tbody>{r.byVendor.map((x: any) => <tr key={x.label}><td>{x.label}</td><td className="num">{x.n}</td></tr>)}</tbody></table></Panel></div>
    {r.notes.map((n) => <p key={n} className="note">{n}</p>)}
  </>);
}
