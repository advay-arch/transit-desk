import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { EmployeeForm } from '@/components/EmployeeForm';
import { ActionForm } from '@/components/MasterForm';
import { inviteAction, saveEmployee, setAccessAction } from '@/app/actions';
import { getEmployee } from '@/lib/employees';
import { formatIst } from '@/lib/time';
import { paiseToRupees } from '@/lib/money';
import { ROLE_LABEL } from '@/lib/access';

export default async function EditEmployee({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params; const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => ({ ...(await getEmployee(db, a, id)), clients: (await db.query(`select id, name from clients where status='active' order by name`)).rows }));
  if (!d) notFound();
  const v = { ...d.employee, ...(d.access ?? {}) };
  return (<><h2>{d.employee.full_name}</h2>{sp.saved && <div className="ok">Saved.</div>}
    <EmployeeForm action={saveEmployee.bind(null, id)} values={{ ...v, finance_direct_limit: d.access?.finance_direct_limit ?? '' }} clients={d.clients} existing />
    <div className="card"><h3 style={{ marginTop: 0 }}>Sign-in</h3><p className="muted">Sign-in is invite-only and tied to the work email.{d.access?.status === 'active' ? ' Access is on.' : ' Access is off.'}</p>
      <div className="actions"><ActionForm action={inviteAction.bind(null, id)} label="Send sign-in link" />
        {d.access?.role && d.access.role !== 'administrator' && (d.access.status === 'active' ? <ActionForm action={setAccessAction.bind(null, id, false)} label="Switch access off" danger /> : <ActionForm action={setAccessAction.bind(null, id, true)} label="Switch access on" />)}</div></div>
    <details className="fsec"><summary>Access history<span className="count">{d.history.length}</span></summary>
<table><thead><tr><th>#</th><th>Effective (IST)</th><th>Role</th><th>Status</th><th>Limit</th><th>Reason</th></tr></thead><tbody>
      {d.history.map((h) => <tr key={h.id}><td>{h.seq}</td><td>{formatIst(h.effective_from)}</td><td>{ROLE_LABEL[h.role as keyof typeof ROLE_LABEL]}</td><td>{h.status}</td><td>{h.finance_direct_limit_paise === null ? '—' : `₹${paiseToRupees(h.finance_direct_limit_paise)}`}</td><td>{h.reason ?? ''}</td></tr>)}</tbody></table></details></>);
}
