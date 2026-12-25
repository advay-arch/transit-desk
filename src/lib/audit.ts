import type { Db } from './db';
import type { Actor } from './access';

export interface AuditInput {
  entityType: string; entityId: string; action: string;
  from?: string | null; to?: string | null; reason?: string | null;
  scope?: Record<string, unknown>; revision?: number | null; requestId?: string | null; detail?: Record<string, unknown>;
}
export async function audit(db: Db, actor: Pick<Actor, 'orgId' | 'employeeId'> | { orgId: string; employeeId: null }, a: AuditInput) {
  await db.query(
    `insert into audit_events (org_id, actor_employee_id, entity_type, entity_id, action, from_state, to_state, reason, scope, revision, request_id, detail)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [actor.orgId, actor.employeeId, a.entityType, a.entityId, a.action, a.from ?? null, a.to ?? null, a.reason ?? null,
     JSON.stringify(a.scope ?? {}), a.revision ?? null, a.requestId ?? null, JSON.stringify(a.detail ?? {})]);
}

/** Retry-safe execution keyed by a stable request id. A replay returns the stored response and performs no writes. */
export async function idempotent<T>(db: Db, actor: Actor, requestId: string | undefined, action: string, fn: () => Promise<T>): Promise<T & { replayed?: boolean }> {
  if (!requestId) return (await fn()) as T & { replayed?: boolean };
  await db.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`${actor.orgId}:${requestId}`]);
  const prior = await db.query('select response, action from idempotency_keys where org_id=$1 and request_id=$2', [actor.orgId, requestId]);
  if (prior.rows[0]) {
    if (prior.rows[0].action !== action) throw new Error(`request id ${requestId} was used for a different action`);
    return { ...(prior.rows[0].response as T), replayed: true };
  }
  const out = await fn();
  await db.query('insert into idempotency_keys (org_id, request_id, action, response) values ($1,$2,$3,$4)',
    [actor.orgId, requestId, action, JSON.stringify(out, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))]);
  return out as T & { replayed?: boolean };
}
