import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { istDate, isValidDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { BANDS, QUEUES, AGE_LABEL, bandOf, partyAgeing, queueRows, receivables, summarize, type QueueKey } from '@/lib/reports';
import { runReminderJob, myReminders } from '@/lib/reminders';
import { PageHead, Stats, Pill, BandCard, Panel } from '@/components/ui';

const VIEWS: QueueKey[] = ['ready', 'blocked', 'approval', 'submission', 'clientdate', 'pod', 'delivery'];
const MERGED = ['not_due', 'd0_10', 'd11_20', 'd21_30', 'd31_plus', 'unsent', 'client_date_missing'];
const SPLIT = ['not_due', 'due_today', 'd1_10', 'd11_20', 'd21_30', 'd31_plus', 'unsent', 'client_date_missing'];
const MORNING: QueueKey[] = ['ready', 'blocked', 'approval'];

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
    return { rows, rec, money: can(a, 'report.money'), reminders: await myReminders(db, a, today), canInvoice: can(a, 'invoice.create') };
  });
  if (!d) return <Denied />;
  const keep = (o: Record<string, string | undefined>) => { const q = new URLSearchParams(Object.entries({ asof: sp.asof, view: sp.view, band: sp.band, merge: sp.merge, ...o }).filter(([, v]) => v) as [string, string][]); return `/billing?${q}`; };
  const cur = view === 'collections' ? null : view;
  const list = cur ? d.rows[cur].filter((r) => !sp.band || bandOf(r.age) === sp.band) : [];
  const recRows = (d.rec ?? []).filter((r) => (!sp.client || r.client_id === sp.client) && (!sp.bucket || r.bucket === sp.bucket));
  const exportHref = cur ? `/api/reports/queue?queue=${cur}${sp.band ? `&band=${sp.band}` : ''}&asof=${asOf}` : `/api/reports/receivables?asof=${asOf}${merge ? '&merge=1' : ''}`;
  const total = (k: QueueKey) => d.rows[k].length;
  return (<>
    <PageHead title="POD & billing" desc="Ready to invoice, blocked (with the one reason to fix first), awaiting Finance approval, then send and client-booked date. Every total opens the rows it counts." action={<a href={exportHref} className="btn secondary">Export Excel</a>} />
    <form className="toolbar" action="/billing"><label>As-of date <input type="date" name="asof" defaultValue={asOf} /></label><input type="hidden" name="view" value={view} />{sp.band && <input type="hidden" name="band" value={sp.band} />}<button>Apply</button>{sp.asof && <Link href="/billing">Today</Link>}</form>
    {d.reminders.length > 0 && <div className="remind" role="status"><strong>Today for you ({d.reminders.length})</strong><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.reminders.map((r: any) => <li key={r.id}><Link href={`/${r.target === 'invoice' ? 'invoices' : 'trips'}/${r.item_id}`}>{r.message}</Link></li>)}</ul></div>}
    <p className="muted">Ages are as of <strong>{asOf}</strong>. Bands are 0–10, 11–30, 31–45 and 46+ days; each queue labels where its age starts (the start dates are checked in dashboard UAT).{d.money ? ' Values are pre-GST LR revenue (operational), not sales.' : ' Revenue is shown only to authorised roles.'}</p>
    <div className="cards">{MORNING.map((k) => { const s = summarize(d.rows[k], d.money); return <BandCard key={k} title={QUEUES[k].label} basis={QUEUES[k].basis} active={cur === k} rows={s.map((b) => ({ href: keep({ view: k, band: b.key }), label: b.label, n: b.records, value: b.revenue === null ? null : formatInr(b.revenue), on: cur === k && sp.band === b.key }))} />; })}</div>
    <div className="tabs" role="navigation" aria-label="Work views">
      {VIEWS.map((k) => <Link key={k} href={keep({ view: k, band: undefined })} aria-current={view === k && !sp.band ? 'page' : undefined}>{QUEUES[k].label}<small>{total(k)}</small></Link>)}
      {d.rec && <Link href={keep({ view: 'collections', band: undefined })} aria-current={view === 'collections' ? 'page' : undefined}>Collections<small>{d.rec.length}</small></Link>}
    </div>
    {cur && <Panel title={`${QUEUES[cur].label}${sp.band ? ` · ${BANDS.find((b) => b.key === sp.band)?.label}` : ''}`} sub={`${QUEUES[cur].hint}. ${QUEUES[cur].basis}.`} action={cur === 'ready' && d.canInvoice ? <Link href="/invoices/new" className="btn">Create invoice</Link> : null}>
      <Stats items={[{ label: QUEUES[cur].unit === 'lr' ? 'LRs' : 'Invoices', value: list.length }, { label: 'LRs', value: list.reduce((n, r) => n + r.lrCount, 0) }, ...(d.money ? [{ label: 'Pre-GST value', value: formatInr(list.reduce((s, r) => s + BigInt(r.revenue ?? 0), 0n)), hint: QUEUES[cur].unit === 'lr' ? 'LR revenue' : 'invoice base, counted once' }] : [])]} />
      <table><thead><tr><th>{QUEUES[cur].unit === 'lr' ? 'LR / hard copy' : 'Invoice'}</th><th>Client</th><th>{QUEUES[cur].unit === 'lr' ? 'Route' : 'LRs'}</th><th className="num">Age</th><th>Age basis</th>{d.money && <th className="num">Pre-GST</th>}<th>Flags</th></tr></thead><tbody>
        {list.map((r) => <tr key={r.id}><td><Link href={r.href}>{r.ref}</Link>{r.sub && <div className="muted">{r.sub}</div>}</td><td>{r.client_name}</td><td>{r.route ?? r.lrCount}</td><td className="num">{r.age} d</td><td>{r.basis}<div className="muted">{r.baseDate}</div></td>{d.money && <td className="num">{r.revenue ? formatInr(r.revenue) : '—'}</td>}
          <td>{r.overdue === true && <Pill tone="due">Overdue</Pill>} {r.overdue === null && <span className="muted">SLA not configured</span>} {r.note && (cur === 'blocked' ? <><Pill tone="warn">{r.note}</Pill> <Link href={r.href}>Fix it →</Link></> : <Pill tone="warn">{r.note}</Pill>)}</td></tr>)}
        {!list.length && <tr><td colSpan={7} className="muted">Nothing here for this as-of date.</td></tr>}</tbody></table></Panel>}
    {view === 'collections' && d.rec && <Panel title="Receivables by party" sub="Overdue is counted from the due date (the date the client recorded the invoice + credit days). Invoices with no due date are never overdue: they show as not sent, or sent with the client date missing. Each figure opens its invoices below." action={<Link href={keep({ merge: merge ? undefined : '1' })}>{merge ? 'Show due today separately' : 'Put due today in 0–10 days'}</Link>}>
      <table><thead><tr><th>Party</th>{(merge ? MERGED : SPLIT).map((b) => <th key={b} className="num">{AGE_LABEL[b]}</th>)}<th className="num">Outstanding</th></tr></thead><tbody>
        {partyAgeing(d.rec).map((p) => <tr key={p.client_id}><td>{p.client_name}</td>{(merge ? MERGED : SPLIT).map((b) => <td key={b} className="num">{p.buckets[b] ? <Link href={keep({ view: 'collections', client: p.client_id, bucket: b })}>{formatInr(p.buckets[b])}</Link> : '—'}</td>)}<td className="num"><Link href={keep({ view: 'collections', client: p.client_id, bucket: undefined })}>{formatInr(p.total)}</Link></td></tr>)}
        {!d.rec.length && <tr><td colSpan={9} className="muted">No outstanding submitted invoices.</td></tr>}</tbody></table>
      <h4>Invoices {sp.bucket ? `· ${AGE_LABEL[sp.bucket]}` : ''}{sp.client ? ' · one party' : ''} ({recRows.length}) {(sp.bucket || sp.client) && <Link href={keep({ view: 'collections', client: undefined, bucket: undefined })}>Show all</Link>}</h4>
      <table><thead><tr><th>Invoice</th><th>Party</th><th>Due</th><th className="num">Days past due</th><th className="num">Outstanding</th><th>Status</th><th>Follow-up</th></tr></thead><tbody>
        {recRows.map((r) => <tr key={r.invoice_id}><td><Link href={`/invoices/${r.invoice_id}`}>{r.invoice_no}</Link></td><td>{r.client_name}</td><td>{r.due_date ?? '—'}</td><td className="num">{r.days_past_due ?? '—'}</td><td className="num">{formatInr(r.outstanding)}</td>
          <td>{r.short_payment ? <Pill tone="warn">Short payment: {formatInr(BigInt(r.bank) + BigInt(r.tds))} received, TDS {formatInr(r.tds)}</Pill> : <Pill>{AGE_LABEL[r.bucket]}</Pill>}</td><td>{r.last_follow_up ?? '—'}{r.next_action && <div className="muted">Next: {r.next_action}</div>}</td></tr>)}
        {!recRows.length && <tr><td colSpan={7} className="muted">No invoices in this selection.</td></tr>}</tbody></table></Panel>}
  </>);
}
