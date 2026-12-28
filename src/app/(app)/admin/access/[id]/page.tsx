import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { EmployeeForm } from '@/components/EmployeeForm';
import { ActionForm } from '@/components/MasterForm';
import { saveEmployee, setAccessAction, credentialAction, deleteEmployeeAction } from '@/app/actions';
import { credentialOf } from '@/lib/credentials';
import { passwordSignInOn } from '@/lib/signin-methods';
import { getEmployee } from '@/lib/employees';
import { formatIst } from '@/lib/time';
import { paiseToRupees } from '@/lib/money';
import { ROLE_LABEL, type Role } from '@/lib/access';
import { personExceptions, reportingTree, rolePreset } from '@/lib/access-admin';
import { AbilityBoxes } from '@/components/AbilityBoxes';
import { reportingManagerAction } from '@/app/actions-p2';
import { resetPersonAccessAction, savePersonAccessAction } from '@/app/actions-access';

export default async function EditEmployee({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params; const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => ({ ...(await getEmployee(db, a, id)), clients: (await db.query(`select id, name from clients where status='active' order by name`)).rows, cred: await credentialOf(db, id),
    mgrs: (await db.query('select r.manager_id id, m.full_name name from reporting_managers r join employees m on m.id=r.manager_id where r.employee_id=$1 order by m.full_name', [id])).rows as { id: string; name: string }[],
    people: (await reportingTree(db)).people.filter((p) => p.id !== id), ex: await personExceptions(db, id), preset: await rolePreset(db, ((await getEmployee(db, a, id)).access?.role ?? 'invoicing') as Role) }));
  if (!d) notFound();
  const v = { ...d.employee, ...(d.access ?? {}) }; const role = d.access?.role as Role | undefined; const eff = { ...d.preset, ...d.ex }; const nEx = Object.keys(d.ex).length;
  return (<><h2>{d.employee.full_name}</h2>{sp.saved && <div className="ok">Saved. <a href="#access">Check what this person can do ↓</a></div>}
    <EmployeeForm action={saveEmployee.bind(null, id)} values={{ ...v, finance_direct_limit: d.access?.finance_direct_limit ?? '' }} clients={d.clients} existing />
    {role && <div className="card" id="reports-to"><h3 style={{ marginTop: 0 }}>Reports to</h3>
      <p className="muted">{d.mgrs.length ? 'Requisitions this person creates go to their reporting manager first (they pick when there are several).' : 'Nobody yet: requisitions this person creates start at the Operations Head.'}</p>
      <ul className="plainlist">{d.mgrs.map((m) => <li key={m.id}>{m.name} <ActionForm action={reportingManagerAction.bind(null, false)} label="Remove" danger><input type="hidden" name="employee_id" value={id} /><input type="hidden" name="manager_id" value={m.id} /></ActionForm></li>)}</ul>
      <ActionForm action={reportingManagerAction.bind(null, true)} label="Add"><input type="hidden" name="employee_id" value={id} /><label className="f">Reports to<select name="manager_id">{d.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({ROLE_LABEL[p.role]})</option>)}</select></label></ActionForm></div>}
    {role && <div className="card" id="access"><h3 style={{ marginTop: 0 }}>What this person can do</h3>
      {role === 'administrator' ? <p className="muted">The Administrator can do everything. This cannot be reduced.</p> : <>
        <p className="muted">Starts from {ROLE_LABEL[role]}. Tick or untick anything for this person only{nEx ? <>; {nEx} {nEx === 1 ? 'permission differs' : 'permissions differ'} from the job type</> : ''}. To change it for everyone in the job type, use <a href="/admin/access/roles">Role presets</a>.</p>
        <ActionForm action={savePersonAccessAction.bind(null, id)} label="Save access" primary className="form"><AbilityBoxes checked={eff} base={d.preset} />
          <div className="field"><label htmlFor="areason">Reason (optional)</label><input id="areason" name="reason" /></div></ActionForm>
        {nEx > 0 && <ActionForm action={resetPersonAccessAction.bind(null, id)} label="Back to the job type's permissions" danger />}</>}</div>}
    <div className="card"><h3 style={{ marginTop: 0 }}>Sign-in</h3><p className="muted">{d.access?.status === 'active' ? <>Access is on. {d.employee.work_email} can sign in with a code sent to that address, or with Google on that address.</> : 'Access is removed. This person cannot sign in and no code is sent.'}</p>
      <div className="actions">{d.access?.role && (d.access.status === 'active' ? <ActionForm action={setAccessAction.bind(null, id, false)} label="Remove access" danger /> : <ActionForm action={setAccessAction.bind(null, id, true)} label="Restore access" />)}
      <ActionForm action={deleteEmployeeAction.bind(null, id)} label="Delete person" danger><label className="chk"><input type="checkbox" required /> Yes, delete</label></ActionForm></div></div>
    {passwordSignInOn() && d.access?.role && d.access.role !== 'administrator' && <div className="card"><h3 style={{ marginTop: 0 }}>Username and password</h3>
      <p className="muted">{d.cred ? <>Username <strong>{d.cred.username}</strong>, set {formatIst(d.cred.set_at)}. A password cannot be read back, only replaced.</> : 'No username yet. The person can still use an emailed code or Google.'} Only an Administrator can change these. Changing either signs the person out everywhere.</p>
      <ActionForm action={credentialAction.bind(null, id)} label={d.cred ? 'Change username' : 'Issue username and password'}><label className="f">Username<input name="username" defaultValue={d.cred?.username ?? ''} autoCapitalize="none" /></label>{!d.cred && <input type="hidden" name="reset" value="1" />}</ActionForm>
      {d.cred && <ActionForm action={credentialAction.bind(null, id)} label="Reset password" danger><input type="hidden" name="reset" value="1" /><input type="hidden" name="username" value={d.cred.username} /></ActionForm>}</div>}
    <details className="fsec"><summary>Access history<span className="count">{d.history.length}</span></summary>
<table><thead><tr><th>#</th><th>Effective (IST)</th><th>Role</th><th>Status</th><th>Limit</th><th>Reason</th></tr></thead><tbody>
      {d.history.map((h) => <tr key={h.id}><td>{h.seq}</td><td>{formatIst(h.effective_from)}</td><td>{ROLE_LABEL[h.role as keyof typeof ROLE_LABEL]}</td><td>{h.status}</td><td>{h.finance_direct_limit_paise === null ? '—' : `₹${paiseToRupees(h.finance_direct_limit_paise)}`}</td><td>{h.reason ?? ''}</td></tr>)}</tbody></table></details></>);
}
