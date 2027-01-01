import { istDate, isValidDate } from '@/lib/time';
const dateOk = (v?: string) => (v && isValidDate(v) ? v : undefined);
import Link from 'next/link';
import { RangeSwitch, FilterChips } from '@/components/List';
import { Flow, PageHead } from '@/components/ui';
import { run } from '@/lib/server';
import { listTrips, nextAction, STATUS_LABEL } from '@/lib/trips';
import { can } from '@/lib/access';
import { formatInr } from '@/lib/money';
import { podRevenueHold, holdMessage, holdsSeen } from '@/lib/podhold';

/** The life of a trip, in order: each arrow counts the trips sitting there. */
const FLOW: [string, string][] = [['todo', 'To complete'], ['requisition_review', 'Requisition review'], ['trip_draft', 'Trip draft'], ['final_review', 'Final review'], ['missing', 'Missing trips'], ['issued', 'LR issued']];
const STAGES = [['', 'All stages'], ...FLOW, ['requisition', 'Requisition (any step)'], ['trip', 'Trip draft / final review']];
const SORTS = [['newest', 'Newest'], ['trip_date', 'Trip date'], ['status', 'Status'], ['client', 'Client'], ['lr', 'LR number']];

export default async function Trips({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const d = await run(async (db, a) => ({
    // same client, search and "mine" as the list, over the full history, so each arrow's count is what clicking it shows
    counts: await (async () => { const out: number[] = []; for (const [stage] of FLOW) out.push((await listTrips(db, a, { stage, q: sp.q, clientId: sp.client || undefined, mine: sp.mine === '1', limit: 1, window: { asOf: istDate(new Date()), history: true } })).total); return out; })(),
    res: await listTrips(db, a, { q: sp.q, status: sp.status || undefined, stage: sp.stage || undefined, clientId: sp.client || undefined, sort: sp.sort, mine: sp.mine === '1', forMe: sp.forme === '1', page, limit: 20, vendorId: sp.vendor || undefined, from: dateOk(sp.from), to: dateOk(sp.to), window: { asOf: istDate(new Date()), history: sp.history === '1' || !!(sp.q || sp.status || sp.stage || sp.client || sp.vendor) } }),
    clients: (await db.query(`select id, name from clients where status='active' ${a.assignedClientIds.length ? 'and id = any($1)' : ''} order by name`, a.assignedClientIds.length ? [a.assignedClientIds] : [])).rows,
    // the rows this person can decide right now get a Review button
    mineToReview: (await Promise.all([...(can(a, 'trip.review') ? ['requisition_submitted', 'trip_submitted'] : []), ...(can(a, 'trip.missing.head') ? ['missing_head_review'] : []), ...(can(a, 'trip.missing.final') ? ['missing_finance_review'] : [])].map((status) => listTrips(db, a, { status, forMe: true, limit: 200 })))).flatMap((r) => r.rows.map((x) => x.id as string)),
    create: can(a, 'trip.create'), fin: can(a, 'trip.financials.view'), actor: a, hold: can(a, 'trip.create') ? await podRevenueHold(db, a.orgId) : null,
    podQueue: can(a, 'report.counts'),
  }));
  const keep = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== 'page') as [string, string][]).toString();
  const back = encodeURIComponent(`/trips${keep ? `?${keep}` : ''}${page > 1 ? `${keep ? '&' : '?'}page=${page}` : ''}`);
  const pages = Math.max(1, Math.ceil(d.res.total / d.res.limit));
  const link = (p: number) => `/trips?${keep}${keep ? '&' : ''}page=${p}`;
  const flowHref = (stage: string) => { const q = new URLSearchParams(Object.entries({ q: sp.q, client: sp.client, mine: sp.mine, sort: sp.sort, stage: sp.stage === stage ? '' : stage }).filter(([, v]) => v) as [string, string][]).toString(); return `/trips${q ? `?${q}` : ''}`; };
  return (<><PageHead title="Trips" desc="Every trip from requisition to issued LR. Filter by status, and click a trip for its delivery, POD and billing." action={d.create ? <><Link href="/imports?master=daily_trips" className="btn secondary">Import daily indents (CSV)</Link> <Link href="/trips/new" className="btn">New requisition</Link></> : undefined} />
    <Flow label="Trip stages" steps={FLOW.map(([k, label], i) => ({ label, n: d.counts[i], href: flowHref(k), on: sp.stage === k, info: k === 'issued' }))} />
    <div className="listbar"><FilterChips clear="/trips" chips={[(dateOk(sp.from) || dateOk(sp.to)) && `Trip date ${dateOk(sp.from) ?? 'start'} to ${dateOk(sp.to) ?? 'today'} (the complete period)`, !!sp.vendor && 'One vendor', sp.forme === '1' && 'Waiting for your decision']} />
      <RangeSwitch path="/trips" full={sp.history === '1'} sp={sp} /></div>
    {holdsSeen(d.hold, d.actor).map((h) => <div key={`${h.kind}-${h.id}`} className="blocker" role="alert">{holdMessage(h, d.actor)} Existing requisitions and trips can still be worked. {d.podQueue && <Link href="/billing?view=pod">Open the POD queue →</Link>}</div>)}
    <form className="toolbar" role="search" action="/trips">{['forme', 'vendor', 'from', 'to', 'history'].map((k) => sp[k] && <input key={k} type="hidden" name={k} value={sp[k]} />)}
      <input name="q" defaultValue={sp.q} placeholder="LR, hard-copy ref, client, vehicle" aria-label="Search trips" />
      <select name="stage" defaultValue={sp.stage ?? ''} aria-label="Stage">{STAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <select name="status" defaultValue={sp.status ?? ''} aria-label="Status"><option value="">Any status</option>{Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <select name="client" defaultValue={sp.client ?? ''} aria-label="Client"><option value="">All clients</option>{d.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <select name="sort" defaultValue={sp.sort ?? 'newest'} aria-label="Sort">{SORTS.map(([v, l]) => <option key={v} value={v}>Sort: {l}</option>)}</select>
      <label><input type="checkbox" name="mine" value="1" defaultChecked={sp.mine === '1'} /> Mine</label>
      <span className="toolend"><button>Apply</button>{(keep) && <Link className="btn secondary" href="/trips">Clear</Link>}</span>
    </form>
    <p className="meta">{d.res.total} trip(s)</p>
    <table className="stacked cardrows" data-nopage><thead><tr><th>LR / ref</th><th>Client</th><th>Vehicle</th><th>Trip date</th><th>Stage</th><th>Next action (owner)</th>{d.fin && <th>Revenue</th>}</tr></thead><tbody>
      {d.res.rows.map((t) => { const n = t.next ?? nextAction(t.status, !!t.lr_no); return (<tr key={t.id}>
        <td data-label="LR"><Link href={`/trips/${t.id}?back=${back}`}>{t.lr_no ?? t.hard_lr_ref ?? 'Draft'}</Link>{t.lr_no && <div className="muted">{t.hard_lr_ref}</div>}</td>
        <td data-label="Client">{t.client_name}</td><td data-label="Vehicle">{t.vehicle_number}</td><td data-label="Trip date">{t.trip_date}</td>
        <td data-label="Stage"><span className={`badge ${t.status === 'issued' ? 'good' : t.status.includes('returned') ? 'bad' : 'warn'}`}>{STATUS_LABEL[t.status]}</span></td>
        <td data-label="Next">{n.label}{n.role && <div className="muted">{n.role}</div>}{d.mineToReview.includes(t.id) && <Link className="btn sm" href={`/trips/${t.id}?back=${back}#decide`} aria-label={`Review ${t.lr_no ?? t.hard_lr_ref ?? 'draft'}`}>Review</Link>}</td>
        {d.fin && <td data-label="Revenue">{t.quote?.components ? formatInr(t.quote.components.revenue) : '—'}</td>}</tr>); })}
      {!d.res.rows.length && <tr><td colSpan={d.fin ? 7 : 6} className="muted">No trips match these filters.</td></tr>}</tbody></table>
    {pages > 1 && <nav className="pager" aria-label="Pages"><span>{(page - 1) * d.res.limit + 1}–{Math.min(page * d.res.limit, d.res.total)} of {d.res.total}</span>
      <span className="btns">{page > 1 ? <Link className="btn secondary sm" href={link(page - 1)}>Previous</Link> : <span aria-disabled className="btn secondary sm">Previous</span>}<b>Page {page} of {pages}</b>
        {page < pages ? <Link className="btn secondary sm" href={link(page + 1)}>Next</Link> : <span aria-disabled className="btn secondary sm">Next</span>}</span></nav>}</>);
}
