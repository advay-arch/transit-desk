import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { salesReport } from '@/lib/reports';
import { istDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { PageHead, Panel, Pill } from '@/components/ui';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (m: string) => `${MON[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
const dmy = (d: string) => `${Number(d.slice(8, 10))} ${monthName(d)}`;
const shift = (m: string, n: number) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)) - 1 + n, 1)).toISOString().slice(0, 7);
/** Change against last year, as a coloured pill. */
const Delta = ({ now, before }: { now: bigint; before: bigint }) => {
  if (before <= 0n) return <span className="kpi-note">No sales to compare last year</span>;
  const p = Number((now - before) * 1000n / before) / 10;
  return <span className="kpi-note"><Pill tone={p >= 0 ? 'good' : 'bad'}>{p >= 0 ? '▲' : '▼'} {Math.abs(p)}%</Pill> on {formatInr(before)} last year</span>;
};

/** A ranked list: one row per name, a bar for its share of the busiest, and the whole row opens those LRs. */
const Ranked = ({ title, rows, href }: { title: string; rows: { id: string; label: string; n: number }[]; href: (id: string) => string }) => {
  const top = Math.max(1, ...rows.map((x) => x.n)); const total = rows.reduce((s, x) => s + x.n, 0);
  return <Panel title={title} action={<span className="kpi-note">{total} LR{total === 1 ? '' : 's'}</span>}>
    {!rows.length ? <p className="empty">No LR was issued in this period.</p> : <table className="rank"><tbody>{[...rows].sort((a, b) => b.n - a.n).map((x) => <tr key={x.id}>
      <td><span className="name">{x.label}</span><span className="bar" style={{ width: `${(x.n / top) * 100}%` }} aria-hidden /></td>
      <td className="num"><Link href={href(x.id)} aria-label={`${x.n} LRs for ${x.label}`}>{x.n}</Link></td></tr>)}</tbody></table>}
  </Panel>;
};

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? '') ? sp.month! : today.slice(0, 7);
  const d = await runOrDenied(async (db, a) => ({ r: await salesReport(db, a, month, today), scope: a.assignedClientIds.length ? `${a.assignedClientIds.length} assigned client${a.assignedClientIds.length === 1 ? '' : 's'}` : 'All clients', exp: can(a, 'report.export'), collections: can(a, 'receipt.record') }));
  if (!d) return <Denied />;
  const { r } = d; const g = r.grossMargin;
  const inv = `/invoices?status=approved&from=${r.from}&to=${r.to}`; const trips = (k: string, id: string) => `/trips?status=issued&${k}=${id}&from=${r.from}&to=${r.to}`;
  const max = r.trend.reduce((m, x) => (x.sales > m ? x.sales : x.prior > m ? x.prior : m), 1n);
  const h = (v: bigint) => `${v <= 0n ? 0 : Math.max(2, Number(v * 100n / max))}%`;
  const share = g.status === 'available' || g.status === 'partial' ? { done: g.finalisedLrs, of: g.invoicedLrs } : null;
  return (<>
    <PageHead title="Trip report" action={d.exp ? <a href={`/api/reports/sales?month=${month}`} className="btn secondary">Export sales to Excel</a> : undefined} />
    <div className="rep-head">
      <div className="monthnav"><Link className="btn secondary" href={`/reports?month=${shift(month, -1)}`} aria-label="Previous month">‹</Link>
        <form action="/reports"><input type="month" name="month" aria-label="Month" defaultValue={month} max={today.slice(0, 7)} /><button>Show</button></form>
        {month < today.slice(0, 7) ? <Link className="btn secondary" href={`/reports?month=${shift(month, 1)}`} aria-label="Next month">›</Link> : <span className="btn secondary" aria-disabled>›</span>}</div>
      <div className="chips" role="note" aria-label="Report basis"><span>{dmy(r.from)} – {dmy(r.to)}</span><span>FY {r.fy}</span><span>scope: {d.scope}</span><span>Excludes GST</span></div>
    </div>

    <div className="stats kpis" role="list">
      <div role="listitem" className="lead"><span>Sales in {monthName(month)}</span><strong>{formatInr(r.cur.sales)}</strong><Delta now={r.cur.sales} before={r.prior.sales} /></div>
      <div role="listitem"><span>FY {r.fy} to date</span><strong>{formatInr(r.ytd.sales)}</strong><Delta now={r.ytd.sales} before={r.priorYtd.sales} /></div>
      <div role="listitem"><span>Gross margin</span><strong>{g.status === 'restricted' ? 'Restricted' : g.status === 'pending' ? 'Pending' : formatInr(g.margin!)}</strong>
        {share ? <><progress max={share.of} value={share.done} aria-label="LRs settled" /><span className="kpi-note">{'marginPct' in g && g.marginPct ? `${g.marginPct}% · ` : ''}{share.done} of {share.of} LRs settled</span></> : <span className="kpi-note">{g.status === 'restricted' ? 'Your role does not see margin' : 'Shows once vendor settlement is finalised'}</span>}</div>
      <div role="listitem"><span>Overdue from clients</span><strong>{formatInr(r.overdueReceivables)}</strong>{d.collections ? <Link className="btn secondary sm" href="/collections?view=overdue">See overdue invoices</Link> : <span className="kpi-note">As of today</span>}</div>
    </div>

    <Panel title={`Sales by month, FY ${r.fy}`} action={<span className="rep-legend"><i className="now" />This year<i className="before" />Last year</span>}>
      <div className="chartwrap"><ol className="chart">{r.trend.map((x) => <li key={x.month} className={x.month === month ? 'on' : undefined}>
        <Link href={`/reports?month=${x.month}`} aria-label={`${monthName(x.month)}: ${formatInr(x.sales)}, last year ${formatInr(x.prior)}`} title={`${monthName(x.month)}: ${formatInr(x.sales)}\nLast year: ${formatInr(x.prior)}`}>
          <span className="cols"><span className="before" style={{ height: h(x.prior) }} /><span className="now" style={{ height: h(x.sales) }} /></span><span>{MON[Number(x.month.slice(5, 7)) - 1]}</span></Link></li>)}</ol></div>
    </Panel>

    <div className="cards"><Ranked title="LRs by client" rows={r.byClient} href={(id) => trips('client', id)} /><Ranked title="LRs by vendor" rows={r.byVendor} href={(id) => trips('vendor', id)} /></div>

    <Panel title={`How ${monthName(month)} sales add up`}>
      <div className="scrollx"><table><thead><tr><th>Source</th><th className="num">{monthName(month)}</th><th className="num">Same days last year</th></tr></thead><tbody>
        <tr><td><Link href={inv}>Invoice base ({r.cur.invoices} invoice(s))</Link></td><td className="num">{formatInr(r.cur.invoiceBase)}</td><td className="num">{formatInr(r.prior.invoiceBase)}</td></tr>
        <tr><td>Credit and debit notes ({r.cur.notes})</td><td className="num">{formatInr(r.cur.notesNet)}</td><td className="num">{formatInr(r.prior.notesNet)}</td></tr>
        <tr className="total"><td>Sales</td><td className="num">{formatInr(r.cur.sales)}</td><td className="num">{formatInr(r.prior.sales)}</td></tr></tbody></table></div></Panel>
  </>);
}
