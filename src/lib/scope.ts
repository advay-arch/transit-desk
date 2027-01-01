import type { Actor } from './access';

/** Server-side scope for any query over trips t (joined to routes r): client assignment plus Manager region/location/client scope. Same rules as listTrips/tripVisible. */
export function tripScope(actor: Actor, params: unknown[], t = 't', r = 'r'): string[] {
  const w: string[] = [];
  const add = (sql: string, v: unknown) => { params.push(v); w.push(sql.replace('?', `$${params.length}`)); };
  if (actor.assignedClientIds.length) add(`${t}.client_id = any(?)`, actor.assignedClientIds);
  if (actor.role === 'operations_manager') {
    const ty = actor.managerScopeType, val = actor.managerScopeValue;
    if (ty !== 'all') { // their scope, plus anything routed to them by name, raised by them or approved by them
      let scoped = 'false';
      const cond = ty === 'client' ? `${t}.client_id = ?` : ty === 'region' ? `lower(${r}.approval_region) = lower(?)` : ty === 'location' ? `lower(${r}.approval_location) = lower(?)` : null;
      if (cond && val) { params.push(val); scoped = cond.replace('?', `$${params.length}`); }
      params.push(actor.employeeId); w.push(`(${scoped} or $${params.length} in (${t}.review_manager_id, ${t}.created_by, ${t}.requisition_reviewed_by))`);
    }
  }
  return w;
}
/** Client-only scope for objects that belong to a client (invoices, receipts, notes). */
export function clientScope(actor: Actor, params: unknown[], col = 'client_id'): string[] {
  if (!actor.assignedClientIds.length) return [];
  params.push(actor.assignedClientIds); return [`${col} = any($${params.length})`];
}
