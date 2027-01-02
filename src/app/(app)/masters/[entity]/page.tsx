import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { run } from '@/lib/server';
import { MASTERS, IMPORT_ORDER } from '@/lib/masters/registry';
import { listRecords, WORK_FILTERS } from '@/lib/masters/service';
import { canAdd, canDelete, canImport, canSee, canWrite, seesPan } from '@/lib/masters/service';
import { cell, refNames } from '@/lib/display';
import { clientsWithoutCurrentRate } from '@/lib/rates';
import { can, clientInScope } from '@/lib/access';
import { PageHead } from '@/components/ui';
import { loadStandardAction } from '@/app/actions';

const MASTER_HELP: Record<string, string> = {
  client: 'The companies you carry goods for. Add the client first; their rates and billing rules live on the same page.',
  rate_line: 'The rate list: what each client is charged per tonne, by business type, vehicle type, origin and destination. A new rate must be approved by a second Finance person before it prices any trip.',
  place: 'Towns and cities used as trip start and end points. Load the standard list once, then add any missing town with New place.',
  truck_type: 'The types a vehicle can be. Vehicles pick from this list, so a type is spelled one way everywhere.',
  petrol_pump: 'Fuel stations vendors are paid at, with the discount agreed at each.',
  vendor: 'Transporters who supply the trucks. A new vendor must be approved before their trucks can take a trip.',
  vehicle: 'Trucks you can put on a trip. Keep insurance, permit and fitness dates current; expiring ones show on the Dashboard.',
  driver: 'Drivers who can be put on a trip, with their phone number.',
};
const CLIENT_TABS = [['/masters/client', 'Clients'], ['/masters/rate_line', 'Rates']]; const DIESEL_TABS = [['/fuel', 'Diesel prices'], ['/masters/petrol_pump', 'Petrol pumps']];
const UNDER_ONE_TAB: Record<string, string[][]> = { client: CLIENT_TABS, rate_line: CLIENT_TABS, petrol_pump: DIESEL_TABS };
export default async function MasterList({ params, searchParams }: { params: Promise<{ entity: string }>; searchParams: Promise<Record<string, string>> }) {
  const { entity } = await params;
  if (entity === 'business_sub_type') redirect('/masters/business_type'); // sub types live on their business type
  const sp = await searchParams;
  const def = MASTERS[entity];
  if (!def || entity === 'vendor_bank' || def.internal) notFound();
  const status = (['active', 'archived', 'all'].includes(sp.status) ? sp.status : 'active') as 'active' | 'archived' | 'all';
  const PAGE = 20; const offset = Math.max(0, Number(sp.offset) || 0);
  const pageHref = (o: number) => `/masters/${entity}?${new URLSearchParams({ ...Object.fromEntries(Object.entries(sp).filter(([k]) => ['q', 'status', 'filter', 'client'].includes(k))), offset: String(o) })}`;
  const data = await run(async (db, actor) => {
    const { rows, total } = await listRecords(db, actor, entity, { filter: sp.filter, q: sp.q, clientId: entity === 'rate_line' ? sp.client : undefined, status, offset, limit: PAGE, byName: true });
    const names = await refNames(db, def, rows);
    const noRate = entity === 'client' ? new Set((await clientsWithoutCurrentRate(db, actor)).map((c) => c.id)) : new Set<string>();
    const clients = entity === 'rate_line' ? (await db.query(`select id, name from clients where status='active' order by name`)).rows.filter((c: any) => clientInScope(actor, c.id)) : [];
    const loose = entity === 'business_type' ? (await db.query('select id, name from business_sub_types where business_type_id is null order by lower(name)')).rows : [];
    const subs: Record<string, string> = entity === 'business_type' ? Object.fromEntries((await db.query(`select business_type_id id, string_agg(name, ', ' order by lower(name)) names from business_sub_types where status='active' and business_type_id is not null group by 1`)).rows.map((r: any) => [r.id, r.names])) : {};
    const queue = entity === 'vendor' && ['placement_pending', 'kyc_open', 'kyc_rejected'].includes(sp.filter);
    const docs = queue && (canWrite(actor, 'vendor') || can(actor, 'vendor.kyc.set'))
      ? (await db.query(`select id, owner_id, original_name from attachments where owner_type='vendor' and owner_id = any($1::uuid[]) and (kind <> 'bank_proof' or $2) and (kind not like 'kyc%' or $3) order by captured_at`, [rows.map((r) => r.id), can(actor, 'vendor.bank.reveal'), seesPan(actor)])).rows : [];
    const canAct = can(actor, sp.filter === 'placement_pending' ? 'vendor.placement.set' : 'vendor.kyc.set');
    return { tabs: (UNDER_ONE_TAB[entity] ?? []).filter(([href]) => canSee(actor, href === '/fuel' ? 'petrol_pump' : href.split('/')[2])), subs, queue, docs, canAct, loose, rows, total, names, noRate, clients, canWrite: canWrite(actor, entity), canAdd: canAdd(actor, entity), canImport: canImport(actor, entity), canDelete: canDelete(actor, entity) };
  });
  const back = encodeURIComponent(`/masters/${entity}?${new URLSearchParams(Object.entries(sp).filter(([k]) => ['q', 'status', 'offset', 'filter', 'client'].includes(k))).toString()}`);
  const listed = def.fields.filter((f) => f.list);
  const of = (key: string) => (r: Record<string, any>) => cell(def.fields.find((f) => f.key === key)!, r, data.names);
  // A rate has too many columns for one screen, so related ones share a cell.
  const cols: { label: string; show: (r: Record<string, any>) => React.ReactNode }[] = entity !== 'rate_line'
    ? [...listed.map((f) => ({ label: f.label, show: of(f.key) })), ...(entity === 'business_type' ? [{ label: 'Sub type', show: (r: Record<string, any>) => data.subs[r.id] ?? '—' }] : [])]
    : [{ label: 'Rate', show: of('line_ref') }, { label: 'Client', show: of('client_id') },
      { label: 'Applies to', show: (r) => [r.business_type, r.business_sub_type, r.vehicle_type].filter(Boolean).join(' · ') || 'All types' },
      { label: 'Route', show: (r) => `${r.origin_place_id ? of('origin_place_id')(r) : 'Any'} → ${r.destination_place_id ? of('destination_place_id')(r) : 'Any'}` },
      { label: 'Revenue', show: (r) => [r.customer_rate_per_tonne_paise != null && `${of('customer_rate_per_tonne_paise')(r)} / tonne`, r.revenue_paise != null && `${of('revenue_paise')(r)} / trip`].filter(Boolean).join(' · ') || '—' },
      { label: 'Vendor', show: of('vendor_id') }, { label: 'Model', show: of('business_model') }, { label: 'From', show: of('applicable_from') }];
  return (<>
    <PageHead title={def.plural} desc={MASTER_HELP[entity] ?? `The list of ${def.plural.toLowerCase()}. Search, open one to edit, or add a new one.`} />
    {UNDER_ONE_TAB[entity] && data.tabs.length > 1 && <div className="tabs">{data.tabs.map(([href, label]) => <Link key={href} href={href} aria-current={href === `/masters/${entity}` ? 'page' : undefined}>{label}</Link>)}</div>}
    {sp.loaded && <div className="card" role="status">Added {Number(sp.loaded)} new, {Number(sp.already) || 0} already on the list.</div>}
    {sp.filter && WORK_FILTERS[sp.filter]?.entity === entity && <div className="card">Showing: {WORK_FILTERS[sp.filter].label}. <Link href={`/masters/${entity}`}>Clear</Link> · <Link href="/approvals">← Back to Approvals</Link></div>}
    {data.canAdd && (entity === 'place' || entity === 'truck_type') && <form action={loadStandardAction.bind(null, entity)} className="toolbar"><button className="secondary">Load standard {def.plural.toLowerCase()}</button></form>}
    <form className="toolbar" action="">
      {sp.filter && <input type="hidden" name="filter" value={sp.filter} />}<input name="q" defaultValue={sp.q ?? ''} placeholder="Search by name" aria-label="Search" />
      {entity === 'rate_line' && <select name="client" defaultValue={sp.client ?? ''} aria-label="Client"><option value="">All clients</option>{data.clients.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>}
      <select name="status" defaultValue={status} aria-label="Status"><option value="active">Active</option><option value="archived">Blocked</option><option value="all">All</option></select>
      <button className="secondary">Search</button><span className="toolend"><a className="btn secondary" href={`/api/masters/${entity}/export?${new URLSearchParams({ q: sp.q ?? '', status, filter: sp.filter ?? '', client: sp.client ?? '' }).toString()}`}>Export CSV</a>
      {data.canImport && IMPORT_ORDER.includes(entity) && <Link className="btn secondary" href={`/imports?master=${entity}`}>Import CSV</Link>}
      {data.canAdd ? <Link className="btn" href={`/masters/${entity}/new`}>New {def.label.toLowerCase()}</Link> : !data.canWrite && <span className="badge">View only</span>}</span>
    </form>
    {data.loose.length > 0 && <div className="card">Sub types with no business type yet (open one to choose it):<p className="rowbtns">{data.loose.map((t: any) => <Link key={t.id} className="btn secondary sm" href={`/masters/business_sub_type/${t.id}`}>{t.name}</Link>)}</p></div>}
    {data.rows.length === 0 ? <div className="card muted">No {def.plural.toLowerCase()} found.</div> :
      <div className="scrollx"><table data-nopage className="stacked cardrows"><thead><tr>{cols.map((c) => <th key={c.label}>{c.label}</th>)}<th>Status</th>{data.queue && <th>What to do</th>}{(data.canWrite || data.canDelete) && <th>Change</th>}</tr></thead><tbody>
        {data.rows.map((r) => { const href = `/masters/${entity}/${r.id}`; return (<tr key={r.id}>
          {cols.map((c, i) => <td key={c.label} data-label={c.label}>{i === 0 ? <Link href={`${href}?back=${back}`}>{c.show(r)}</Link> : c.show(r)}
            {i === 0 && entity === 'client' && data.noRate.has(r.id) && <> <span className="badge warn">No current rate</span></>}</td>)}
          <td data-label="Status"><span className={`badge ${r.status === 'archived' ? 'bad' : 'good'}`}>{r.status === 'archived' ? 'blocked' : r.status}</span></td>
          {data.queue && <td data-label="What to do">{sp.filter === 'placement_pending'
            ? (r.kyc_status !== 'verified' ? <Link className="btn secondary sm" href={`${href}#kyc`}>Verify KYC first</Link> : data.canAct ? <Link className="btn sm" href={href}>Review and approve</Link> : 'Ask an Operations Head, Finance Head or the Administrator to approve')
            : sp.filter === 'kyc_rejected' ? <Link className="btn sm" href={`${href}#kyc`}>Upload a corrected document</Link>
              : <Link className="btn sm" href={`${href}#kyc`}>{!data.canAct ? 'Open (Finance verifies)' : data.docs.some((d: any) => d.owner_id === r.id) ? 'Check and verify KYC' : 'Upload document, then verify'}</Link>}
            <div className="muted">{data.docs.filter((d: any) => d.owner_id === r.id).map((d: any) => <span key={d.id}><a href={`/api/attachments/${d.id}`}>{d.original_name}</a> </span>)}</div></td>}
          {(data.canWrite || data.canDelete) && <td data-label="Change"><span className="rowbtns">{data.canWrite && <Link className="btn secondary sm" href={`${href}?back=${back}`}>Edit</Link>}{data.canDelete && <Link className="btn danger sm" href={`${href}?back=${back}#remove`}>Delete</Link>}</span></td>}</tr>); })}
      </tbody></table></div>}
    <nav className="pager" aria-label="Pages"><span>{data.total > PAGE ? `${offset + 1}–${Math.min(offset + PAGE, data.total)} of ${data.total} records` : `${data.total} record(s)`}</span>
      {data.total > PAGE && <span className="btns">{offset > 0 ? <Link className="btn secondary sm" href={pageHref(Math.max(0, offset - PAGE))}>Previous</Link> : <span aria-disabled className="btn secondary sm">Previous</span>}<b>Page {Math.floor(offset / PAGE) + 1} of {Math.ceil(data.total / PAGE)}</b>
        {offset + PAGE < data.total ? <Link className="btn secondary sm" href={pageHref(offset + PAGE)}>Next</Link> : <span aria-disabled className="btn secondary sm">Next</span>}</span>}</nav></>);
}
