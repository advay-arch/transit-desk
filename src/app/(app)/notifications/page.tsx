import Link from 'next/link';
import { run } from '@/lib/server';
import { listNotifications } from '@/lib/notify';
import { myReminders, runReminderJob } from '@/lib/reminders';
import { overdueAlerts } from '@/lib/overdue';
import { PageHead, Panel, Pill } from '@/components/ui';
import { formatIst, istDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { markReadAction } from '@/app/actions';
import { can } from '@/lib/access';
import { listAllocations, WORK_LABEL } from '@/lib/work';
import { Pager, pageOf } from '@/components/Pager';

const KIND: Record<string, string> = { trip_created: 'LR issued', payment_recorded: 'Payment recorded', final_settlement: 'Final settlement', help_request: 'Sign-in help' };
const DO: Record<string, string> = { trip_created: 'Nothing required; open the LR if you need it.', payment_recorded: 'Check the UTR against the bank statement.', final_settlement: 'Confirm the vendor is fully paid, then close the trip if ready.', help_request: 'Open the person, reset their password or fix their access, then tell them.' };

/** One inbox: things that need you (reminders and overdue items stay until the underlying record is resolved) and notices (read state, kind filter). */
export default async function Inbox({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const d = await run(async (db, a) => {
    await runReminderJob(db, a.orgId, today); // one per item, owner and day; replay changes nothing. No scheduler runs on the hosted site
    const al = await overdueAlerts(db, a, today).catch(() => null);
    return { settlements: can(a, 'settlement.view'), notes: await listNotifications(db, a.employeeId), rem: await myReminders(db, a, today),
      tasks: (await listAllocations(db, a)).filter((w) => w.status === 'open' && [w.assignee_id, w.approver_id].includes(a.employeeId)).map((w) => ({ id: w.id as string, mine: w.assignee_id === a.employeeId, text: w.assignee_id === a.employeeId ? `${WORK_LABEL[w.item_type] ?? w.item_type} given to you; ${w.approver_name} checks it` : `${WORK_LABEL[w.item_type] ?? w.item_type} by ${w.assignee_name}: mark it done once checked` })),
      unlocked: (await db.query(`select id, expires_at from edit_requests where requested_by=$1 and decision='approved' and consumed_at is null and expires_at > now() order by expires_at`, [a.employeeId])).rows, od: al ? [...al.receipts, ...al.payables, ...al.holds] : [] };
  });
  const kinds = [...new Set(d.notes.map((r) => r.kind))]; const kind = sp.kind && kinds.includes(sp.kind) ? sp.kind : undefined;
  const rows = d.notes.filter((r) => !kind || r.kind === kind); const unread = d.notes.filter((r) => !r.read_at).length;
  const act = d.rem.length + d.od.length + d.tasks.length + d.unlocked.length;
  const pg = pageOf(rows, sp.page);
  return (<><PageHead title="Inbox" desc="Everything sent to you. Reminders stay until the record behind them is resolved; reading one does not close it." />
    <Panel title={`Needs your action (${act})`} sub="Each item says what to do and opens where to do it.">
      {act ? <ul className="plainlist">
        {d.rem.map((r: any) => <li key={`r${r.id}`}><Pill tone={r.escalation ? 'bad' : 'warn'}>{r.escalation ? 'Escalated' : 'Reminder'}</Pill> {r.message}. <Link href={r.target === 'invoice' ? `/invoices/${r.item_id}` : `/trips/${r.item_id}`}>Open the record →</Link></li>)}
        {d.tasks.map((w) => <li key={`w${w.id}`}><Pill tone="warn">{w.mine ? 'Task' : 'Check'}</Pill> {w.text}. <Link href="/admin/work-allocation#tasks">Open the task →</Link></li>)}
        {d.unlocked.map((r: any) => <li key={`u${r.id}`}><Pill tone="warn">Edit approved</Pill> Your request to change a locked record is approved until {formatIst(r.expires_at)}. <Link href="/admin/work-allocation#edit-requests">Make the change →</Link></li>)}
        {d.od.map((x) => <li key={`o${x.href}${x.id}${x.ref}`}><Pill tone="bad">Overdue</Pill> {x.ref} · {x.party} · {formatInr(x.amount_paise)}{x.days_overdue ? ` · ${x.days_overdue} d late` : ''}{x.acknowledged && <> <Pill tone="due">acknowledged, still open</Pill></>}. <Link href={x.href}>Resolve →</Link></li>)}</ul>
        : <p className="muted">Nothing is waiting for you.</p>}</Panel>
    <Panel title={`Notices${unread ? ` · ${unread} unread` : ''}`} sub="LR issued, payments recorded with a UTR, final settlements and sign-in help. Only you see your own.">
      <nav className="tabs" aria-label="Notice kinds"><Link href="/notifications" aria-current={!kind ? 'page' : undefined}>All<small>{d.notes.length}</small></Link>{kinds.map((k) => <Link key={k} href={`/notifications?kind=${k}`} aria-current={kind === k ? 'page' : undefined}>{KIND[k] ?? k}<small>{d.notes.filter((r) => r.kind === k).length}</small></Link>)}</nav>
      {unread > 0 && <form action={markReadAction}><button className="secondary">Mark all {unread} as read</button></form>}
      {!rows.length ? <p className="muted">Nothing yet.</p> : <><ul className="inbox">{pg.rows.map((r) => <li key={r.id} className={r.read_at ? '' : 'unread'}>
        <div><strong>{r.title}</strong><div>{r.body}</div><div className="muted">What to do: {DO[r.kind] ?? 'Open it.'} · {formatIst(r.created_at)}</div></div>
        <div className="actions-cell">{r.link && (d.settlements || !r.link.startsWith('/settlements')) && <Link className="btn secondary sm" href={r.link}>Open</Link>}{!r.read_at && <form action={markReadAction}><input type="hidden" name="id" value={r.id} /><button className="secondary">Mark read</button></form>}</div></li>)}</ul><Pager of={pg} path="/notifications" sp={sp} /></>}</Panel></>);
}
