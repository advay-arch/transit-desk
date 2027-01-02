import { Must } from '@/components/Must';
import Link from 'next/link';
import { run } from '@/lib/server';
import { canAskEdit, listAllocations, WORK_LABEL, WORK_TARGETS } from '@/lib/work';
import { can, isAdmin, loadActor, ROLE_LABEL, type Role } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { allocateAction, closeTaskAction, editDecideAction, editRequestAction } from '@/app/actions';
import { formatIst } from '@/lib/time';
import { PageHead, Panel, Pill } from '@/components/ui';
import { Resubmit } from '@/components/Resubmit';
import { againFrom } from '@/lib/again';
import { workRecords } from '@/lib/work-records';
import { Pager, pageOf } from '@/components/Pager';

export default async function Work({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await run(async (db, a) => {
    const people: { id: string; name: string; role: Role }[] = [];
    for (const e of (await db.query('select id, full_name name from employees order by 2')).rows) { const who = await loadActor(db, e.id).catch(() => null); if (who?.status === 'active') people.push({ ...e, role: who.role }); }
    const reqs = (await db.query(`select r.*, e.full_name requester from edit_requests r join employees e on e.id=r.requested_by where $1 or r.requested_by=$2 order by r.requested_at desc`, [can(a, 'editrequest.decide'), a.employeeId])).rows;
    const rows = await listAllocations(db, a);
    const wanted = [...reqs.map((r) => r.target_id as string), ...rows.map((r) => r.subject_id as string), sp.record?.split(':')[1] ?? '', (await againFrom(db, a, sp.again))?.values.target?.split(':')[1] ?? ''].filter((x) => /^[0-9a-f-]{36}$/i.test(x)); // however old, a record already asked about keeps its name
    return { again: await againFrom(db, a, sp.again), reqs, rows, askOps: canAskEdit(a, 'trip'), assign: can(a, 'work.assign'), decide: can(a, 'editrequest.decide'), request: can(a, 'editrequest.create'), me: isAdmin(a) ? '' : a.employeeId, uid: a.employeeId, admin: isAdmin(a), people, records: await workRecords(db, a, wanted) };
  });
  const byKey = new Map(Object.values(d.records).flat().map((r) => [r.key, r]));
  const hrefOf = (type: string, id: string) => byKey.get(`${type}:${id}`)?.href;
  const record = (type: string, id: string) => { const r = byKey.get(`${type}:${id}`); return r ? <Link href={r.href}>{r.label}</Link> : <span className="muted">{type.replace('_', ' ')} (no longer listed)</span>; };
  const person = d.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({ROLE_LABEL[p.role]})</option>);
  const group = (label: string, type: keyof typeof d.records, prefix = '') => d.records[type].length > 0 && <optgroup key={label} label={label}>{d.records[type].map((r) => <option key={r.key} value={prefix + r.key}>{r.label}</option>)}</optgroup>;
  const tone = (s: string) => s === 'approved' ? 'good' : s === 'rejected' ? 'bad' : 'warn';
  const pg = pageOf(d.rows, sp.page);
  const reqs = pageOf([...d.reqs].sort((x, y) => Number(y.decision === 'pending') - Number(x.decision === 'pending')), sp.pr); // waiting ones first
  return (<><PageHead title="Work allocation and overrides" desc="Give a task to one person and name who approves it. Your own tasks and approvals appear here." />
    {d.assign && <Panel title="Give someone a task" sub="Pick the job and the record it is about, then who does it and who checks it. They must be two different people.">
      <ActionForm action={allocateAction} label="Allocate" className="form" primary><div className="grid2">
        <label className="f"><Must>Task</Must><select name="task" required defaultValue=""><option value="" disabled>Select…</option>{Object.entries(WORK_TARGETS).map(([item, type]) => group(WORK_LABEL[item], type, `${item}|`))}</select></label>
        <label className="f"><Must>Done by</Must><select name="assignee_id" required defaultValue=""><option value="" disabled>Select…</option>{person}</select></label>
        <label className="f"><Must>Approved by</Must><select name="approver_id" required defaultValue=""><option value="" disabled>Select…</option>{person}</select></label></div></ActionForm></Panel>}
    <span id="tasks" /><Panel title="Tasks" sub={d.assign ? undefined : 'Only someone with “allocate work” switched on can add tasks.'}>
      <table className="stacked cardrows"><thead><tr><th>Task</th><th>Record</th><th>Done by</th><th>Approved by</th><th>Status</th><th>Created</th><th>Action</th></tr></thead><tbody>
        {pg.rows.map((r) => <tr key={r.id}><td data-label="Task">{WORK_LABEL[r.item_type] ?? r.item_type}</td><td data-label="Record">{record(r.subject_type, r.subject_id)}</td><td data-label="Done by">{r.assignee_name}</td><td data-label="Approved by">{r.approver_name}</td><td data-label="Status"><Pill tone={r.status === 'open' ? 'warn' : 'good'}>{r.status}</Pill></td><td data-label="Created">{formatIst(r.created_at)}</td>
          <td data-label="Action">{r.status === 'open' && <>{(d.admin || r.approver_id === d.uid) && <ActionForm action={closeTaskAction.bind(null, r.id, 'done')} label="Mark done" />}{d.assign && <ActionForm action={closeTaskAction.bind(null, r.id, 'cancelled')} label="Cancel task" danger />}{!d.admin && r.approver_id !== d.uid && !d.assign && <span className="muted">{r.approver_name} marks it done</span>}</>}</td></tr>)}
        {!d.rows.length && <tr><td colSpan={7} className="muted">No tasks yet.</td></tr>}</tbody></table><Pager of={pg} path="/admin/work-allocation" sp={sp} /></Panel>
    <span id="ask" />{d.request && <Panel title="Ask to change a locked record" sub="A different person approves or rejects. An approval opens that record to you for one saved change, until the end of the day.">
      <ActionForm action={editRequestAction} label={d.again ? 'Ask again' : 'Request edit'} className="form" primary><Resubmit again={d.again} kind="edit" /><div className="grid2">
        <label className="f"><Must>Record</Must><select name="target" required defaultValue={byKey.has(sp.record ?? '') ? sp.record : ''}><option value="" disabled>Select…</option>{d.askOps && <>{group('Vehicles', 'vehicle')}{group('Drivers', 'driver')}</>}{group('Clients', 'client')}{group('Vendors', 'vendor')}{d.askOps && group('Trips', 'trip')}</select></label>
        <label className="f"><Must>Reason</Must><input name="reason" required maxLength={300} /></label></div></ActionForm></Panel>}
    <span id="edit-requests" /><Panel title="Edit requests"><table className="stacked cardrows"><thead><tr><th>Record</th><th>Asked by</th><th>Reason</th><th>Decision</th><th>Action</th></tr></thead><tbody>
      {reqs.rows.map((r) => <tr key={r.id}><td data-label="Record">{record(r.target_type, r.target_id)}</td><td data-label="Asked by">{r.requester}</td><td data-label="Reason">{r.reason}</td>
        <td data-label="Decision">{r.decision === 'approved' && !r.consumed_at && new Date(r.expires_at) <= new Date() ? <Pill tone="warn">approval expired, not used</Pill> : <Pill tone={tone(r.decision)}>{r.decision}</Pill>}{r.expires_at && <div className="muted">until {formatIst(r.expires_at)}</div>}{r.decision_reason && <div className="muted">{r.decision_reason}</div>}</td>
        <td data-label="Action">{r.consumed_at ? <span className="muted">Change saved {formatIst(r.consumed_at)}</span> : r.decision === 'approved' && r.requested_by === d.me && new Date(r.expires_at) > new Date() && hrefOf(r.target_type, r.target_id) ? <Link className="btn sm" href={hrefOf(r.target_type, r.target_id)!}>Open and edit</Link> : null}{r.decision === 'pending' && !(d.decide && r.requested_by !== d.me) && <span className="muted">{r.requested_by === d.me ? 'Someone else must decide your request' : 'Waiting for an Operations Head or the Administrator'}</span>}{r.decision === 'pending' && d.decide && r.requested_by !== d.me && <><ActionForm action={editDecideAction.bind(null, r.id, 'approved')} label="Approve" /><ActionForm action={editDecideAction.bind(null, r.id, 'rejected')} label="Reject" danger><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must></ActionForm></>}</td></tr>)}
      {!d.reqs.length && <tr><td colSpan={5} className="muted">No edit requests.</td></tr>}</tbody></table><Pager of={reqs} path="/admin/work-allocation" sp={sp} param="pr" /></Panel></>);
}
