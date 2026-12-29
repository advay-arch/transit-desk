import Link from 'next/link';
import { run } from '@/lib/server';
import { MASTERS } from '@/lib/masters/registry';
import { canWrite, listRecords } from '@/lib/masters/service';
import { clientsWithoutCurrentRate } from '@/lib/rates';
import { PageHead, Panel, Pill } from '@/components/ui';

// Masters grouped by the work they support, in load order. `flag` names the filtered list that holds what needs attention.
const GROUPS: { title: string; sub: string; items: { entity: string; needs: string; flag?: { filter: string; label: string } }[] }[] = [
  { title: 'Indent entry', sub: 'What a requisition needs before an Operations Executive can start it. The Indent Requisition remains the start of daily operations.', items: [
    { entity: 'client', needs: 'Billing, credit days, POD format, default advance, charge policy, required trip fields' }, { entity: 'place', needs: 'State and origin/destination direction' },
    { entity: 'rate_line', needs: 'Lives on each client: from/to, vehicle/vendor scope, trip dates; approval by a second person', flag: { filter: 'rate_pending', label: 'awaiting approval' } }] },
  { title: 'Placement and advances', sub: 'What must be true of a vendor, vehicle, driver and pump before a trip is placed and an advance paid.', items: [
    { entity: 'vendor', needs: 'Supplier code, GST, KYC, placement approval; bank details by Finance', flag: { filter: 'placement_pending', label: 'awaiting placement approval' } },
    { entity: 'vehicle', needs: 'Primary vendor, documents with valid dates', flag: { filter: 'docs_expiring', label: 'documents expiring' } }, { entity: 'truck_type', needs: 'The list vehicles pick their truck type from' }, { entity: 'business_type', needs: 'Business types a rate can be set for (NA applies to all)' }, { entity: 'business_sub_type', needs: 'Business sub types a rate can be set for (NA applies to all)' }, { entity: 'driver', needs: 'Vendor where assigned' }, { entity: 'petrol_pump', needs: 'Dated discount per litre' }] },
];
export default async function MastersHome() {
  const d = await run(async (db, a) => {
    const cards = new Map<string, { n: number; write: boolean; flagged: number }>();
    for (const g of GROUPS) for (const i of g.items) cards.set(i.entity, { n: (await listRecords(db, a, i.entity, { limit: 1 })).total, write: canWrite(a, i.entity), flagged: i.flag ? (await listRecords(db, a, i.entity, { filter: i.flag.filter, limit: 1 })).total : 0 });
    return { cards, noRate: (await clientsWithoutCurrentRate(db, a)).length };
  });
  return (<><PageHead title="Masters" desc="Set up in this order: parents first, then what depends on them. Each card shows how many records it opens." />
    {GROUPS.map((g) => <Panel key={g.title} title={g.title} sub={g.sub}>
      <ul className="workcards">{g.items.map((i) => { const c = d.cards.get(i.entity)!; return <li key={i.entity}><Link href={`/masters/${i.entity}`} className="workcard"><strong>{c.n}</strong><span>{MASTERS[i.entity].plural}{c.n === 0 && <> <Pill tone="warn">none yet</Pill></>}</span><span className="go">{c.write ? 'Create and edit' : 'View only'} →</span></Link></li>; })}</ul>
      <div className="scrollx"><table className="stacked"><thead><tr><th>Master</th><th>Needs</th><th>Needs attention</th><th>Bulk entry</th></tr></thead><tbody>
        {g.items.map((i) => { const c = d.cards.get(i.entity)!; return <tr key={i.entity}><td data-label="Master"><Link href={`/masters/${i.entity}`}>{MASTERS[i.entity].plural}</Link></td><td data-label="Needs">{i.needs}</td>
          <td data-label="Needs attention">{i.flag ? (c.flagged > 0 ? <Link href={`/masters/${i.entity}?filter=${i.flag.filter}`}>{c.flagged} {i.flag.label}</Link> : <span className="muted">none {i.flag.label}</span>) : i.entity === 'client' ? (d.noRate > 0 ? <Link href="/masters/client">{d.noRate} without a current rate</Link> : <span className="muted">every client has a rate</span>) : '—'}</td>
          <td data-label="Bulk entry">{c.write ? <Link href={`/imports?master=${i.entity}`}>Import CSV</Link> : <span className="muted">—</span>}</td></tr>; })}</tbody></table></div></Panel>)}
    <Panel title="Daily and historical records"><p>Diesel rates: <Link href="/fuel">Diesel Master</Link>. Staff access: <Link href="/admin/access">People & access</Link>. Bulk loading and what CSV covers: <Link href="/imports">Import</Link>. Daily indents can be uploaded from <Link href="/trips">Trips</Link>.</p></Panel></>);
}
