import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { listEmployees } from '@/lib/employees';
import { listReportingManagers } from '@/lib/trips';
import { ActionForm } from '@/components/MasterForm';
import { reportingManagerAction } from '@/app/actions-p2';
import { PageHead, Panel } from '@/components/ui';
import { AccessTabs } from '@/components/AccessTabs';

export default async function Managers() {
  const d = await runOrDenied(async (db, a) => ({ rows: await listEmployees(db, a), rm: await listReportingManagers(db) }));
  if (!d) notFound();
  const mgrs = d.rows.filter((e) => e.role === 'operations_manager'); const staff = d.rows.filter((e) => ['operations_executive', 'operations_head'].includes(e.role ?? ''));
  return (<><PageHead title="People & access" desc="Who reports to whom decides where each requisition goes first." /><AccessTabs current="managers" />
    <Panel title={`Reporting managers (${d.rm.length})`} sub="Each requisition goes to the creator's reporting manager; with several the creator picks one. With none it starts at the Operations Head. A change applies to requisitions created after it; requisitions already routed keep their reviewer.">
      <table className="stacked"><thead><tr><th>Person</th><th>Reports to</th><th></th></tr></thead><tbody>{d.rm.map((r) => <tr key={`${r.employee_id}${r.manager_id}`}><td data-label="Person">{r.employee}</td><td data-label="Reports to">{r.manager}</td><td data-label="Action"><ActionForm action={reportingManagerAction.bind(null, false)} label="Remove" danger><input type="hidden" name="employee_id" value={r.employee_id} /><input type="hidden" name="manager_id" value={r.manager_id} /></ActionForm></td></tr>)}
        {!d.rm.length && <tr><td colSpan={3} className="muted">No one has a reporting manager; every requisition starts at the Operations Head.</td></tr>}</tbody></table>
      <ActionForm action={reportingManagerAction.bind(null, true)} label="Add reporting manager"><label className="f">Person<select name="employee_id">{staff.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></label><label className="f">Reports to<select name="manager_id">{mgrs.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></label></ActionForm></Panel></>);
}
