import type { Db } from './db';
import { tidy } from './masters/registry';
import { type Actor, ROLES, type Role, requireAbility } from './access';
import { audit } from './audit';
import { releaseReviews } from './trips';
import { conflict, invalid, notFound, type FieldErrors } from './errors';
import { rupeesToPaise } from './money';
import { istLocalToUtc } from './time';
import { randomToken, sha256 } from './crypto';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^(?:\+91)?[6-9]\d{9}$/;

export interface EmployeeInput {
  id?: string; // fixtures only; never set from forms/API
  code?: string; work_email?: string; full_name?: string; mobile?: string; department?: string; designation?: string;
  role?: string; status?: string; effective_from?: string; assigned_client_ids?: string[];
  manager_scope_type?: string; manager_scope_value?: string; finance_direct_limit?: string; reason?: string;
}

async function validateAccess(db: Db, raw: EmployeeInput, current?: { role: Role }) {
  const e: FieldErrors = {};
  const role = (raw.role ?? current?.role) as Role | undefined;
  if (!role) e.role = 'Required';
  else if (!ROLES.includes(role)) e.role = 'Invalid role';
  const status = raw.status ?? 'active';
  if (!['active', 'inactive'].includes(status)) e.status = 'Choose Active or Inactive';
  let eff: Date | null = null; // null = database clock now()
  if (raw.effective_from) { try { eff = istLocalToUtc(raw.effective_from); } catch { e.effective_from = 'Use IST date and time (YYYY-MM-DDTHH:mm)'; } }
  const clients = raw.assigned_client_ids ?? [];
  if (clients.length) {
    const r = await db.query('select id from clients where id = any($1)', [clients]);
    if (r.rowCount !== new Set(clients).size) e.assigned_client_ids = 'One or more clients were not found';
  }
  let scopeType: string | null = raw.manager_scope_type || null; let scopeValue: string | null = raw.manager_scope_value?.trim() || null;
  if (role === 'operations_manager') {
    if (!scopeType) e.manager_scope_type = 'Required for Operations Manager';
    else if (!['all', 'client', 'region', 'location'].includes(scopeType)) e.manager_scope_type = 'Choose All, Client, Region or Location';
    else if (scopeType !== 'all' && !scopeValue) e.manager_scope_value = 'Enter the scope value';
    if (scopeType === 'all') scopeValue = null;
    if (scopeType === 'client' && scopeValue && !/^[0-9a-f-]{36}$/i.test(scopeValue)) e.manager_scope_value = 'Select a client';
  } else { scopeType = null; scopeValue = null; }
  let limit: bigint | null = null;
  if (role === 'finance_head') {
    if (raw.finance_direct_limit != null && raw.finance_direct_limit !== '') {
      const p = rupeesToPaise(raw.finance_direct_limit); if (p === null) e.finance_direct_limit = 'Enter an amount in rupees'; else limit = p;
    }
  } else if (raw.finance_direct_limit && current?.role !== 'finance_head') e.finance_direct_limit = 'Only for Finance staff';
  return { e, role: role as Role, status, eff, clients, scopeType, scopeValue, limit };
}

export async function createEmployee(db: Db, actor: Actor, raw: EmployeeInput) {
  requireAbility(actor, 'employee.manage');
  const e: FieldErrors = {};
  let code = raw.code?.trim(); const email = raw.work_email?.trim().toLowerCase(); const name = raw.full_name?.trim();
  if (!email) e.work_email = 'Required'; else if (!EMAIL_RE.test(email)) e.work_email = 'Enter a valid work email';
  if (!name) e.full_name = 'Required';
  if (raw.mobile) raw = { ...raw, mobile: tidy('mobile', raw.mobile.trim()) };
  if (raw.mobile && !PHONE_RE.test(raw.mobile)) e.mobile = 'Enter a valid 10-digit mobile number';
  const a = await validateAccess(db, raw);
  Object.assign(e, a.e);
  if (Object.keys(e).length) throw invalid(e);
  if (!code) { // blank code: the next free EMP number
    const n = Number((await db.query(`select coalesce(max(substring(code from '^EMP(\\d+)$')::int), 0) + 1 n from employees`)).rows[0].n);
    code = `EMP${String(n).padStart(3, '0')}`;
  }
  let emp: any;
  try {
    emp = (await db.query(`insert into employees (org_id, code, work_email, full_name, mobile, department, designation, created_by, id) values ($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9, gen_random_uuid())) returning *`,
      [actor.orgId, code, email, name, raw.mobile || null, raw.department || null, raw.designation || null, actor.employeeId, raw.id ?? null])).rows[0];
  } catch (err: any) {
    if (err.code === '23505') throw invalid({ [String(err.constraint).includes('email') ? 'work_email' : 'code']: 'Already in use' });
    throw err;
  }
  await addRevision(db, actor, emp.id, a, raw.reason ?? 'Employee created');
  await audit(db, actor, { entityType: 'employee', entityId: emp.id, action: 'create', to: a.status, revision: 1, detail: { code, role: a.role } });
  return emp;
}

async function addRevision(db: Db, actor: Actor, employeeId: string, a: Awaited<ReturnType<typeof validateAccess>>, reason: string) {
  const seq = Number((await db.query('select coalesce(max(seq),0)+1 n from employee_access_revisions where employee_id=$1', [employeeId])).rows[0].n);
  await db.query(
    `insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from, assigned_client_ids, manager_scope_type, manager_scope_value, finance_direct_limit_paise, reason, changed_by)
     values ($1,$2,$3,$4,$5,coalesce($6::timestamptz, clock_timestamp()),$7,$8,$9,$10,$11,$12)`,
    [actor.orgId, employeeId, seq, a.role, a.status, a.eff, a.clients, a.scopeType, a.scopeValue, a.limit === null ? null : a.limit.toString(), reason, actor.employeeId]);
  await refreshCancellations(db, actor, employeeId);
  if (a.status === 'inactive' && (a.eff === null || a.eff <= new Date())) await db.query('select auth_revoke_sessions($1)', [employeeId]);
  await releaseReviews(db, actor);
  return seq;
}

/** An Administrator may change a person's work email. Their open sessions end (sign-in is tied to the email); you cannot change your own, so a typo can never lock the Administrator out. */
export async function updateEmployee(db: Db, actor: Actor, id: string, raw: EmployeeInput, opts: { accessChange?: boolean } = {}) {
  requireAbility(actor, 'employee.manage');
  const emp = (await db.query('select * from employees where id=$1 for update', [id])).rows[0];
  if (!emp) throw notFound();
  const e: FieldErrors = {};
  const newEmail = raw.work_email?.trim().toLowerCase();
  const emailChanged = newEmail !== undefined && newEmail !== emp.work_email;
  if (emailChanged) {
    if (!EMAIL_RE.test(newEmail)) e.work_email = 'Enter a valid work email';
    else if (id === actor.employeeId) e.work_email = 'You cannot change your own sign-in email';
    else if ((await db.query('select 1 from employees where work_email=$1', [newEmail])).rowCount) e.work_email = 'Already in use by another person';
  }
  if (raw.code !== undefined && raw.code.trim() !== emp.code) e.code = 'Employee code cannot be changed';
  if (raw.mobile) raw = { ...raw, mobile: tidy('mobile', raw.mobile.trim()) };
  if (raw.mobile && !PHONE_RE.test(raw.mobile)) e.mobile = 'Enter a valid 10-digit mobile number';
  if (raw.full_name !== undefined && !raw.full_name.trim()) e.full_name = 'Required';
  const cur = await currentAccess(db, id);
  const doAccess = opts.accessChange ?? raw.role !== undefined;
  let a: Awaited<ReturnType<typeof validateAccess>> | undefined;
  if (doAccess) {
    a = await validateAccess(db, { ...cur, ...raw }, cur ? { role: cur.role } : undefined);
    Object.assign(e, a.e);
    if (id === actor.employeeId && a.status === 'inactive') e.status = 'You cannot deactivate your own access';
    // the last active Administrator cannot be demoted or switched off, whoever asks
    if (cur?.role === 'administrator' && cur.status === 'active' && (a.role !== 'administrator' || a.status === 'inactive')) {
      const others = (await db.query(`select count(*)::int n from employees e join lateral (select role, status from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) x on true where e.id <> $1 and x.role='administrator' and x.status='active'`, [id])).rows[0].n;
      if (!others) e.role = 'This is the last active Administrator. Add another Administrator first.';
    }
  }
  if (Object.keys(e).length) throw invalid(e);
  if (emailChanged) {
    try { await db.query('update employees set work_email=$2 where id=$1', [id, newEmail]); }
    catch (err: any) { if (err.code === '23505') throw invalid({ work_email: 'Already in use by another person' }); throw err; }
    await db.query('select auth_revoke_sessions($1)', [id]);
    await audit(db, actor, { entityType: 'employee', entityId: id, action: 'email_change', from: emp.work_email, to: newEmail });
  }
  await db.query('update employees set full_name=coalesce($2,full_name), mobile=$3, department=$4, designation=$5 where id=$1',
    [id, raw.full_name?.trim() ?? null, raw.mobile ?? emp.mobile, raw.department ?? emp.department, raw.designation ?? emp.designation]);
  let seq: number | undefined;
  if (a) {
    seq = await addRevision(db, actor, id, a, raw.reason ?? 'Access updated');
    await audit(db, actor, { entityType: 'employee', entityId: id, action: 'access_change', from: cur?.status, to: a.status, reason: raw.reason, revision: seq,
      scope: { clients: a.clients }, detail: { role: a.role, effectiveFrom: a.eff ? a.eff.toISOString() : 'now' } });
  } else await audit(db, actor, { entityType: 'employee', entityId: id, action: 'update' });
  return { id, accessRevision: seq };
}

async function currentAccess(db: Db, id: string) {
  const r = (await db.query(`select role, status, assigned_client_ids, manager_scope_type, manager_scope_value, finance_direct_limit_paise from employee_access_revisions where employee_id=$1 and effective_from <= clock_timestamp() order by effective_from desc, seq desc limit 1`, [id])).rows[0];
  if (!r) return undefined;
  return { role: r.role as Role, status: r.status as string, assigned_client_ids: r.assigned_client_ids as string[], manager_scope_type: r.manager_scope_type ?? undefined, manager_scope_value: r.manager_scope_value ?? undefined,
    finance_direct_limit: r.finance_direct_limit_paise === null ? undefined : (BigInt(r.finance_direct_limit_paise) / 100n).toString() + '.' + String(BigInt(r.finance_direct_limit_paise) % 100n).padStart(2, '0') };
}

const CANCELLED = 'Scheduled change cancelled';
/** Changes still to come: at each future time only the newest entry counts, and a cancelling entry hides that time. */
export const upcoming = <T extends { seq: number; effective_from: Date; cancellation: boolean }>(history: T[], now = new Date()) =>
  [...history].sort((a, b) => b.seq - a.seq).filter((h, i, all) => h.effective_from > now && all.findIndex((x) => +x.effective_from === +h.effective_from) === i && !h.cancellation)
    .sort((a, b) => +a.effective_from - +b.effective_from);

/** Adds a marker at the time of revision `seq` that carries whatever applied just before it (no access for someone who had none). Revisions are never removed.
 *  The time is copied inside the database so its microseconds survive: a rounded copy would not tie with the entry it cancels. */
async function mark(db: Db, actor: Actor, employeeId: string, seq: number) {
  await db.query(
    `insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from, assigned_client_ids, manager_scope_type, manager_scope_value, finance_direct_limit_paise, reason, changed_by, cancellation)
     select t.org_id, t.employee_id, (select max(seq)+1 from employee_access_revisions where employee_id=$1), coalesce(k.role, t.role), coalesce(k.status, 'inactive'), t.effective_from,
            coalesce(k.assigned_client_ids, '{}'), k.manager_scope_type, k.manager_scope_value, k.finance_direct_limit_paise, $3, $4, true
       from employee_access_revisions t left join lateral (select * from employee_access_revisions p where p.employee_id=$1 and p.effective_from < t.effective_from order by p.effective_from desc, p.seq desc limit 1) k on true
      where t.employee_id=$1 and t.seq=$2`, [employeeId, seq, CANCELLED, actor.employeeId]);
}

/** A marker is a copy, so it goes stale when earlier access changes, and a stale one would hand old access back. Recompute every marker still to come, earliest first. */
async function refreshCancellations(db: Db, actor: Actor, employeeId: string) {
  const stale = (await db.query(
    `select seq from (select distinct on (effective_from) seq, effective_from, cancellation from employee_access_revisions where employee_id=$1 and effective_from > clock_timestamp() order by effective_from, seq desc) f
      where cancellation order by effective_from`, [employeeId])).rows;
  for (const r of stale) await mark(db, actor, employeeId, r.seq);
}

export async function cancelScheduledAccess(db: Db, actor: Actor, employeeId: string, seq: number) {
  requireAbility(actor, 'employee.manage');
  if (!(await db.query('select 1 from employee_access_revisions where employee_id=$1 and seq=$2 and not cancellation and effective_from > clock_timestamp()', [employeeId, seq])).rowCount) throw conflict('That change has already taken effect or no longer exists');
  await mark(db, actor, employeeId, seq);
  await refreshCancellations(db, actor, employeeId);
  await audit(db, actor, { entityType: 'employee', entityId: employeeId, action: 'access_change_cancelled', revision: seq });
}

export async function listEmployees(db: Db, actor: Actor) {
  requireAbility(actor, 'employee.manage');
  return (await db.query(
    `select e.*, a.role, a.status, a.effective_from, a.assigned_client_ids, a.manager_scope_type, a.manager_scope_value, a.finance_direct_limit_paise,
            (select count(*) from (select distinct on (r.effective_from) r.cancellation from employee_access_revisions r where r.employee_id = e.id and r.effective_from > clock_timestamp() order by r.effective_from, r.seq desc) f where not f.cancellation)::int as pending_changes
       from employees e left join lateral (select * from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) a on true
      order by e.code`)).rows;
}
export async function getEmployee(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'employee.manage');
  const e = (await db.query('select * from employees where id=$1', [id])).rows[0];
  if (!e) throw notFound();
  const history = (await db.query('select * from employee_access_revisions where employee_id=$1 order by seq desc', [id])).rows;
  return { employee: e, access: await currentAccess(db, id), history };
}

/** Issues a single-use invite link (72h). Local/staging has no SMTP: the link is returned and captured in outbox_emails. */
export async function inviteEmployee(db: Db, actor: Actor, id: string): Promise<{ token: string; email: string }> {
  requireAbility(actor, 'employee.manage');
  const emp = (await db.query('select * from employees where id=$1', [id])).rows[0];
  if (!emp) throw notFound();
  const cur = await currentAccess(db, id);
  if (!cur || cur.status !== 'active') throw conflict('Employee has no active access to invite');
  const token = randomToken();
  await db.query('select auth_issue_token($1,$2,$3,$4)', [id, sha256(token), 'invite', 72 * 60]);
  await audit(db, actor, { entityType: 'employee', entityId: id, action: 'invite' });
  return { token, email: emp.work_email };
}

/** Removes a person who has never done anything. Anyone with history is refused: block their access instead, so the record of who did what stays readable. */
export async function deleteEmployee(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'employee.manage');
  if (id === actor.employeeId) throw conflict('You cannot delete yourself');
  const emp = (await db.query('select code, full_name from employees where id=$1 for update', [id])).rows[0];
  if (!emp) throw notFound();
  const history = 'This person has history in the system, so they cannot be deleted. Remove their access instead.';
  if ((await db.query('select 1 from audit_events where actor_employee_id=$1 limit 1', [id])).rowCount) throw conflict(history);
  await db.query('savepoint del');
  try { await db.query('select td_delete_employee($1)', [id]); }
  catch (err: any) { await db.query('rollback to savepoint del'); if (err.code === '23503') throw conflict(history); throw err; }
  await audit(db, actor, { entityType: 'employee', entityId: id, action: 'delete', detail: { code: emp.code, name: emp.full_name } });
}

export { ROLES };
