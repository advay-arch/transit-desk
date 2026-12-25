import Link from 'next/link';
import { run } from '@/lib/server';
import { MASTERS } from '@/lib/masters/registry';
import { canWrite } from '@/lib/masters/service';

// Load order from the revamp brief: independent records, dependent records, pricing, then daily records.
const STEPS: { title: string; items: { entity: string; needs: string }[] }[] = [
  { title: '1. Independent records', items: [{ entity: 'client', needs: 'Billing, credit days, accepted POD format, default advance, charge policy, required trip fields' }, { entity: 'place', needs: 'State and origin/destination direction' }, { entity: 'vendor', needs: 'Supplier code, GST, KYC, contacts; placement is approved separately' }, { entity: 'petrol_pump', needs: 'Location and dated discount per litre' }] },
  { title: '2. Dependent records', items: [{ entity: 'route', needs: 'Approved places' }, { entity: 'driver', needs: 'Vendor where assigned' }, { entity: 'vehicle', needs: 'Primary vendor, optional allocating GST vendor, documents' }] },
  { title: '3. Pricing', items: [{ entity: 'rate_line', needs: 'A client; scoped route/vehicle/vendor; trip dates; IST activation' }] },
];
export default async function MastersHome() {
  const d = await run(async (db, a) => {
    const rows = [];
    for (const s of STEPS) for (const i of s.items) rows.push({ ...i, n: Number((await db.query(`select count(*)::int n from ${MASTERS[i.entity].table} where status='active'`)).rows[0].n), write: canWrite(a, i.entity) });
    return rows;
  });
  const by = (e: string) => d.find((r) => r.entity === e)!;
  return (<><h2>Masters — setup order</h2>
    <p className="muted">Load parents before dependants. Daily diesel rates and historical records come after these (Diesel Master; historical data is migrated only once links reconcile).</p>
    {STEPS.map((s) => <div className="card" key={s.title}><h3 style={{ marginTop: 0 }}>{s.title}</h3>
      <table><thead><tr><th>Master</th><th>Needs</th><th>Active</th><th>Your access</th></tr></thead><tbody>
        {s.items.map((i) => { const r = by(i.entity); return <tr key={i.entity}><td><Link href={`/masters/${i.entity}`}>{MASTERS[i.entity].plural}</Link></td><td>{i.needs}</td>
          <td>{r.n === 0 ? <span className="badge warn">none yet</span> : r.n}</td><td>{r.write ? 'Create and edit' : 'View only'}</td></tr>; })}</tbody></table></div>)}
    <div className="card"><h3 style={{ marginTop: 0 }}>4. Daily and historical records</h3><p>Diesel rates: <Link href="/fuel">Diesel Master</Link>. Staff access and assigned clients: <Link href="/admin/access">Staff access</Link>. Bulk loading: <Link href="/imports">Master Import</Link>.</p></div></>);
}
