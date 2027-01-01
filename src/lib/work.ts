import type { Db } from './db';
import { type Actor, can, requireAbility, loadActor, isSelf, isAdmin } from './access';
import { audit } from './audit';
import { conflict, forbidden, invalid, notFound } from './errors';

export const WORK_ITEMS = ['daily_reading', 'milestone', 'pod', 'invoice_submission'] as const;
/** Which kind of record each task is about. */
export const WORK_TARGETS = { daily_reading: 'vehicle', milestone: 'trip', pod: 'trip', invoice_submission: 'invoice' } as const;
export const WORK_LABEL: Record<string, string> = { daily_reading: 'Daily reading', milestone: 'Milestone', pod: 'Proof of delivery', invoice_submission: 'Invoice submission' };

/** Assign one item to one employee with a distinct approver (Operations Head / Administrator). */
export async function allocateWork(db: Db, actor: Actor, p: { itemType: string; subjectType: string; subjectId: string; assigneeId: string; approverId: string }) {
  requireAbility(actor, 'work.assign');
  if (!WORK_ITEMS.includes(p.itemType as any)) throw invalid({ itemType: 'Unknown work item' });
  if (p.assigneeId === p.approverId) throw invalid({ approverId: 'The approver must be a different person from the assignee' });
  for (const [k, id] of [['assigneeId', p.assigneeId], ['approverId', p.approverId]] as const) {
    const a = await loadActor(db, id).catch(() => null);
    if (!a || a.status !== 'active') throw invalid({ [k]: 'Employee is not active' });
  }
  try {
    const r = await db.query(`insert into work_allocations (org_id, item_type, subject_type, subject_id, assignee_id, approver_id, assigned_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
      [actor.orgId, p.itemType, p.subjectType, p.subjectId, p.assigneeId, p.approverId, actor.employeeId]);
    await audit(db, actor, { entityType: 'work_allocation', entityId: r.rows[0].id, action: 'allocate', to: 'open', detail: p });
    return r.rows[0];
  } catch (e: any) {
    if (e.code === '23505') throw conflict('This item is already allocated');
    throw e;
  }
}

export async function listAllocations(db: Db, actor: Actor) {
  requireAbility(actor, 'master.read');
  return (await db.query(`select w.*, a.full_name assignee_name, b.full_name approver_name from work_allocations w join employees a on a.id=w.assignee_id join employees b on b.id=w.approver_id where $1 or $2 in (w.assignee_id, w.approver_id) order by w.created_at desc`, [can(actor, 'work.assign'), actor.employeeId])).rows;
}

/** A task ends when its approver (or the Administrator) marks it done; whoever may allocate work can cancel it. */
export async function closeAllocation(db: Db, actor: Actor, id: string, to: 'done' | 'cancelled') {
  const w = (await db.query('select * from work_allocations where id=$1 for update', [id])).rows[0];
  if (!w) throw notFound('Task not found');
  if (w.status !== 'open') throw conflict(`This task is already ${w.status}`);
  if (to === 'cancelled') requireAbility(actor, 'work.assign');
  else if (w.approver_id !== actor.employeeId && !isAdmin(actor)) throw forbidden('Only the named approver or the Administrator can mark this task done');
  await db.query('update work_allocations set status=$2 where id=$1', [id, to]);
  await audit(db, actor, { entityType: 'work_allocation', entityId: id, action: to === 'done' ? 'complete' : 'cancel', from: 'open', to });
}

export async function requestEdit(db: Db, actor: Actor, p: { targetType: string; targetId: string; reason: string; allocationId?: string }) {
  requireAbility(actor, 'editrequest.create');
  if (p.targetType === 'invoice') throw invalid({ target: 'Invoices are corrected with a credit or debit note, not an edit' });
  if (!p.reason?.trim()) throw invalid({ reason: 'A reason is required' });
  if ((await db.query(`select 1 from edit_requests where requested_by=$1 and target_type=$2 and target_id=$3 and (decision='pending' or (decision='approved' and consumed_at is null and expires_at > now()))`, [actor.employeeId, p.targetType, p.targetId])).rowCount) throw conflict('You already have an open request for this record. See Edit requests below.');
  const r = await db.query(`insert into edit_requests (org_id, allocation_id, target_type, target_id, requested_by, reason) values ($1,$2,$3,$4,$5,$6) returning *`,
    [actor.orgId, p.allocationId ?? null, p.targetType, p.targetId, actor.employeeId, p.reason.trim()]);
  await audit(db, actor, { entityType: 'edit_request', entityId: r.rows[0].id, action: 'request', to: 'pending', reason: p.reason, detail: { target: `${p.targetType}:${p.targetId}` } });
  return r.rows[0];
}

/** Separate approver required: never the requester. Approval is one-use and expires. */
export async function decideEdit(db: Db, actor: Actor, id: string, decision: 'approved' | 'rejected', reason?: string, expiresAt?: Date) {
  requireAbility(actor, 'editrequest.decide');
  const er = (await db.query('select * from edit_requests where id=$1 for update', [id])).rows[0];
  if (!er) throw notFound();
  if (isSelf(actor, er.requested_by)) throw forbidden('The requester cannot approve their own edit request');
  if (er.decision !== 'pending') throw conflict(`Request is already ${er.decision}`);
  if (decision === 'rejected' && !reason?.trim()) throw invalid({ reason: 'A reason is required to reject' });
  const r = await db.query(
    `update edit_requests set decision=$2, approver_id=$3, decided_at=now(), decision_reason=$4, expires_at = case when $2='approved' then coalesce($5::timestamptz, ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata')) end where id=$1 returning *`,
    [id, decision, actor.employeeId, reason ?? null, expiresAt ?? null]); // owner decision: an approval lapses when the IST date changes
  await audit(db, actor, { entityType: 'edit_request', entityId: id, action: 'decide', from: 'pending', to: decision, reason });
  return r.rows[0];
}

/** The approval this person can still use on this record, if any. `byAdmin` matters for fields the Administrator has set. */
export async function liveAuthorisation(db: Db, actor: Actor, targetType: string, targetId: string): Promise<{ expiresAt: Date; byAdmin: boolean } | null> {
  const r = (await db.query(`select approver_id, expires_at from edit_requests where requested_by=$1 and target_type=$2 and target_id=$3 and decision='approved' and consumed_at is null and expires_at > now() order by decided_at limit 1`, [actor.employeeId, targetType, targetId])).rows[0];
  if (!r) return null;
  return { expiresAt: r.expires_at, byAdmin: isAdmin(await loadActor(db, r.approver_id)) };
}

/** Atomically consumes an approved authorisation for exactly one controlled edit. Returns false if absent, used, expired or for another target. */
export async function consumeEditAuthorisation(db: Db, actor: Actor, p: { targetType: string; targetId: string }): Promise<boolean> {
  const r = await db.query(
    `update edit_requests set consumed_at = now(), consumed_by = $1
      where id = (select id from edit_requests where requested_by=$1 and target_type=$2 and target_id=$3 and decision='approved' and consumed_at is null and expires_at > now() order by decided_at limit 1 for update skip locked)
      returning id`, [actor.employeeId, p.targetType, p.targetId]);
  if (!r.rows[0]) return false;
  await audit(db, actor, { entityType: 'edit_request', entityId: r.rows[0].id, action: 'consume', from: 'approved', to: 'consumed' });
  return true;
}
