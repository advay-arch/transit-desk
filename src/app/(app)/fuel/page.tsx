import { run } from '@/lib/server';
import { listDiesel } from '@/lib/fuel';
import { can, isAdmin } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { dieselReview, dieselSubmit } from '@/app/actions';
import { formatInr } from '@/lib/money';
import { formatIst } from '@/lib/time';
import { PageHead } from '@/components/ui';

export default async function Fuel({ searchParams }: { searchParams: Promise<{ filter?: string }> }) {
  const { filter } = await searchParams;
  const d = await run(async (db, a) => ({ rows: await listDiesel(db, a), submit: can(a, 'diesel.submit'), review: can(a, 'diesel.review'), me: isAdmin(a) ? '' : a.employeeId,
    names: Object.fromEntries((await db.query('select id, full_name from employees')).rows.map((r) => [r.id, r.full_name])) as Record<string, string> }));
  return (<><PageHead title="Diesel" desc="The diesel price per litre by place and date. Operations submits a price and Finance reviews it before it is used." />
    {filter === 'awaiting_me' && <p className="muted">Showing rates awaiting your review. <a href="/fuel">Show all</a></p>}
    {d.submit ? <div className="card"><h3 style={{ marginTop: 0 }}>Submit a rate</h3><ActionForm action={dieselSubmit} label="Submit for Finance review">
      <input type="date" name="rate_date" aria-label="Date" /><input name="location" placeholder="Location" aria-label="Location" /><input name="state" placeholder="State" aria-label="State" /><input name="rate" placeholder="₹ per litre" aria-label="Rate per litre" size={8} /></ActionForm></div>
      : <p className="muted">Only Operations Manager or Head can submit diesel rates{d.review ? '; you review them' : ''}.</p>}
    <table><thead><tr><th>Date</th><th>Location</th><th>State</th><th>Rate / litre</th><th>Status</th><th>Submitted by</th><th>Reviewed by</th><th>Action</th></tr></thead><tbody>
      {(filter === 'awaiting_me' ? d.rows.filter((r) => r.review_status === 'pending' && r.submitted_by !== d.me) : d.rows).map((r) => <tr key={r.id}><td>{r.rate_date}</td><td>{r.location}</td><td>{r.state}</td><td>{formatInr(r.rate_paise)}</td>
        <td><span className={`badge ${r.review_status === 'approved' ? 'good' : r.review_status === 'rejected' ? 'bad' : 'warn'}`}>{r.review_status}</span>{r.rejection_reason ? ` — ${r.rejection_reason}` : ''}</td>
        <td>{d.names[r.submitted_by]} <span className="muted">{formatIst(r.submitted_at)}</span></td><td>{r.reviewed_by ? d.names[r.reviewed_by] : '—'}</td>
        <td>{r.review_status === 'pending' && d.review && r.submitted_by !== d.me ? <><ActionForm action={dieselReview.bind(null, r.id, 'approved')} label="Approve" /><ActionForm action={dieselReview.bind(null, r.id, 'rejected')} label="Reject" danger><input name="reason" placeholder="Reason" aria-label="Rejection reason" /></ActionForm></> : ''}</td></tr>)}</tbody></table></>);
}
