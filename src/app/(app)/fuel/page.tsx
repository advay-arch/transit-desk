import { Must } from '@/components/Must';
import { run } from '@/lib/server';
import { listDiesel, missingPumpRates } from '@/lib/fuel';
import { can, isAdmin } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { dieselReview, dieselSubmit } from '@/app/actions';
import { formatInr } from '@/lib/money';
import { formatIst } from '@/lib/time';
import { StateCity } from '@/components/StateCity';
import { PageHead } from '@/components/ui';
import { Pager, pageOf } from '@/components/Pager';

export default async function Fuel({ searchParams }: { searchParams: Promise<{ filter?: string; page?: string }> }) {
  const sp = await searchParams; const { filter } = sp;
  const d = await run(async (db, a) => ({ rows: await listDiesel(db, a), missing: await missingPumpRates(db, new Date()), submit: can(a, 'diesel.submit'), review: can(a, 'diesel.review'), me: isAdmin(a) ? '' : a.employeeId,
    names: Object.fromEntries((await db.query('select id, full_name from employees')).rows.map((r) => [r.id, r.full_name])) as Record<string, string> }));
  const pg = pageOf(filter === 'awaiting_me' ? d.rows.filter((r) => r.review_status === 'pending' && r.submitted_by !== d.me) : d.rows, sp.page);
  return (<><PageHead title="Diesel" desc="The diesel price per litre by place and date. Operations submits a price and Finance reviews it before it is used." />
    {filter === 'awaiting_me' && <p className="muted">Showing rates awaiting your review. <a href="/fuel">Show all</a></p>}
    {d.missing.length > 0 && <div className="blocker" role="status"><strong>Trips are on hold until today’s price is approved for:</strong> {d.missing.map((m) => `${m.location}, ${m.state}`).join('; ')}.</div>}
    {d.submit ? <div className="card"><h3 style={{ marginTop: 0 }}>Submit a rate</h3><ActionForm action={dieselSubmit} label="Submit for Finance review">
      <label className="f"><Must>Date</Must><input type="date" name="rate_date" aria-label="Date" /></label><StateCity must /><label className="f"><Must>Price (₹ per litre)</Must><input name="rate" placeholder="92.37" inputMode="decimal" aria-label="Rate per litre" size={8} /></label></ActionForm></div>
      : null}
    <div className="scrollx"><table className="stacked cardrows"><thead><tr><th>Date</th><th>Location</th><th>State</th><th>Rate / litre</th><th>Status</th><th>Submitted by</th><th>Reviewed by</th><th>Action</th></tr></thead><tbody>
      {pg.rows.map((r) => <tr key={r.id}><td data-label="Date">{r.rate_date}</td><td data-label="Location">{r.location}</td><td data-label="State">{r.state}</td><td data-label="Rate">{formatInr(r.rate_paise)}</td>
        <td data-label="Status"><span className={`badge ${r.review_status === 'approved' ? 'good' : r.review_status === 'rejected' ? 'bad' : 'warn'}`}>{r.review_status}</span>{r.rejection_reason ? ` — ${r.rejection_reason}` : ''}</td>
        <td data-label="Submitted by">{d.names[r.submitted_by]} <span className="muted">{formatIst(r.submitted_at)}</span></td><td data-label="Reviewed by">{r.reviewed_by ? d.names[r.reviewed_by] : '—'}</td>
        <td data-label="Action">{r.review_status === 'pending' && d.review && r.submitted_by !== d.me ? <><ActionForm action={dieselReview.bind(null, r.id, 'approved')} label="Approve" /><ActionForm action={dieselReview.bind(null, r.id, 'rejected')} label="Reject" danger><Must><input name="reason" placeholder="Reason" aria-label="Rejection reason" /></Must></ActionForm></> : ''}</td></tr>)}
      {!pg.rows.length && <tr><td colSpan={8} className="muted">{d.rows.length ? 'Nothing is waiting for your review.' : 'No diesel prices yet.'}</td></tr>}</tbody></table></div><Pager of={pg} path="/fuel" sp={sp} /></>);
}
