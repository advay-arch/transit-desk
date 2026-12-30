import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { istDate, isValidDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { QUEUES, AGE_LABEL, bandOf, partyAgeing, queueRows, receivables, summarize, type QueueKey } from '@/lib/reports';
import { runReminderJob, myReminders } from '@/lib/reminders';
import { PageHead, Pill, Tiles, Panel } from '@/components/ui';
import { Pager, pageOf } from '@/components/Pager';

const VIEWS: QueueKey[] = ['ready', 'blocked', 'approval', 'submission', 'clientdate', 'pod', 'delivery'];
const MERGED = ['not_due', 'd0_10', 'd11_20', 'd21_30', 'd31_plus', 'unsent', 'client_date_missing'];
const SPLIT = ['not_due', 'due_today', 'd1_10', 'd11_20', 'd21_30', 'd31_plus', 'unsent', 'client_date_missing'];

export default async function Billing({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const today = istDate(new Date());
  const asOf = sp.asof && isValidDate(sp.asof) ? sp.asof : today;
  const view = (sp.view === 'collections' ? 'collections' : VIEWS.includes(sp.view as QueueKey) ? sp.view : 'ready') as QueueKey | 'collections';
  const merge = sp.merge === '1';
  const d = await runOrDenied(async (db, a) => {
    if (asOf === today && can(a, 'invoice.view')) await runReminderJob(db, a.orgId, today); // one per item, owner and day; replay changes nothing
    const rows = Object.fromEntries(await Promise.all(VIEWS.map(async (k) => [k, await queueRows(db, a, k, asOf)]))) as Record<QueueKey, Awaited<ReturnType<typeof queueRows>>>;
    const rec = can(a, 'report.money') ? await receivables(db, a, asOf, { dueTodayInFirstBand: merge }) : null;
    return { rows, rec, money: can(a, 'report.money'), reminders: await myReminders(db, a, today), canExport: can(a, 'report.export'), canInvoice: can(a, 'invoice.create') };
  });
  if (!d) return <Denied />;
  const keep = (o: Record<string, string | undefined>) => { const q = new URLSearchParams(Object.entries({ asof: sp.asof, view: sp.view, band: sp.band, merge: sp.merge, ...o }).filter(([, v]) => v) as [string, string][]); return `/billing?${q}`; };
  const cur = view === 'collections' ? null : view;
  const list = cur ? d.rows[cur].filter((r) => !sp.band || bandOf(r.age) === sp.band) : [];
  const recRows = (d.rec ?? []).filter((r) => (!sp.client || r.client_id === sp.client) && (!sp.bucket || r.bucket === sp.bucket));
  const exportHref = cur ? `/api/reports/queue?queue=${cur}${sp.band ? `&band=${sp.band}` : ''}&asof=${asOf}` : `/api/reports/receivables?asof=${asOf}${merge ? '&merge=1' : ''}`;
  const total = (k: QueueKey) => d.rows[k].length;
  const lr = cur && QUEUES[cur].unit === 'lr';
  const pg = pageOf(list, sp.page);
  const recPg = pageOf(recRows, sp.pr);
  return (<>
    <PageHead title={cur ? QUEUES[cur].label : 'Receivables'} action={<>{cur === 'ready' && d.canInvoice && <Link href="/invoices/new" className="btn">Create invoice</Link>} {d.canExport && <a href={exportHref} className="btn secondary">Export Excel</a>}</>} />
    <div className="tabs" role="navigation" aria-label="Work views">
      {VIEWS.map((k) => <Link key={k} href={keep({ view: k, band: undefined, page: undefined })} aria-current={view === k ? 'page' : undefined}>{QUEUES[k].label}<small>{total(k)}</small></Link>)}
      {d.rec && <Link href={keep({ view: 'collections', band: undefined })} aria-current={view === 'collections' ? 'page' : undefined}>Collections<small>{d.rec.length}</small></Link>}
    </div>
    <form className="toolbar slim" action="/billing"><label>As of <input type="date" name="asof" defaultValue={asOf} /></label><input type="hidden" name="view" value={view} />{sp.band && <input type="hidden" name="band" value={sp.band} />}<button>Apply</button>{sp.asof && <Link className="btn secondary" href="/billing">Today</Link>}</form>
    {cur && <Tiles label="Age bands" items={summarize(d.rows[cur], d.money).map((b) => ({ href: keep({ view: cur, band: sp.band === b.key ? undefined : b.key }), label: b.label, n: b.records, value: b.revenue === null ? null : formatInr(b.revenue), on: sp.band === b.key }))} />}
    {cur && <Panel title={`${list.length} ${lr ? 'LR' : 'invoice'}${list.length === 1 ? '' : 's'}${d.money && list.length ? ` · ${formatInr(list.reduce((s, r) => s + BigInt(r.revenue ?? 0), 0n))} pre-GST` : ''}`}>
      {!list.length ? <p className="allclear">Nothing here for this as-of date.</p> : <div className="scrollx"><table className="stacked cardrows"><thead><tr><th>{lr ? 'LR' : 'Invoice'}</th><th>Client</th>{!lr && <th>LRs</th>}<th>Age</th>{d.money && <th className="num">Pre-GST</th>}<th>Flags</th></tr></thead><tbody>
        {pg.rows.map((r) => <tr key={r.id}><td data-label={lr ? 'LR' : 'Invoice'}><span>{r.href ? <Link href={r.href}>{r.ref}</Link> : r.ref}{r.sub && <div className="muted">{r.sub}</div>}</span></td><td data-label="Client">{r.client_name}</td>{!lr && <td data-label="LRs">{r.lrCount}</td>}<td data-label="Age"><span>{r.age < 0 ? `in ${-r.age} d` : `${r.age} d`}<div className="muted">{r.basis} {r.baseDate}</div></span></td>{d.money && <td data-label="Pre-GST" className="num">{r.revenue ? formatInr(r.revenue) : '—'}</td>}
          <td data-label="Flags"><span>{r.overdue === true && <Pill tone="due">Overdue</Pill>} {r.note && <Pill tone="warn">{r.note}</Pill>} {r.note && cur === 'blocked' && <Link className="btn secondary sm" href={r.href}>Fix it →</Link>}</span></td></tr>)}</tbody></table><Pager of={pg} path="/billing" sp={sp} /></div>}</Panel>}
    {d.reminders.length > 0 && <details className="fsec"><summary>Today for you<span className="count">{d.reminders.length}</span></summary><ul className="rows">{d.reminders.map((r: any) => <li key={r.id}><Link href={`/${r.target === 'invoice' ? 'invoices' : 'trips'}/${r.item_id}`}>{r.message}</Link></li>)}</ul></details>}
    {view === 'collections' && d.rec && <Panel title="Receivables by party" sub="Overdue is counted from the due date (the date the client recorded the invoice + credit days). Invoices with no due date are never overdue: they show as not sent, or sent with the client date missing. Each figure opens its invoices below." action={<Link href={keep({ merge: merge ? undefined : '1' })}>{merge ? 'Show due today separately' : 'Put due today in 0–10 days'}</Link>}>
      <table><thead><tr><th>Party</th>{(merge ? MERGED : SPLIT).map((b) => <th key={b} className="num">{AGE_LABEL[b]}</th>)}<th className="num">Outstanding</th></tr></thead><tbody>
        {partyAgeing(d.rec).map((p) => <tr key={p.client_id}><td>{p.client_name}</td>{(merge ? MERGED : SPLIT).map((b) => <td key={b} className="num">{p.buckets[b] ? <Link href={keep({ view: 'collections', client: p.client_id, bucket: b })}>{formatInr(p.buckets[b])}</Link> : '—'}</td>)}<td className="num"><Link href={keep({ view: 'collections', client: p.client_id, bucket: undefined })}>{formatInr(p.total)}</Link></td></tr>)}
        {!d.rec.length && <tr><td colSpan={9} className="muted">No outstanding submitted invoices.</td></tr>}</tbody></table>
      <h4>Invoices {sp.bucket ? `· ${AGE_LABEL[sp.bucket]}` : ''}{sp.client ? ' · one party' : ''} ({recRows.length}) {(sp.bucket || sp.client) && <Link href={keep({ view: 'collections', client: undefined, bucket: undefined })}>Show all</Link>}</h4>
      <table><thead><tr><th>Invoice</th><th>Party</th><th>Due</th><th className="num">Days past due</th><th className="num">Outstanding</th><th>Status</th><th>Follow-up</th></tr></thead><tbody>
        {recPg.rows.map((r) => <tr key={r.invoice_id}><td><Link href={`/invoices/${r.invoice_id}`}>{r.invoice_no}</Link></td><td>{r.client_name}</td><td>{r.due_date ?? '—'}</td><td className="num">{r.days_past_due ?? '—'}</td><td className="num">{formatInr(r.outstanding)}</td>
          <td>{r.short_payment ? <Pill tone="warn">Short payment: {formatInr(BigInt(r.bank) + BigInt(r.tds))} received, TDS {formatInr(r.tds)}</Pill> : <Pill>{AGE_LABEL[r.bucket]}</Pill>}</td><td>{r.last_follow_up ?? '—'}{r.next_action && <div className="muted">Next: {r.next_action}</div>}</td></tr>)}
        {!recRows.length && <tr><td colSpan={7} className="muted">No invoices in this selection.</td></tr>}</tbody></table><Pager of={recPg} path="/billing" sp={sp} param="pr" /></Panel>}
  </>);
}
