import Link from 'next/link';
import { run } from '@/lib/server';
import { listAllocations, WORK_LABEL, WORK_TARGETS } from '@/lib/work';
import { can, isAdmin, loadActor, ROLE_LABEL, type Role } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { allocateAction, editDecideAction, editRequestAction } from '@/app/actions';
import { formatIst } from '@/lib/time';
import { PageHead, Panel, Pill } from '@/components/ui';
import { workRecords } from '@/lib/work-records';
import { Pager, pageOf } from '@/components/Pager';

export default async function Work({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await run(async (db, a) => {
    const people: { id: string; name: string; role: Role }[] = [];
    for (const e of (await db.query('select id, full_name name from employees order by 2')).rows) { const who = await loadActor(db, e.id).catch(() => null); if (who?.status === 'active') people.push({ ...e, role: who.role }); }
    return { rows: await listAllocations(db, a), assign: can(a, 'work.assign'), decide: can(a, 'editrequest.decide'), request: can(a, 'editrequest.create'), me: isAdmin(a) ? '' : a.employeeId, people, records: await workRecords(db, a),
      reqs: (await db.query(`select r.*, e.full_name requester from edit_requests r join employees e on e.id=r.requested_by order by r.requested_at desc`)).rows };
  });
  const byKey = new Map(Object.values(d.records).flat().map((r) => [r.key, r]));
  const hrefOf = (type: string, id: string) => byKey.get(`${type}:${id}`)?.href;
  const record = (type: string, id: string) => { const r = byKey.get(`${type}:${id}`); return r ? <Link href={r.href}>{r.label}</Link> : <span className="muted">{type.replace('_', ' ')} (no longer listed)</span>; };
  const person = d.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({ROLE_LABEL[p.role]})</option>);
  const group = (label: string, type: keyof typeof d.records, prefix = '') => d.records[type].length > 0 && <optgroup key={label} label={label}>{d.records[type].map((r) => <option key={r.key} value={prefix + r.key}>{r.label}</option>)}</optgroup>;
  const tone = (s: string) => s === 'approved' ? 'good' : s === 'rejected' ? 'bad' : 'warn';
  const pg = pageOf(d.rows, sp.page);
  const reqs = pageOf(d.reqs, sp.pr);
  return (<><PageHead title="Work allocation and overrides" desc="Give a task to one person and name who approves it. Your own tasks and approvals appear here." />
    {d.assign && <Panel title="Give someone a task" sub="Pick the job and the record it is about, then who does it and who checks it. They must be two different people.">
      <ActionForm action={allocateAction} label="Allocate" className="form" primary><div className="grid2">
        <label className="f">Task<select name="task" required defaultValue=""><option value="" disabled>Select…</option>{Object.entries(WORK_TARGETS).map(([item, type]) => group(WORK_LABEL[item], type, `${item}|`))}</select></label>
        <label className="f">Done by<select name="assignee_id" required defaultValue=""><option value="" disabled>Select…</option>{person}</select></label>
        <label className="f">Approved by<select name="approver_id" required defaultValue=""><option value="" disabled>Select…</option>{person}</select></label></div></ActionForm></Panel>}
    <Panel title="Tasks" sub={d.assign ? undefined : 'Only someone with “allocate work” switched on can add tasks.'}>
      <table className="stacked cardrows"><thead><tr><th>Task</th><th>Record</th><th>Done by</th><th>Approved by</th><th>Status</th><th>Created</th></tr></thead><tbody>
        {pg.rows.map((r) => <tr key={r.id}><td data-label="Task">{WORK_LABEL[r.item_type] ?? r.item_type}</td><td data-label="Record">{record(r.subject_type, r.subject_id)}</td><td data-label="Done by">{r.assignee_name}</td><td data-label="Approved by">{r.approver_name}</td><td data-label="Status"><Pill tone={r.status === 'open' ? 'warn' : 'good'}>{r.status}</Pill></td><td data-label="Created">{formatIst(r.created_at)}</td></tr>)}
        {!d.rows.length && <tr><td colSpan={6} className="muted">No tasks yet.</td></tr>}</tbody></table><Pager of={pg} path="/admin/work-allocation" sp={sp} /></Panel>
    {d.request && <Panel title="Ask to change a locked record" sub="A different person approves or rejects. An approval opens that record to you for one saved change, until the end of the day.">
      <ActionForm action={editRequestAction} label="Request edit" className="form" primary><div className="grid2">
        <label className="f">Record<select name="target" required defaultValue=""><option value="" disabled>Select…</option>{group('Vehicles', 'vehicle')}{group('Drivers', 'driver')}{group('Clients', 'client')}{group('Vendors', 'vendor')}{group('Trips', 'trip')}</select></label>
        <label className="f">Reason<input name="reason" required maxLength={300} /></label></div></ActionForm></Panel>}
    <Panel title="Edit requests"><table className="stacked cardrows"><thead><tr><th>Record</th><th>Asked by</th><th>Reason</th><th>Decision</th><th>Action</th></tr></thead><tbody>
      {reqs.rows.map((r) => <tr key={r.id}><td data-label="Record">{record(r.target_type, r.target_id)}</td><td data-label="Asked by">{r.requester}</td><td data-label="Reason">{r.reason}</td>
        <td data-label="Decision"><Pill tone={tone(r.decision)}>{r.decision}</Pill>{r.expires_at && <div className="muted">until {formatIst(r.expires_at)}</div>}{r.decision_reason && <div className="muted">{r.decision_reason}</div>}</td>
        <td data-label="Action">{r.consumed_at ? <span className="muted">Change saved {formatIst(r.consumed_at)}</span> : r.decision === 'approved' && r.requested_by === d.me && new Date(r.expires_at) > new Date() && hrefOf(r.target_type, r.target_id) ? <Link className="btn sm" href={hrefOf(r.target_type, r.target_id)!}>Open and edit</Link> : null}{r.decision === 'pending' && d.decide && r.requested_by !== d.me && <><ActionForm action={editDecideAction.bind(null, r.id, 'approved')} label="Approve" /><ActionForm action={editDecideAction.bind(null, r.id, 'rejected')} label="Reject" danger><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></ActionForm></>}</td></tr>)}
      {!d.reqs.length && <tr><td colSpan={5} className="muted">No edit requests.</td></tr>}</tbody></table><Pager of={reqs} path="/admin/work-allocation" sp={sp} param="pr" /></Panel></>);
}
