import Link from 'next/link';
import { notFound } from 'next/navigation';
import { run } from '@/lib/server';
import { MASTERS, IMPORT_ORDER } from '@/lib/masters/registry';
import { listRecords, WORK_FILTERS } from '@/lib/masters/service';
import { canWrite } from '@/lib/masters/service';
import { cell, refNames } from '@/lib/display';
import { clientsWithoutCurrentRate } from '@/lib/rates';
import { listBanksMasked } from '@/lib/masters/vendor';
import { PageHead } from '@/components/ui';

const MASTER_HELP: Record<string, string> = {
  client: 'The companies you carry goods for. Add the client first; their rates, routes and billing rules hang from it.',
  rate_line: 'What each client is charged for a route. A new rate must be approved by a second Finance person before it prices any trip.',
  place: 'Towns and cities used as trip start and end points. Add places before routes.',
  route: 'A start and end place with the days a delivery should take. The days become the delivery deadline for the trip.',
  petrol_pump: 'Fuel stations vendors are paid at, with the discount agreed at each.',
  vendor: 'Transporters who supply the trucks. Approve a vendor for placement before giving them a trip.',
  vehicle: 'Trucks you can put on a trip. Keep insurance, permit and fitness dates current; expiring ones show on the Dashboard.',
  driver: 'Drivers who can be put on a trip, with their phone number.',
};
export default async function MasterList({ params, searchParams }: { params: Promise<{ entity: string }>; searchParams: Promise<Record<string, string>> }) {
  const { entity } = await params; const sp = await searchParams;
  const def = MASTERS[entity];
  if (!def || entity === 'vendor_bank') notFound();
  const status = (['active', 'archived', 'all'].includes(sp.status) ? sp.status : 'active') as 'active' | 'archived' | 'all';
  const data = await run(async (db, actor) => {
    const { rows, total } = await listRecords(db, actor, entity, { filter: sp.filter, q: sp.q, status, offset: Number(sp.offset) || 0, limit: 50 });
    const names = await refNames(db, def, rows);
    const noRate = entity === 'client' ? new Set((await clientsWithoutCurrentRate(db, actor)).map((c) => c.id)) : new Set<string>();
    void listBanksMasked;
    return { rows, total, names, noRate, canWrite: canWrite(actor, entity) };
  });
  const cols = def.fields.filter((f) => f.list);
  return (<>
    <PageHead title={def.plural} desc={MASTER_HELP[entity] ?? `The list of ${def.plural.toLowerCase()}. Search, open one to edit, or add a new one.`} />
    {sp.filter && WORK_FILTERS[sp.filter]?.entity === entity && <div className="card">Showing: {WORK_FILTERS[sp.filter].label}. <Link href={`/masters/${entity}`}>Clear</Link></div>}
    <form className="toolbar" action="">
      {sp.filter && <input type="hidden" name="filter" value={sp.filter} />}<input name="q" defaultValue={sp.q ?? ''} placeholder="Search by name" aria-label="Search" />
      <select name="status" defaultValue={status} aria-label="Status"><option value="active">Active</option><option value="archived">Archived</option><option value="all">All</option></select>
      <button className="secondary">Search</button><a href={`/api/masters/${entity}/export?${new URLSearchParams({ q: sp.q ?? '', status, filter: sp.filter ?? '' }).toString()}`}>Export CSV</a>
      {data.canWrite && IMPORT_ORDER.includes(entity) && <Link href={`/imports?master=${entity}`}>Import CSV</Link>}
      {data.canWrite ? <Link href={`/masters/${entity}/new`}><button type="button">New {def.label.toLowerCase()}</button></Link> : <span className="muted">View only — your role cannot create or edit {def.plural.toLowerCase()}</span>}
    </form>
    {data.rows.length === 0 ? <div className="card muted">No {def.plural.toLowerCase()} found.</div> :
      <table><thead><tr>{cols.map((f) => <th key={f.key}>{f.label}</th>)}<th>Status</th><th>Rev</th></tr></thead><tbody>
        {data.rows.map((r) => <tr key={r.id}>
          {cols.map((f, i) => <td key={f.key}>{i === 0 ? <Link href={`/masters/${entity}/${r.id}?back=${encodeURIComponent(`/masters/${entity}?${new URLSearchParams(Object.entries(sp).filter(([k]) => ['q', 'status', 'offset', 'filter'].includes(k))).toString()}`)}`}>{cell(f, r, data.names)}</Link> : cell(f, r, data.names)}
            {i === 0 && entity === 'client' && data.noRate.has(r.id) && <> <span className="badge warn">No current rate</span></>}</td>)}
          <td><span className={`badge ${r.status === 'archived' ? 'bad' : 'good'}`}>{r.status}</span></td><td>{r.revision}</td></tr>)}
      </tbody></table>}
    <p className="muted">{data.total} record(s)</p></>);
}
