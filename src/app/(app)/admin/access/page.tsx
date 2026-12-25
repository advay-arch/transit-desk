import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { listEmployees } from '@/lib/employees';
import { ROLE_LABEL } from '@/lib/access';
import { listReportingManagers } from '@/lib/trips';
import { ActionForm } from '@/components/MasterForm';
import { reportingManagerAction } from '@/app/actions-p2';
import { setAccessAction } from '@/app/actions';
import { PageHead } from '@/components/ui';

export default async function People({ searchParams }: { searchParams: Promise<{ q?: string; show?: string }> }) {
  const sp = await searchParams; const q = (sp.q ?? '').trim().toLowerCase();
  const data = await runOrDenied(async (db, a) => ({ rows: await listEmployees(db, a), rm: await listReportingManagers(db) }));
  if (!data) notFound(); // clean 404 like /admin, not an error page
  const { rows, rm } = data;
  const list = rows.filter((e) => (sp.show === 'off' ? e.status !== 'active' : sp.show === 'all' || e.status === 'active' || !e.status) && (!q || `${e.full_name} ${e.work_email} ${e.code}`.toLowerCase().includes(q)));
  const mgrs = rows.filter((e) => e.role === 'operations_manager'); const staff = rows.filter((e) => ['operations_executive', 'operations_head'].includes(e.role ?? ''));
  return (<><PageHead title="People & access" desc="Who can sign in and what they can do. Switching someone off ends their open sessions at once." action={<Link href="/admin/access/new" className="btn">Add person</Link>} />
    <form className="toolbar" role="search"><input name="q" defaultValue={sp.q} placeholder="Search name, email or code" aria-label="Search people" />
      <select name="show" defaultValue={sp.show ?? ''} aria-label="Show"><option value="">Active</option><option value="off">Switched off</option><option value="all">Everyone</option></select><button>Apply</button></form>
    <table><thead><tr><th>Name</th><th>Role</th><th>Access</th><th></th></tr></thead><tbody>
      {list.map((e) => <tr key={e.id}><td><Link href={`/admin/access/${e.id}`}>{e.full_name}</Link><div className="muted">{e.work_email}</div></td>
        <td>{e.role ? ROLE_LABEL[e.role as keyof typeof ROLE_LABEL] : <span className="badge warn">not yet effective</span>}{e.manager_scope_type ? <div className="muted">{e.manager_scope_type}{e.manager_scope_value ? `: ${e.manager_scope_value}` : ''}</div> : null}</td>
        <td><span className={`badge ${e.status === 'active' ? 'good' : 'bad'}`}>{e.status === 'active' ? 'On' : 'Off'}</span>{e.pending_changes > 0 && <span className="badge warn">{e.pending_changes} scheduled</span>}</td>
        <td className="actions-cell"><Link href={`/admin/access/${e.id}`}>Edit</Link>{e.role && e.role !== 'administrator' && (e.status === 'active'
          ? <ActionForm action={setAccessAction.bind(null, e.id, false)} label="Switch off" danger />
          : <ActionForm action={setAccessAction.bind(null, e.id, true)} label="Switch on" />)}</td></tr>)}
      {!list.length && <tr><td colSpan={4} className="muted">No one matches.</td></tr>}</tbody></table>
    <details className="fsec"><summary>Who reports to whom<span className="count">{rm.length}</span></summary>
      <p className="muted">Each requisition goes to the creator's reporting manager; with several the creator picks one. With none it starts at the Operations Head.</p>
      <table><thead><tr><th>Person</th><th>Reports to</th><th></th></tr></thead><tbody>{rm.map((r) => <tr key={`${r.employee_id}${r.manager_id}`}><td>{r.employee}</td><td>{r.manager}</td><td><ActionForm action={reportingManagerAction.bind(null, false)} label="Remove" danger><input type="hidden" name="employee_id" value={r.employee_id} /><input type="hidden" name="manager_id" value={r.manager_id} /></ActionForm></td></tr>)}</tbody></table>
      <ActionForm action={reportingManagerAction.bind(null, true)} label="Add reporting manager"><label className="f">Person<select name="employee_id">{staff.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></label><label className="f">Reports to<select name="manager_id">{mgrs.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></label></ActionForm></details></>);
}
