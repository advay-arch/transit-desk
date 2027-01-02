// In-app reminders (P3-14): the assigned member is reminded every day an item stays pending; after 3 days the Operations Head is told too, or the Finance Head when it is about an invoice.
// The job is a plain function so tests (and a later scheduler) can run it for any IST date. It is idempotent: one row per kind, item, recipient and day.
// No mail, WhatsApp or other outside channel exists in this build.
import type { Db } from './db';
import { can, type Actor } from './access';
import { releaseReviews } from './trips';

export const ESCALATE_AFTER_DAYS = 3;

/** Items that still need a person. Resolving the item (accepting the POD, sending the invoice...) removes it, so no reminder survives resolution. */
const PENDING = `
  select 'pod_pending' kind, t.id item_id, coalesce(p.follow_up_owner, d.recorded_by) assignee, coalesce(d.delivery_date, p.base_date) since,
         'POD pending for ' || coalesce(t.lr_no, t.hard_lr_ref, 'a trip') message, 'trip' target
    from pod_records p join trips t on t.id = p.trip_id left join deliveries d on d.trip_id = t.id where p.status <> 'accepted' and t.status = 'issued' and coalesce(p.follow_up_owner, d.recorded_by) is not null
  union all
  select 'ready_to_invoice', t.id, p.reviewed_by, p.accepted_date, 'Accepted POD awaiting an invoice: ' || coalesce(t.lr_no, t.hard_lr_ref, 'a trip'), 'trip'
    from pod_records p join trips t on t.id = p.trip_id where p.status = 'accepted' and p.reviewed_by is not null and not exists (select 1 from invoice_lrs il where il.trip_id = t.id and il.active)
  union all
  select 'invoice_unsent', i.id, i.created_by, i.prepared_on, 'Invoice ' || i.invoice_no || ' is approved but not sent', 'invoice' from invoices i where i.status = 'approved' and i.submitted_on is null
  union all
  select 'client_date_missing', i.id, i.created_by, i.submitted_on, 'Invoice ' || i.invoice_no || ' was sent on ' || i.submitted_on::text || '; the date the client recorded it is missing, so there is no due date', 'invoice'
    from invoices i where i.status = 'approved' and i.submitted_on is not null and i.client_recorded_on is null`;

export async function runReminderJob(db: Db, orgId: string, forDate: string) {
  await releaseReviews(db, null); // a scheduled leaving date has no click to act on it
  const made = await db.query(`insert into reminders (org_id, kind, item_id, owner_id, assignee_id, for_date, message)
    select $1, x.kind, x.item_id, x.assignee, x.assignee, $2::date, x.message from (${PENDING}) x where x.since <= $2::date
    on conflict (org_id, kind, item_id, owner_id, for_date) do nothing returning id`, [orgId, forDate]);
  // escalation: the first reminder for this item and assignee is at least 3 days old and the item is still pending
  const heads = (await db.query(`select e.id, a.role from employees e join lateral (select * from employee_access_revisions r where r.employee_id = e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) a on true
    where e.org_id = $1 and a.role in ('operations_head', 'finance_head') and a.status = 'active' and cardinality(a.assigned_client_ids) = 0`, [orgId])).rows as { id: string; role: string }[];
  let escalated = 0;
  for (const h of heads) {
    const r = await db.query(`insert into reminders (org_id, kind, item_id, owner_id, assignee_id, for_date, message, escalation)
      select $1, x.kind, x.item_id, $3, x.assignee, $2::date, 'Escalated after ' || ${ESCALATE_AFTER_DAYS} || ' days: ' || x.message, true from (${PENDING}) x
       where x.assignee <> $3 and (x.target = 'invoice') = $4 and exists (select 1 from reminders f where f.org_id = $1 and f.kind = x.kind and f.item_id = x.item_id and f.owner_id = x.assignee and not f.escalation group by f.item_id having min(f.for_date) + ${ESCALATE_AFTER_DAYS} <= $2::date)
      on conflict (org_id, kind, item_id, owner_id, for_date) do nothing returning id`, [orgId, forDate, h.id, h.role === 'finance_head']);
    escalated += r.rowCount ?? 0;
  }
  const resolved = await db.query(`update reminders set resolved_at = clock_timestamp() where org_id = $1 and resolved_at is null and not exists (select 1 from (${PENDING}) x where x.kind = reminders.kind and x.item_id = reminders.item_id)`, [orgId]);
  return { created: made.rowCount ?? 0, escalated, resolved: resolved.rowCount ?? 0 };
}

/** Open reminders for the signed-in member on an IST date. */
export async function myReminders(db: Db, actor: Actor, forDate: string) {
  const see = { trip: can(actor, 'trip.view'), invoice: can(actor, 'invoice.view') } as Record<string, boolean>; // a reminder names the LR or invoice
  return (await db.query(`select r.id, r.kind, r.item_id, r.message, r.for_date, r.escalation, r.assignee_id, case when r.kind in ('invoice_unsent','client_date_missing') then 'invoice' else 'trip' end target
    from reminders r where r.owner_id = $1 and r.for_date = $2 and r.resolved_at is null and exists (select 1 from (${PENDING}) x where x.kind = r.kind and x.item_id = r.item_id) order by r.escalation, r.created_at`, [actor.employeeId, forDate])).rows.filter((r) => see[r.target]);
}
