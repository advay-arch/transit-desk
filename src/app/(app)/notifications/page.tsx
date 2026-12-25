import Link from 'next/link';
import { run } from '@/lib/server';
import { listNotifications } from '@/lib/notify';
import { PageHead } from '@/components/ui';
import { formatIst } from '@/lib/time';
import { markReadAction } from '@/app/actions';

export default async function Inbox() {
  const rows = await run((db, a) => listNotifications(db, a.employeeId));
  const unread = rows.filter((r) => !r.read_at).length;
  return (<><PageHead title="Inbox" desc="LR issued, payments recorded with a UTR, and final settlements. Only you see your own inbox." />
    {unread > 0 && <form action={markReadAction}><button className="secondary">Mark all {unread} as read</button></form>}
    {!rows.length ? <p className="muted">Nothing yet.</p> : <ul className="inbox">{rows.map((r) => <li key={r.id} className={r.read_at ? '' : 'unread'}>
      <div><strong>{r.title}</strong><div>{r.body}</div><div className="muted">{formatIst(r.created_at)}</div></div>
      <div className="actions-cell">{r.link && <Link href={r.link}>Open</Link>}{!r.read_at && <form action={markReadAction}><input type="hidden" name="id" value={r.id} /><button className="secondary">Mark read</button></form>}</div></li>)}</ul>}</>);
}
