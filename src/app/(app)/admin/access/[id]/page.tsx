import { Must } from '@/components/Must';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { EmployeeForm } from '@/components/EmployeeForm';
import { ActionForm } from '@/components/MasterForm';
import { saveEmployee, setAccessAction, deleteEmployeeAction, cancelScheduledAction } from '@/app/actions';
import { getEmployee, upcoming } from '@/lib/employees';
import { formatIst } from '@/lib/time';
import { ROLE_LABEL } from '@/lib/access';
import Link from 'next/link';
import { Pill } from '@/components/ui';
import { reportingTree } from '@/lib/access-admin';
import { reportingManagerAction } from '@/app/actions-p2';

export default async function EditEmployee({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params; const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => ({ ...(await getEmployee(db, a, id)), clients: (await db.query(`select id, name from clients where status='active' order by name`)).rows,
    mgrs: (await db.query('select r.manager_id id, m.full_name name from reporting_managers r join employees m on m.id=r.manager_id where r.employee_id=$1 order by m.full_name', [id])).rows as { id: string; name: string }[],
    people: (await reportingTree(db)).people.filter((p) => p.id !== id) }));
  if (!d) notFound();
  const v = { ...d.employee, ...(d.access ?? {}) }; const role = d.access?.role; const next = upcoming(d.history); const on = d.access?.status === 'active';
  return (<><div className="heading"><h2>{d.employee.full_name}</h2><Link className="btn secondary sm" href="/admin/access-control">Access Control Levels</Link></div>{sp.saved && <div className="ok" role="status">Saved.</div>}
    
    {next.length > 0 && <section className="card upcoming" aria-label="Upcoming changes"><h3>Upcoming changes</h3>
      <ul className="rows">{next.map((h) => <li key={h.seq}><div><strong>{formatIst(h.effective_from)}</strong><span className="muted">{ROLE_LABEL[h.role as keyof typeof ROLE_LABEL]} · {h.status === 'active' ? 'access on' : 'access off'}{h.reason ? ` · ${h.reason}` : ''}</span></div>
        <ActionForm action={cancelScheduledAction.bind(null, id, h.seq)} label="Cancel change" danger /></li>)}</ul></section>}
    <EmployeeForm action={saveEmployee.bind(null, id)} values={v} clients={d.clients} existing />
    {role && <div className="card" id="reports-to"><h3 style={{ marginTop: 0 }}>Reports to</h3>
      <p className="muted">{d.mgrs.length ? '' : 'No reporting manager yet'}</p>
      <ul className="plainlist">{d.mgrs.map((m) => <li key={m.id}>{m.name} <ActionForm action={reportingManagerAction.bind(null, false)} label="Remove" danger><input type="hidden" name="employee_id" value={id} /><input type="hidden" name="manager_id" value={m.id} /></ActionForm></li>)}</ul>
      <ActionForm action={reportingManagerAction.bind(null, true)} label="Add"><input type="hidden" name="employee_id" value={id} /><label className="f"><Must>Reports to</Must><select name="manager_id" required defaultValue=""><option value="" disabled>Select…</option>{d.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({ROLE_LABEL[p.role]})</option>)}</select></label></ActionForm></div>}
    <section className="card" aria-label="Sign-in"><h3 style={{ marginTop: 0 }}>Sign-in <Pill tone={on ? 'good' : 'bad'}>{on ? 'Access on' : 'Access off'}</Pill></h3>
      
      <ul className="rows">
        {on && <li><div><strong>Emailed code</strong><span className="muted">A one-time code sent to {d.employee.work_email}.</span></div></li>}
      </ul>
      <div className="actions danger-zone">{role && (on ? <ActionForm action={setAccessAction.bind(null, id, false)} label="Remove access" danger /> : <ActionForm action={setAccessAction.bind(null, id, true)} label="Restore access" />)}
        <ActionForm action={deleteEmployeeAction.bind(null, id)} label="Delete person" danger><label className="chk"><input type="checkbox" required /> Yes, delete</label></ActionForm></div></section>
    <details className="fsec"><summary>Access history<span className="count">{d.history.length}</span></summary>
<div className="scrollx"><table className="stacked cardrows"><thead><tr><th>#</th><th>Effective (IST)</th><th>Role</th><th>Status</th><th>Reason</th></tr></thead><tbody>
      {d.history.map((h) => <tr key={h.id}><td data-label="#">{h.seq}</td><td data-label="Effective">{formatIst(h.effective_from)}</td><td data-label="Role">{ROLE_LABEL[h.role as keyof typeof ROLE_LABEL]}</td><td data-label="Status">{h.status}</td><td data-label="Reason">{h.reason ?? ''}</td></tr>)}</tbody></table></div></details></>);
}
