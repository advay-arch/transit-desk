// In-app inbox and the three-event email queue. Events are written inside the same transaction as the action that caused them:
// a rolled-back action leaves nothing behind, and a replay hits the unique key and does nothing.
import type { Db } from './db';
import { can, loadActor, type Actor, type Role } from './access';
import { appBaseUrl, mailConfig, sendMail } from './mailer';

export type NotifyKind = 'trip_created' | 'payment_recorded' | 'final_settlement';
export interface NotifyEvent { key: string; kind: NotifyKind; title: string; body: string; link?: string; roles: Role[]; /** The client it is about. Without one it covers several, so people limited to some clients are left out. */ clientId?: string; also?: (string | null | undefined)[] }

// shortcut: recipients are fixed by role plus the people involved; make them a setting if the owner wants other lists.
export const RECIPIENT_ROLES: Record<NotifyKind, Role[]> = {
  trip_created: ['operations_head'], payment_recorded: ['finance_head', 'administrator'], final_settlement: ['finance_head', 'administrator', 'operations_head'],
};

/** SQL for the notices this person's switches let them see: a notice carries the LR, vendor or amount of the screen it came from. */
export const noticeFilter = (a: Actor, kind = 'kind', link = 'link') => `(${[`${kind}='help_request'`, can(a, 'trip.view') && `${kind}='trip_created'`, can(a, 'settlement.view') && `${link} like '/settlements%'`, can(a, 'advance.view') && `(${kind}='payment_recorded' and ${link} not like '/settlements%')`].filter(Boolean).join(' or ')})`;

export async function notify(db: Db, orgId: string, ev: NotifyEvent) {
  const r = await db.query(
    `select e.id, e.work_email from employees e
       join lateral (select role, status, assigned_client_ids from employee_access_revisions a where a.employee_id = e.id and a.effective_from <= clock_timestamp() order by a.effective_from desc, a.seq desc limit 1) a on true
      where e.org_id = $1 and a.status = 'active' and ((a.role = any($2::text[]) and (a.role='administrator' or cardinality(a.assigned_client_ids)=0 or $4::uuid = any(a.assigned_client_ids))) or e.id = any($3::uuid[]))`,
    [orgId, ev.roles, (ev.also ?? []).filter(Boolean), ev.clientId ?? null]);
  for (const p of r.rows) {
    const sees = (await db.query(`select $1::text is not null and $2::text is not null and ${noticeFilter(await loadActor(db, p.id), '$1::text', '$2::text')} ok`, [ev.kind, ev.link ?? ''])).rows[0].ok;
    if (!sees) continue; // neither the inbox nor the email may say what the person cannot open
    await db.query(`insert into notifications (org_id, recipient_id, event_key, kind, title, body, link) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`, [orgId, p.id, ev.key, ev.kind, ev.title, ev.body, ev.link ?? null]);
    await db.query(`insert into email_queue (org_id, event_key, kind, to_email, subject, body, link) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`, [orgId, ev.key, ev.kind, p.work_email, `TripPe: ${ev.title}`, ev.body, ev.link ?? null]);
  }
}

export const unreadCount = async (db: Db, a: Actor) => (await db.query(`select count(*)::int n from notifications where recipient_id=$1 and read_at is null and ${noticeFilter(a)}`, [a.employeeId])).rows[0].n as number;
export const listNotifications = async (db: Db, a: Actor, limit = 100) => (await db.query(`select id, kind, title, body, link, created_at, read_at from notifications where recipient_id=$1 and ${noticeFilter(a)} order by created_at desc limit $2`, [a.employeeId, limit])).rows;
export async function markRead(db: Db, employeeId: string, id?: string) { await db.query('update notifications set read_at = now() where recipient_id=$1 and read_at is null and ($2::uuid is null or id=$2)', [employeeId, id ?? null]); }

/** Sends queued emails. Live sending needs NOTIFY_EMAIL_LIVE=true and SMTP; otherwise rows are only marked captured. A failure is retried on the next run, up to 5 attempts. */
export async function dispatchEmails(db: Db, env = process.env, send = sendMail): Promise<{ sent: number; captured: number; failed: number }> {
  const live = env.NOTIFY_EMAIL_LIVE === 'true'; const cfg = live ? mailConfig(env) : null;
  const out = { sent: 0, captured: 0, failed: 0 };
  const rows = (await db.query(`select * from email_queue where status='queued' order by created_at limit 200 for update skip locked`)).rows;
  for (const m of rows) {
    if (!cfg) { await db.query(`update email_queue set status='captured' where id=$1`, [m.id]); out.captured++; continue; }
    try {
      const url = m.link && env.APP_BASE_URL ? `\n\n${appBaseUrl('', env)}${m.link}` : '';
      await send(cfg, { to: m.to_email, subject: m.subject, text: `${m.body}${url}\n` });
      await db.query(`update email_queue set status='sent', sent_at=now(), attempts=attempts+1 where id=$1`, [m.id]); out.sent++;
    } catch (e) {
      const dead = m.attempts + 1 >= 5;
      await db.query(`update email_queue set attempts=attempts+1, last_error=$2, status=$3 where id=$1`, [m.id, (e as Error).message.slice(0, 200), dead ? 'failed' : 'queued']); if (dead) out.failed++;
    }
  }
  return out;
}
