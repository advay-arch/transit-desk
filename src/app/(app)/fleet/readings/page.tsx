import { Must } from '@/components/Must';
import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { listReadings } from '@/lib/readings';
import { ActionForm } from '@/components/MasterForm';
import { readingAction, readingCorrectAction } from '@/app/actions-p2';
import { formatIst, istDate } from '@/lib/time';
import { Pager, pageOf } from '@/components/Pager';

export default async function Readings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => ({
    rows: await listReadings(db, a, { vehicleId: sp.vehicle || undefined, from: sp.from || undefined, to: sp.to || undefined, history: sp.history === '1' }),
    vehicles: (await db.query(`select id, number from vehicles where fixed_vehicle and status='active' order by number`)).rows,
    record: can(a, 'reading.record'),
  }));
  if (!d) return <Denied />;
  const pg = pageOf(d.rows, sp.page);
  return (<><PageHead title="Fixed vehicle kms" desc="Opening and closing kilometre readings for fixed vehicles, each with a photo as proof." />
    
    <form className="toolbar" action="/fleet/readings"><select name="vehicle" defaultValue={sp.vehicle ?? ''} aria-label="Vehicle"><option value="">All fixed vehicles</option>{d.vehicles.map((v) => <option key={v.id} value={v.id}>{v.number}</option>)}</select>
      <label>From <input type="date" name="from" defaultValue={sp.from} /></label><label>To <input type="date" name="to" defaultValue={sp.to} /></label>
      <label><input type="checkbox" name="history" value="1" defaultChecked={sp.history === '1'} /> Show corrected history</label><button>Apply</button></form>
    {d.record && <div className="card"><h3 style={{ marginTop: 0 }}>Record a reading</h3>
      <ActionForm action={readingAction} label="Save reading">
        <label className="f"><Must>Vehicle</Must><select name="vehicle_id" required><option value="">Select…</option>{d.vehicles.map((v) => <option key={v.id} value={v.id}>{v.number}</option>)}</select></label>
        <label className="f"><Must>Date</Must><input type="date" name="date" max={istDate(new Date())} required /></label><label className="f"><Must>Opening km</Must><input name="opening_km" inputMode="decimal" size={10} required /></label><label className="f"><Must>Closing km</Must><input name="closing_km" inputMode="decimal" size={10} required /></label>
        <label className="f"><Must>Opening photo</Must><input type="file" name="opening_proof" accept=".pdf,.png,.jpg,.jpeg" required /></label><label className="f"><Must>Closing photo</Must><input type="file" name="closing_proof" accept=".pdf,.png,.jpg,.jpeg" required /></label>
      </ActionForm></div>}
    <div className="scrollx"><table className="cardrows"><thead><tr><th>Date</th><th>Vehicle</th><th>Opening</th><th>Closing</th><th>Km</th><th>Proofs</th><th>Recorded by</th><th>State</th><th></th></tr></thead><tbody>
      {pg.rows.map((r) => <tr key={r.id}><td>{r.reading_date}</td><td>{r.vehicle_number}</td><td>{String(r.opening_km)}</td><td>{String(r.closing_km)}</td><td><strong>{String(r.derived_km)}</strong></td>
        <td><a href={`/api/attachments/${r.opening_proof_id}`}>Opening</a> · <a href={`/api/attachments/${r.closing_proof_id}`}>Closing</a></td><td>{r.recorded_by} <span className="muted">{formatIst(r.created_at)}</span></td>
        <td>{r.status === 'active' ? <span className="badge good">active</span> : <span className="badge">superseded</span>}{r.status === 'active' && r.prev_closing_km !== null && Number(r.opening_km) < Number(r.prev_closing_km) && <div className="err">Opens below the previous closing ({String(r.prev_closing_km)} km). Check the photo</div>}{r.correction_reason && <div className="muted">Correction: {r.correction_reason}</div>}</td>
        <td>{r.status === 'active' && d.record && <details><summary>Correct</summary><ActionForm action={readingCorrectAction.bind(null, r.id)} label="Save correction">
          <Must><input name="opening_km" defaultValue={String(r.opening_km)} aria-label="Opening km" size={8} /></Must><Must><input name="closing_km" defaultValue={String(r.closing_km)} aria-label="Closing km" size={8} /></Must><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must>
          <Must><input type="file" name="opening_proof" aria-label="Opening photo" required /></Must><Must><input type="file" name="closing_proof" aria-label="Closing photo" required /></Must></ActionForm></details>}</td></tr>)}
      {!d.rows.length && <tr><td colSpan={9} className="muted">No readings yet.</td></tr>}</tbody></table></div><Pager of={pg} path="/fleet/readings" sp={sp} />
    <p><Link href="/masters/vehicle">Vehicles →</Link></p></>);
}
