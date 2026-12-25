import Link from 'next/link';
import { run } from '@/lib/server';
import { MASTERS } from '@/lib/masters/registry';
import { listRecords } from '@/lib/masters/service';

// Searches names only. Bank numbers, KYC documents and other confidential values are never queried here.
const SEARCHABLE = ['client', 'vendor', 'place', 'route', 'driver', 'vehicle', 'petrol_pump'];
export default async function Search({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const q = ((await searchParams).q ?? '').trim();
  const hits = q.length < 2 ? [] : await run(async (db, a) => {
    const out: { entity: string; id: string; name: string }[] = [];
    for (const e of SEARCHABLE) { const def = MASTERS[e]; const { rows } = await listRecords(db, a, e, { q, limit: 8, status: 'all' }); for (const r of rows) out.push({ entity: e, id: r.id, name: String(r[def.nameField]) }); }
    return out;
  });
  return (<><h2>Search</h2>
    {q.length < 2 ? <p className="muted">Type at least two characters of a name or number. Search covers master names only; account numbers and documents are not searchable.</p>
      : hits.length === 0 ? <div className="card muted">Nothing matches “{q}” within your access.</div>
        : <table><thead><tr><th>Master</th><th>Name</th></tr></thead><tbody>{hits.map((h) => <tr key={h.entity + h.id}><td>{MASTERS[h.entity].label}</td><td><Link href={`/masters/${h.entity}/${h.id}`}>{h.name}</Link></td></tr>)}</tbody></table>}</>);
}
