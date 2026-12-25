import { run } from '@/lib/server';
import { EmployeeForm } from '@/components/EmployeeForm';
import { saveEmployee } from '@/app/actions';
import { requireAbility } from '@/lib/access';
export default async function NewEmployee() {
  const clients = await run(async (db, a) => { requireAbility(a, 'employee.manage'); return (await db.query(`select id, name from clients where status='active' order by name`)).rows; });
  return <><h2>Add person</h2><EmployeeForm action={saveEmployee.bind(null, null)} values={{}} clients={clients} existing={false} /></>;
}
