import { istDate, isValidDate } from '@/lib/time';
const dateOk = (v?: string) => (v && isValidDate(v) ? v : undefined);
import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { run } from '@/lib/server';
import { listTrips, nextAction, STATUS_LABEL } from '@/lib/trips';
import { can } from '@/lib/access';
import { formatInr } from '@/lib/money';
import { podRevenueHold, holdMessage } from '@/lib/podhold';

const STAGES = [['', 'All stages'], ['requisition', 'Requisition'], ['trip', 'Trip draft / final review'], ['missing', 'Missing trip'], ['issued', 'LR issued']];
const SORTS = [['newest', 'Newest'], ['trip_date', 'Trip date'], ['status', 'Status'], ['client', 'Client'], ['lr', 'LR number']];

export default async function Trips({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const page = Math.max(1, Number(sp.page) || 1);
  const d = await run(async (db, a) => ({
    res: await listTrips(db, a, { q: sp.q, status: sp.status || undefined, stage: sp.stage || undefined, clientId: sp.client || undefined, sort: sp.sort, mine: sp.mine === '1', page, vendorId: sp.vendor || undefined, from: dateOk(sp.from), to: dateOk(sp.to), window: { asOf: istDate(new Date()), history: sp.history === '1' || !!(sp.q || sp.status || sp.stage || sp.client || sp.vendor) } }),
    clients: (await db.query(`select id, name from clients where status='active' ${a.assignedClientIds.length ? 'and id = any($1)' : ''} order by name`, a.assignedClientIds.length ? [a.assignedClientIds] : [])).rows,
    create: can(a, 'trip.create'), fin: can(a, 'trip.financials.view'), actor: a, hold: can(a, 'trip.create') ? await podRevenueHold(db, a.orgId) : null,
    podQueue: can(a, 'report.counts'),
  }));
  const keep = new URLSearchParams(Object.entries(sp).filter(([k, v]) => v && k !== 'page') as [string, string][]).toString();
  const back = encodeURIComponent(`/trips${keep ? `?${keep}` : ''}${page > 1 ? `${keep ? '&' : '?'}page=${page}` : ''}`);
  const pages = Math.max(1, Math.ceil(d.res.total / d.res.limit));
  const link = (p: number) => `/trips?${keep}${keep ? '&' : ''}page=${p}`;
  return (<><PageHead title="Trips" desc="Every trip from requisition to issued LR. Filter by status, and click a trip for its delivery, POD and billing." action={d.create ? <Link href="/imports?master=daily_trips" className="btn secondary">Import daily indents (CSV)</Link> : undefined} />
    {(dateOk(sp.from) || dateOk(sp.to) || sp.vendor) && <p role="note" className="card">Filtered list: {dateOk(sp.from) || dateOk(sp.to) ? <>trip date {dateOk(sp.from) ?? 'start'} to {dateOk(sp.to) ?? 'today'} (the complete period)</> : null}{sp.vendor ? ' · one vendor' : ''}. <Link href="/trips">Clear filters</Link></p>}
    <p className="muted">{sp.history === '1' ? <>Showing the current financial year plus the previous two, and anything unresolved. <Link href="/trips">Back to the latest 15 months</Link></> : <>Showing the latest 15 months and anything unresolved (searching and filtering reach the full online history). <Link href="/trips?history=1">Retrieve History</Link></>}</p>
    {d.hold?.held && <div className="blocker" role="alert"><strong>New trips are on hold.</strong> {holdMessage(d.hold, d.actor)} Existing requisitions and trips can still be worked. {d.podQueue && <Link href="/billing?view=pod">Open the POD queue →</Link>}</div>}
    <form className="toolbar" role="search" action="/trips">
      <input name="q" defaultValue={sp.q} placeholder="LR, hard-copy ref, client, vehicle, route" aria-label="Search trips" />
      <select name="stage" defaultValue={sp.stage ?? ''} aria-label="Stage">{STAGES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <select name="status" defaultValue={sp.status ?? ''} aria-label="Status"><option value="">Any status</option>{Object.entries(STATUS_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <select name="client" defaultValue={sp.client ?? ''} aria-label="Client"><option value="">All clients</option>{d.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <select name="sort" defaultValue={sp.sort ?? 'newest'} aria-label="Sort">{SORTS.map(([v, l]) => <option key={v} value={v}>Sort: {l}</option>)}</select>
      <label><input type="checkbox" name="mine" value="1" defaultChecked={sp.mine === '1'} /> Mine</label>
      <button>Apply</button>{(keep) && <Link href="/trips">Clear</Link>}
      {d.create && <Link href="/trips/new" className="btn">New requisition</Link>}
    </form>
    <p className="muted">{d.res.total} trip(s). Opening one keeps your filters when you come back.</p>
    <table><thead><tr><th>LR / ref</th><th>Client</th><th>Route</th><th>Vehicle</th><th>Trip date</th><th>Stage</th><th>Next action (owner)</th>{d.fin && <th>Revenue</th>}</tr></thead><tbody>
      {d.res.rows.map((t) => { const n = t.next ?? nextAction(t.status, !!t.lr_no); return (<tr key={t.id}>
        <td><Link href={`/trips/${t.id}?back=${back}`}>{t.lr_no ?? t.hard_lr_ref}</Link>{t.lr_no && <div className="muted">{t.hard_lr_ref}</div>}</td>
        <td>{t.client_name}</td><td>{t.route_name}</td><td>{t.vehicle_number}</td><td>{t.trip_date}</td>
        <td><span className={`badge ${t.status === 'issued' ? 'good' : t.status.includes('returned') ? 'bad' : 'warn'}`}>{STATUS_LABEL[t.status]}</span></td>
        <td>{n.label}{n.role && <div className="muted">{n.role}</div>}</td>
        {d.fin && <td>{t.quote?.components ? formatInr(t.quote.components.revenue) : '—'}</td>}</tr>); })}
      {!d.res.rows.length && <tr><td colSpan={8} className="muted">No trips match these filters.</td></tr>}</tbody></table>
    {pages > 1 && <p className="pager">{page > 1 && <Link href={link(page - 1)}>← Previous</Link>} Page {page} of {pages} {page < pages && <Link href={link(page + 1)}>Next →</Link>}</p>}</>);
}
