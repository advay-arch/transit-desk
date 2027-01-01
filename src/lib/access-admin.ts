import type { Db } from './db';
import { ABILITIES, ROLES, SELECTABLE_ROLES, ROLE_LABEL, granted, loadActor, requireAbility, type Ability, type Actor, type Role } from './access';
import { updateEmployee } from './employees';
import { releaseReviews } from './trips';
import { CATALOGUE } from './ability-catalogue';
import { OPENS } from './access-matrix';
import { audit } from './audit';
import { AppError, invalid, notFound } from './errors';

const KEYS = Object.keys(CATALOGUE);
const isDefault = (role: Role, k: string) => (ABILITIES[k as keyof typeof ABILITIES] as readonly Role[]).includes(role);
const known = (picked: string[]) => { const bad = picked.filter((k) => !(k in CATALOGUE)); if (bad.length) throw invalid({ ability: `Unknown permission: ${bad[0]}` }); return new Set(picked); };

/** What a role gets: the built-in default, changed by the Administrator's preset edits. */
export async function rolePreset(db: Db, role: Role): Promise<Record<string, boolean>> {
  const ov = new Map((await db.query('select ability, allowed from role_abilities where role=$1', [role])).rows.map((r: any) => [r.ability, r.allowed as boolean]));
  return Object.fromEntries(KEYS.map((k) => [k, ov.has(k) ? ov.get(k)! : isDefault(role, k)]));
}
/** A person's own exceptions to their role's preset. */
export async function personExceptions(db: Db, employeeId: string): Promise<Record<string, boolean>> {
  return Object.fromEntries((await db.query('select ability, allowed from employee_abilities where employee_id=$1', [employeeId])).rows.map((r: any) => [r.ability, r.allowed]));
}

export async function saveRolePreset(db: Db, actor: Actor, role: Role, picked: string[], reason?: string) {
  requireAbility(actor, 'employee.manage');
  if (!ROLES.includes(role) || role === 'administrator') throw invalid({ role: 'The Administrator always has every permission' });
  const want = known(picked); const before = await rolePreset(db, role); const added: string[] = []; const removed: string[] = [];
  const clear: string[] = []; const put: [string, boolean][] = [];
  for (const k of KEYS) {
    const on = want.has(k); if (on === before[k]) continue; (on ? added : removed).push(k);
    if (on === isDefault(role, k)) clear.push(k); else put.push([k, on]);
  }
  // two statements however many switches: one query per switch times out against a remote database
  if (clear.length) await db.query('delete from role_abilities where role=$1 and ability = any($2)', [role, clear]);
  if (put.length) await db.query(`insert into role_abilities (org_id, role, ability, allowed, set_by) select $1,$2,x.k,x.v,$3 from unnest($4::text[], $5::boolean[]) x(k, v) on conflict (org_id, role, ability) do update set allowed=excluded.allowed, set_by=excluded.set_by, set_at=now()`, [actor.orgId, role, actor.employeeId, put.map((x) => x[0]), put.map((x) => x[1])]);
  if (removed.includes('trip.review')) await releaseReviews(db, actor);
  if (added.length || removed.length) await audit(db, actor, { entityType: 'role_preset', entityId: actor.orgId, action: 'change', reason, detail: { role, added, removed } });
  return { added, removed };
}
export async function resetRolePreset(db: Db, actor: Actor, role: Role) {
  requireAbility(actor, 'employee.manage');
  await db.query('delete from role_abilities where role=$1', [role]);
  await releaseReviews(db, actor);
  await audit(db, actor, { entityType: 'role_preset', entityId: actor.orgId, action: 'reset', detail: { role } });
}

async function target(db: Db, id: string) {
  const e = (await db.query('select id from employees where id=$1', [id])).rows[0]; if (!e) throw notFound();
  return loadActor(db, id).catch(() => null);
}
/** Stores only what differs from the person's role preset, so "reset" is just clearing the list. */
export async function savePersonAccess(db: Db, actor: Actor, employeeId: string, picked: string[], reason?: string) {
  requireAbility(actor, 'employee.manage');
  const t = await target(db, employeeId); if (!t) throw invalid({ role: 'This person has no access yet' });
  if (t.role === 'administrator') throw invalid({ role: 'The Administrator always has every permission' });
  const want = known(picked); const preset = await rolePreset(db, t.role); const before = await personExceptions(db, employeeId); const added: string[] = []; const removed: string[] = [];
  const clear: string[] = []; const put: [string, boolean][] = [];
  for (const k of KEYS) {
    const on = want.has(k); const now = k in before ? before[k] : preset[k]; if (on !== now) (on ? added : removed).push(k);
    // an action would reopen a screen switched off here, so that "off" has to be written down, not left to the default
    const reopens = !on && (OPENS[k as Ability] ?? []).some((o) => want.has(o));
    if (on === preset[k] && !reopens) { if (k in before) clear.push(k); }
    else if (before[k] !== on) put.push([k, on]);
  }
  if (clear.length) await db.query('delete from employee_abilities where employee_id=$1 and ability = any($2)', [employeeId, clear]);
  if (put.length) await db.query(`insert into employee_abilities (org_id, employee_id, ability, allowed, reason, set_by) select $1,$2,x.k,x.v,$3,$4 from unnest($5::text[], $6::boolean[]) x(k, v) on conflict (employee_id, ability) do update set allowed=excluded.allowed, reason=excluded.reason, set_by=excluded.set_by, set_at=now()`, [actor.orgId, employeeId, reason ?? null, actor.employeeId, put.map((x) => x[0]), put.map((x) => x[1])]);
  if (removed.includes('trip.review')) await releaseReviews(db, actor);
  if (added.length || removed.length) await audit(db, actor, { entityType: 'employee_access', entityId: employeeId, action: 'abilities', reason, detail: { added, removed } });
  return { added, removed };
}
export async function resetPersonAccess(db: Db, actor: Actor, employeeId: string) {
  requireAbility(actor, 'employee.manage'); await target(db, employeeId);
  await db.query('delete from employee_abilities where employee_id=$1', [employeeId]);
  await releaseReviews(db, actor);
  await audit(db, actor, { entityType: 'employee_access', entityId: employeeId, action: 'abilities_reset', detail: {} });
}

const active = `from employees e join lateral (select role, status from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) a on true where a.status='active' and a.role <> 'administrator'`;

/** Everything the Access Control Levels grid shows: each active person and each job type, with what is switched on. */
export async function accessSnapshot(db: Db, actor: Actor) {
  requireAbility(actor, 'employee.manage');
  const people: { id: string; name: string; role: Role; on: Ability[] }[] = [];
  for (const p of (await db.query(`select e.id, e.full_name name, a.role ${active} order by e.full_name`)).rows as { id: string; name: string; role: Role }[]) {
    const who = await loadActor(db, p.id);
    people.push({ ...p, on: (KEYS as Ability[]).filter((k) => granted(who, k)) });
  }
  const roles: { role: Role; count: number; on: Ability[]; builtin: Ability[] }[] = [];
  for (const role of SELECTABLE_ROLES) {
    const preset = await rolePreset(db, role);
    roles.push({ role, count: people.filter((p) => p.role === role).length, on: (KEYS as Ability[]).filter((k) => preset[k]), builtin: (KEYS as Ability[]).filter((k) => isDefault(role, k)) });
  }
  return { people, roles };
}

export interface AccessChanges { people?: { id: string; role?: Role; scope?: 'all'; set: Record<string, boolean> }[]; roles?: { role: Role; set: Record<string, boolean> }[] }

/** Applies only the cells that were changed, to many people and job types at once. Runs inside the caller's transaction: all or nothing. */
export async function saveAccessChanges(db: Db, actor: Actor, changes: AccessChanges, reason?: string) {
  requireAbility(actor, 'employee.manage');
  const onFor = (base: Record<string, boolean>, set: Record<string, boolean>) => { known(Object.keys(set)); return Object.entries({ ...base, ...set }).filter(([, v]) => v === true).map(([k]) => k); };
  const roles = changes.roles ?? []; const people = changes.people ?? [];
  for (const r of roles) await saveRolePreset(db, actor, r.role, onFor(await rolePreset(db, r.role), r.set), reason); // job types first: people build on them
  for (const p of people) {
    const row = (await db.query(`select e.full_name name, a.role ${active} and e.id=$1`, [p.id])).rows[0];
    if (!row) throw invalid({ person: 'Only active people below Administrator can be changed here' });
    try {
      if (p.role && p.role !== row.role) {
        if (!SELECTABLE_ROLES.includes(p.role)) throw invalid({ role: `${ROLE_LABEL[p.role] ?? p.role} cannot be given here` });
        await updateEmployee(db, actor, p.id, { role: p.role, reason: reason ?? 'Access Control Levels', ...(p.role === 'operations_manager' ? { manager_scope_type: p.scope } : {}), ...(p.role === 'finance_head' ? {} : { finance_direct_limit: '' }) });
      }
      if (Object.keys(p.set).length) {
        const who = await loadActor(db, p.id);
        await savePersonAccess(db, actor, p.id, onFor(Object.fromEntries((KEYS as Ability[]).map((k) => [k, granted(who, k)])), p.set), reason);
      }
    } catch (e) {
      if (e instanceof AppError) throw invalid({ person: `${row.name}: ${Object.values(e.fields)[0] ?? e.message}` }, `${row.name}: ${Object.values(e.fields)[0] ?? e.message}`);
      throw e;
    }
  }
  return { people: people.length, roles: roles.length };
}

/** Who reports to whom, as a tree: people with no manager at the top. A person with several managers appears under each. */
export async function reportingTree(db: Db) {
  const people = (await db.query(`select e.id, e.full_name name, a.role from employees e left join lateral (select role, status from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) a on true where a.status='active' order by e.full_name`)).rows as { id: string; name: string; role: Role }[];
  const links = (await db.query('select employee_id, manager_id from reporting_managers')).rows as { employee_id: string; manager_id: string }[];
  const kids = new Map<string, string[]>(); links.forEach((l) => kids.set(l.manager_id, [...(kids.get(l.manager_id) ?? []), l.employee_id]));
  const byId = new Map(people.map((p) => [p.id, p])); const hasManager = new Set(links.filter((l) => byId.has(l.manager_id)).map((l) => l.employee_id)); // a manager who has left no longer hides their team
  type Node = { id: string; name: string; role: Role; reports: Node[] };
  const build = (id: string, seen: string[]): Node => ({ ...byId.get(id)!, reports: (kids.get(id) ?? []).filter((k) => byId.has(k) && !seen.includes(k)).map((k) => build(k, [...seen, id])) });
  return { roots: people.filter((p) => !hasManager.has(p.id)).map((p) => build(p.id, [])), people };
}
