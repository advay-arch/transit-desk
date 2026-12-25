import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { EmployeeForm } from '@/components/EmployeeForm';
import { saveEmployee } from '@/app/actions';
import { requireAbility } from '@/lib/access';
export default async function NewEmployee() {
  const clients = await runOrDenied(async (db, a) => { requireAbility(a, 'employee.manage'); return (await db.query(`select id, name from clients where status='active' order by name`)).rows; });
  if (!clients) notFound();
  return <><h2>Add person</h2><EmployeeForm action={saveEmployee.bind(null, null)} values={{}} clients={clients} existing={false} /></>;
}
