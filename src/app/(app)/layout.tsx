import { run } from '@/lib/server';
import { unreadCount } from '@/lib/notify';
import { Shell } from '@/components/Shell';
export const dynamic = 'force-dynamic';
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { actor, name, unread } = await run(async (db, actor) => ({ actor, unread: await unreadCount(db, actor.employeeId), name: (await db.query('select full_name from employees where id=$1', [actor.employeeId])).rows[0].full_name as string }));
  return <Shell actor={actor} name={name} unread={unread}>{children}</Shell>;
}
