import { run } from '@/lib/server';
import { listAllocations, WORK_ITEMS } from '@/lib/work';
import { can } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { allocateAction, editDecideAction, editRequestAction } from '@/app/actions';
import { formatIst } from '@/lib/time';
import { AccessTabs } from '@/components/AccessTabs';

export default async function Work() {
  const d = await run(async (db, a) => ({
    rows: await listAllocations(db, a), assign: can(a, 'work.assign'), decide: can(a, 'editrequest.decide'), me: a.employeeId,
    people: (await db.query(`select e.id, e.full_name from employees e where exists (select 1 from employee_access_revisions r where r.employee_id=e.id and r.status='active') order by 2`)).rows,
    reqs: (await db.query(`select r.*, e.full_name requester from edit_requests r join employees e on e.id=r.requested_by order by r.requested_at desc limit 50`)).rows }));
  return (<><h2>Work allocation and overrides</h2>{d.assign && <AccessTabs current="work" />}<p className="muted">Individual items are assigned to one employee with a separate approver. Trips, readings, POD and invoices arrive in later phases; the queue and its rules are ready.</p>
    {d.assign ? <div className="card"><h3 style={{ marginTop: 0 }}>Allocate an item</h3><ActionForm action={allocateAction} label="Allocate">
      <select name="item_type" aria-label="Item">{WORK_ITEMS.map((w) => <option key={w}>{w}</option>)}</select><input name="subject_type" placeholder="Record type (e.g. vehicle)" aria-label="Record type" /><input name="subject_id" placeholder="Record id" aria-label="Record id" />
      <select name="assignee_id" aria-label="Assignee">{d.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select><select name="approver_id" aria-label="Approver">{d.people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></ActionForm></div> : <p className="muted">Only Operations Head or Administrator can allocate work.</p>}
    <table><thead><tr><th>Item</th><th>Record</th><th>Assignee</th><th>Approver</th><th>Status</th><th>Created</th></tr></thead><tbody>{d.rows.map((r) => <tr key={r.id}><td>{r.item_type}</td><td>{r.subject_type}:{r.subject_id}</td><td>{r.assignee_name}</td><td>{r.approver_name}</td><td>{r.status}</td><td>{formatIst(r.created_at)}</td></tr>)}</tbody></table>
    <h3>Edit requests</h3><div className="card"><ActionForm action={editRequestAction} label="Request edit"><input name="target_type" placeholder="Record type" aria-label="Record type" /><input name="target_id" placeholder="Record id" aria-label="Record id" /><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></ActionForm></div>
    <table><thead><tr><th>Target</th><th>Requested by</th><th>Reason</th><th>Decision</th><th>Use</th><th></th></tr></thead><tbody>{d.reqs.map((r) => <tr key={r.id}><td>{r.target_type}:{r.target_id}</td><td>{r.requester}</td><td>{r.reason}</td><td>{r.decision}{r.expires_at ? ` · until ${formatIst(r.expires_at)}` : ''}</td><td>{r.consumed_at ? 'used' : r.decision === 'approved' ? 'unused' : ''}</td>
      <td>{r.decision === 'pending' && d.decide && r.requested_by !== d.me ? <><ActionForm action={editDecideAction.bind(null, r.id, 'approved')} label="Approve" /><ActionForm action={editDecideAction.bind(null, r.id, 'rejected')} label="Reject" danger><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm></> : ''}</td></tr>)}</tbody></table></>);
}
