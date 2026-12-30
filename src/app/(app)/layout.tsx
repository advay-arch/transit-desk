import { run } from '@/lib/server';
import { isAdmin } from '@/lib/access';
import { LATEST_MIGRATION } from '@/lib/schema-version';
import { unreadCount } from '@/lib/notify';
import { Shell } from '@/components/Shell';
import { Paging } from '@/components/Paging';
import { Suspense } from 'react';
import { DatePicker } from '@/components/DatePicker';
export const dynamic = 'force-dynamic';
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { actor, name, unread, behind } = await run(async (db, actor) => ({ actor, behind: isAdmin(actor) && !(await db.query('select 1 from schema_migrations where name=$1', [LATEST_MIGRATION])).rowCount, unread: await unreadCount(db, actor.employeeId), name: (await db.query('select full_name from employees where id=$1', [actor.employeeId])).rows[0].full_name as string }));
  return <Shell actor={actor} name={name} unread={unread}>{behind && <div className="blocker" role="alert"><strong>The database is behind the app.</strong> Some pages and saves will fail until the migrations up to {LATEST_MIGRATION} are applied (npm run db:migrate).</div>}{children}<DatePicker /><Suspense><Paging /></Suspense></Shell>;
}
