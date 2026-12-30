import Link from 'next/link';
import { formatInr } from '@/lib/money';
import { formatIst } from '@/lib/time';

const NA = 'NA';
/** The client's rates, shown on the client record itself (there is no separate Rate screen to visit). */
export function ClientRates({ clientId, rates, current, today, canWrite, archived, places }: { clientId: string; rates: any[]; current: any; today: string; canWrite: boolean; archived: boolean; places: Record<string, string> }) {
  const now = new Date();
  const live = rates.filter((r) => r.status === 'active' && r.approval_status === 'approved');
  return (<div className="card" id="rates"><h3 style={{ marginTop: 0 }}>Rates</h3>
    <p>{live.length === 0 ? <span className="badge warn">No configured rate</span> : current?.status === 'selected' ? <span className="badge good">Current rate today: {current.rate.line_ref}</span> : <span className="badge warn">No current rate for {today} (unrestricted lookup)</span>}
      {' '}</p>
    {canWrite && !archived && <p><Link href={`/masters/rate_line/new?client=${clientId}`}><button type="button">Add rate</button></Link></p>}
    {rates.length === 0 ? <p className="muted">No rates yet.</p> : <div className="scrollx"><table><thead><tr><th>Rate</th><th>Business type</th><th>Sub type</th><th>Vehicle type</th><th>Origin</th><th>Destination</th><th>Rate / tonne</th><th>Rate / trip</th><th>Applies</th><th>State</th><th>Approval</th><th></th></tr></thead><tbody>
      {rates.map((r) => { const on = new Date(r.activation_at) <= now; return <tr key={r.id}>
        <td data-label="Rate"><Link href={`/masters/rate_line/${r.id}`}>{r.line_ref}</Link></td>
        <td data-label="Business type">{r.business_type ?? NA}</td><td data-label="Sub type">{r.business_sub_type ?? NA}</td><td data-label="Vehicle type">{r.vehicle_type ?? NA}</td>
        <td data-label="Origin">{r.origin_place_id ? places[r.origin_place_id] ?? '?' : NA}</td><td data-label="Destination">{r.destination_place_id ? places[r.destination_place_id] ?? '?' : NA}</td>
        <td data-label="Rate / tonne">{r.customer_rate_per_tonne_paise ? formatInr(r.customer_rate_per_tonne_paise) : NA}</td>
        <td data-label="Rate / trip">{r.revenue_paise ?? (r.billing_basis === 'per_trip' ? r.customer_rate_paise : null) ? formatInr(r.revenue_paise ?? r.customer_rate_paise) : NA}</td>
        <td data-label="Applies">{r.applicable_from} → {r.applicable_to ?? 'open'}<br /><small className="muted">from {formatIst(r.activation_at)}</small></td>
        <td data-label="State"><span className={`badge ${r.status === 'archived' ? 'bad' : on ? 'good' : 'warn'}`}>{r.status === 'archived' ? 'archived' : on ? 'active' : 'scheduled'}</span></td>
        <td data-label="Approval"><span className={`badge ${r.approval_status === 'approved' ? 'good' : r.approval_status === 'rejected' ? 'bad' : 'warn'}`}>{r.approval_status}</span></td>
        <td>{canWrite && <Link href={`/masters/rate_line/${r.id}`}>Edit</Link>}</td></tr>; })}</tbody></table></div>}</div>);
}
