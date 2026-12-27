import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { EmployeeForm } from '@/components/EmployeeForm';
import { saveEmployee } from '@/app/actions';
import { requireAbility } from '@/lib/access';
import { listEmployees } from '@/lib/employees';
export default async function NewEmployee() {
  const d = await runOrDenied(async (db, a) => { requireAbility(a, 'employee.manage'); return { clients: (await db.query(`select id, name from clients where status='active' order by name`)).rows, managers: (await listEmployees(db, a)).filter((e) => e.role === 'operations_manager' && e.status === 'active').map((e) => ({ id: e.id, full_name: e.full_name })) }; });
  if (!d) notFound();
  return <><h2>Add person</h2><EmployeeForm action={saveEmployee.bind(null, null)} values={{}} clients={d.clients} managers={d.managers} existing={false} /></>;
}
