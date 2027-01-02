import { run } from '@/lib/server';
import { isAdmin } from '@/lib/access';
import { LATEST_MIGRATION } from '@/lib/schema-version';
import { noticeFilter } from '@/lib/notify';
import { Shell } from '@/components/Shell';
import { Paging } from '@/components/Paging';
import { Suspense } from 'react';
import { DatePicker } from '@/components/DatePicker';
export const dynamic = 'force-dynamic';
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { actor, name, unread, behind } = await run(async (db, actor) => {
    const row = (await db.query(
      `select e.full_name as name,
              (select count(*)::int from notifications n where n.recipient_id = $1 and n.read_at is null and ${noticeFilter(actor, 'n.kind', 'n.link')}) as unread,
              case when $2::boolean then not exists(select 1 from schema_migrations where name = $3) else false end as behind
         from employees e where e.id = $1`,
      [actor.employeeId, isAdmin(actor), LATEST_MIGRATION],
    )).rows[0];
    return { actor, name: row.name as string, unread: row.unread as number, behind: row.behind as boolean };
  });
  return <Shell actor={actor} name={name} unread={unread}>{behind && <div className="blocker" role="alert"><strong>The database is behind the app.</strong> Some pages and saves will fail until the migrations up to {LATEST_MIGRATION} are applied (npm run db:migrate).</div>}{children}<DatePicker /><Suspense><Paging /></Suspense></Shell>;
}
