import Link from 'next/link';
import { run } from '@/lib/server';
import { MASTERS } from '@/lib/masters/registry';
import { canSee, listRecords } from '@/lib/masters/service';
import { listTrips, STATUS_LABEL } from '@/lib/trips';
import { listInvoices } from '@/lib/invoices';
import { can, isLimited } from '@/lib/access';

// Trips by LR, reference, vehicle or client; invoices and vendor F&F by number or party, for those who may see them; masters by name only. Bank numbers, KYC documents and other confidential values are never queried here.
const SEARCHABLE = ['client', 'vendor', 'place', 'driver', 'vehicle', 'petrol_pump'];
export default async function Search({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const q = ((await searchParams).q ?? '').trim();
  const hits = q.length < 2 ? [] : await run(async (db, a) => {
    const out: { href: string; type: string; name: string; sub?: string }[] = !can(a, 'trip.view') ? [] : (await listTrips(db, a, { q, limit: 8 })).rows.map((t) => ({ href: `/trips/${t.id}`, type: 'Trip', name: t.lr_no ?? t.hard_lr_ref ?? 'Draft', sub: `${t.client_name} · ${t.vehicle_number} · ${t.trip_date} · ${STATUS_LABEL[t.status]}` }));
    if (can(a, 'invoice.view')) for (const i of (await listInvoices(db, a, { q })).slice(0, 8)) out.push({ href: `/invoices/${i.id}`, type: 'Invoice', name: i.invoice_no ?? 'Not numbered yet', sub: `${i.client_name} · ${String(i.invoice_date).slice(0, 10)} · ${String(i.status).replace(/_/g, ' ')}` });
    if (can(a, 'settlement.view') && !isLimited(a)) for (const s of (await db.query(`select s.id, s.settlement_no, s.month, s.status, v.name from vendor_settlements s join vendors v on v.id=s.vendor_id where strpos(lower(s.settlement_no), lower($1)) > 0 or strpos(lower(v.name), lower($1)) > 0 order by s.prepared_at desc limit 8`, [q])).rows) out.push({ href: `/settlements/${s.id}`, type: 'Vendor F&F', name: s.settlement_no, sub: `${s.name} · ${s.month} · ${s.status}` });
    for (const e of SEARCHABLE.filter((x) => canSee(a, x))) { const def = MASTERS[e]; const { rows } = await listRecords(db, a, e, { q, limit: 8, status: 'all' }); for (const r of rows) out.push({ href: `/masters/${e}/${r.id}`, type: def.label, name: String(r[def.nameField]) }); }
    return out;
  });
  return (<><h2>Search</h2>
    <form className="toolbar" role="search" action="/search"><input name="q" defaultValue={q} placeholder="LR, invoice, client, vendor, place, driver or vehicle" aria-label="Search trips and records" autoFocus /><button>Search</button></form>
    {q.length < 2 ? <p className="allclear">Type at least two characters of a name or number. Account numbers and documents are not searched.</p>
      : hits.length === 0 ? <p className="allclear">Nothing matches “{q}” within your access.</p>
        : <table className="stacked cardrows"><thead><tr><th>Type</th><th>Name</th><th>Details</th></tr></thead><tbody>{hits.map((h) => <tr key={h.href}><td data-label="Type">{h.type}</td><td data-label="Name"><Link href={h.href}>{h.name}</Link></td><td data-label="Details">{h.sub ?? '—'}</td></tr>)}</tbody></table>}</>);
}
