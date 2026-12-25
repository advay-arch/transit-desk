import type { Actor } from './access';

/** Server-side scope for any query over trips t (joined to routes r): client assignment plus Manager region/location/client scope. Same rules as listTrips/tripVisible. */
export function tripScope(actor: Actor, params: unknown[], t = 't', r = 'r'): string[] {
  const w: string[] = [];
  const add = (sql: string, v: unknown) => { params.push(v); w.push(sql.replace('?', `$${params.length}`)); };
  if (actor.assignedClientIds.length) add(`${t}.client_id = any(?)`, actor.assignedClientIds);
  if (actor.role === 'operations_manager') {
    const ty = actor.managerScopeType, val = actor.managerScopeValue;
    if (ty === 'all') { /* all within client scope */ }
    else if (ty === 'client' && val) add(`${t}.client_id = ?`, val);
    else if (ty === 'region' && val) add(`lower(${r}.approval_region) = lower(?)`, val);
    else if (ty === 'location' && val) add(`lower(${r}.approval_location) = lower(?)`, val);
    else w.push('false');
  }
  return w;
}
/** Client-only scope for objects that belong to a client (invoices, receipts, notes). */
export function clientScope(actor: Actor, params: unknown[], col = 'client_id'): string[] {
  if (!actor.assignedClientIds.length) return [];
  params.push(actor.assignedClientIds); return [`${col} = any($${params.length})`];
}
