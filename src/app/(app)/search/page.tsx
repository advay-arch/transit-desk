import Link from 'next/link';
import { run } from '@/lib/server';
import { MASTERS } from '@/lib/masters/registry';
import { listRecords } from '@/lib/masters/service';

// Searches names only. Bank numbers, KYC documents and other confidential values are never queried here.
const SEARCHABLE = ['client', 'vendor', 'place', 'driver', 'vehicle', 'petrol_pump'];
export default async function Search({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const q = ((await searchParams).q ?? '').trim();
  const hits = q.length < 2 ? [] : await run(async (db, a) => {
    const out: { entity: string; id: string; name: string }[] = [];
    for (const e of SEARCHABLE) { const def = MASTERS[e]; const { rows } = await listRecords(db, a, e, { q, limit: 8, status: 'all' }); for (const r of rows) out.push({ entity: e, id: r.id, name: String(r[def.nameField]) }); }
    return out;
  });
  return (<><h2>Search</h2>
    <form className="toolbar" role="search" action="/search"><input name="q" defaultValue={q} placeholder="Client, vendor, place, driver or vehicle" aria-label="Search master records" autoFocus /><button>Search</button></form>
    {q.length < 2 ? <p className="allclear">Type at least two characters of a name or number. Account numbers and documents are not searched.</p>
      : hits.length === 0 ? <p className="allclear">Nothing matches “{q}” within your access.</p>
        : <table className="stacked cardrows"><thead><tr><th>Type</th><th>Name</th></tr></thead><tbody>{hits.map((h) => <tr key={h.entity + h.id}><td data-label="Type">{MASTERS[h.entity].label}</td><td data-label="Name"><Link href={`/masters/${h.entity}/${h.id}`}>{h.name}</Link></td></tr>)}</tbody></table>}</>);
}
