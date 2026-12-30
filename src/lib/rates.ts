import type { Db } from './db';
import { type Actor, clientInScope, requireAbility, isSelf } from './access';
import { forbidden, invalid, notFound } from './errors';
import { audit } from './audit';
import { istDate } from './time';
import { isNonCement } from './business';

export interface RateQuery { clientId: string; tripDate: string; at?: Date; vendorId?: string | null; routeId?: string | null; vehicleId?: string | null; rateLineId?: string | null; originId?: string | null; destinationId?: string | null; vehicleType?: string | null; businessType?: string | null; businessSubType?: string | null; category?: string | null }
export type RateSelection =
  | { status: 'selected'; rate: Record<string, any>; candidates: Record<string, any>[] }
  | { status: 'ambiguous'; rate: null; candidates: Record<string, any>[] }
  | { status: 'none'; rate: null; candidates: []; reason: string };

/**
 * Rate selection for a trip. A line applies when: active, same client, tripDate within [applicable_from, applicable_to],
 * activation_at <= `at` (IST clock condition), and every restriction it carries (vendor/route/vehicle) equals the trip's value.
 * Most specific (most restrictions) wins; equal coverage prefers the latest applicable_from; remaining ties are ambiguous
 * and the user must select explicitly (rateLineId).
 */
export async function selectRate(db: Db, actor: Actor, q: RateQuery): Promise<RateSelection> {
  requireAbility(actor, 'master.read');
  if (!clientInScope(actor, q.clientId)) throw forbidden('This client is outside your assigned scope');
  const at = q.at ?? new Date();
  // What the trip itself says, when the caller did not: its lane's places and its vehicle's type. NA on a rate line (empty) matches anything.
  const lane = q.routeId && (q.originId === undefined || q.destinationId === undefined) ? (await db.query('select origin_place_id o, destination_place_id d from routes where id=$1', [q.routeId])).rows[0] : null;
  const originId = q.originId ?? lane?.o ?? null, destinationId = q.destinationId ?? lane?.d ?? null;
  const vehicleType = q.vehicleType ?? (q.vehicleId ? (await db.query('select vehicle_type from vehicles where id=$1', [q.vehicleId])).rows[0]?.vehicle_type ?? null : null);
  let rows = (await db.query(
    `select r.* from rate_lines r join clients c on c.id = r.client_id
      where r.client_id = $1 and r.status = 'active' and c.status = 'active' and r.approval_status = 'approved'
        and not exists (select 1 from rate_lines s where s.supersedes_id = r.id and s.status = 'active' and s.approval_status = 'approved' and s.applicable_from <= $2 and s.activation_at <= $3)
        and r.applicable_from <= $2 and (r.applicable_to is null or r.applicable_to >= $2)
        and r.activation_at <= $3
        and (r.vendor_id is null or r.vendor_id is not distinct from $4)
        and (r.route_id is null or r.route_id is not distinct from $5)
        and (r.vehicle_id is null or r.vehicle_id is not distinct from $6)
        and ($7::uuid is null or r.origin_place_id is null or r.origin_place_id = $7)
        and ($8::uuid is null or r.destination_place_id is null or r.destination_place_id = $8)
        and ($9::text is null or r.vehicle_type is null or lower(r.vehicle_type) = lower($9))
        and ($10::text is null or r.business_type is null or lower(r.business_type) = lower($10))
        and ($11::text is null or r.business_sub_type is null or lower(r.business_sub_type) = lower($11))`,
    [q.clientId, q.tripDate, at, q.vendorId ?? null, q.routeId ?? null, q.vehicleId ?? null, originId, destinationId, vehicleType, q.businessType ?? null, q.businessSubType ?? null])).rows;
  // The trip's goods category settles a client that has both cement and non-cement rates on a lane.
  if (q.category === 'cement') rows = rows.filter((r) => !isNonCement(r.business_type));
  else if (q.category === 'non_cement' && rows.some((r) => isNonCement(r.business_type))) rows = rows.filter((r) => isNonCement(r.business_type));
  const score = (r: any) => (r.vendor_id ? 1 : 0) + (r.route_id ? 1 : 0) + (r.vehicle_id ? 1 : 0) + (r.route_id ? 0 : (r.origin_place_id ? 1 : 0) + (r.destination_place_id ? 1 : 0)) + (r.vehicle_type ? 1 : 0) + (r.business_type ? 1 : 0) + (r.business_sub_type ? 1 : 0);
  rows.sort((a, b) => score(b) - score(a) || (a.applicable_from < b.applicable_from ? 1 : a.applicable_from > b.applicable_from ? -1 : 0) || +new Date(b.activation_at) - +new Date(a.activation_at));
  if (q.rateLineId) {
    const hit = rows.find((r) => r.id === q.rateLineId);
    return hit ? { status: 'selected', rate: hit, candidates: rows } : { status: 'none', rate: null, candidates: [], reason: 'The selected rate line is not eligible for this client, date and time' };
  }
  if (!rows.length) {
    const any = await db.query(`select count(*)::int n from rate_lines where client_id=$1 and status='active'`, [q.clientId]);
    return { status: 'none', rate: null, candidates: [], reason: any.rows[0].n ? `No eligible rate: no approved rate for this client covers this route on ${q.tripDate}. Add one under Rates (or check its From date and approval), then try again.` : 'This client has no configured rate' };
  }
  const top = rows[0];
  const tied = rows.filter((r) => score(r) === score(top) && r.applicable_from === top.applicable_from && +new Date(r.activation_at) === +new Date(top.activation_at));
  if (tied.length > 1) return { status: 'ambiguous', rate: null, candidates: tied };
  return { status: 'selected', rate: top, candidates: rows };
}

/** Clients that have no rate eligible right now (shown on the Clients list and dashboard). */
export async function clientsWithoutCurrentRate(db: Db, actor: Actor, at: Date = new Date()): Promise<{ id: string; name: string }[]> {
  requireAbility(actor, 'master.read');
  const today = istDate(at);
  const p: any[] = [today, at];
  let scope = '';
  if (actor.assignedClientIds.length) { p.push(actor.assignedClientIds); scope = `and c.id = any($3)`; }
  return (await db.query(
    `select c.id, c.name from clients c where c.status='active' ${scope}
       and not exists (select 1 from rate_lines r where r.client_id=c.id and r.status='active' and r.approval_status='approved' and r.applicable_from <= $1
                       and (r.applicable_to is null or r.applicable_to >= $1) and r.activation_at <= $2)
     order by c.name`, p)).rows;
}

export async function ratesForClient(db: Db, actor: Actor, clientId: string, includeArchived = false) {
  requireAbility(actor, 'master.read');
  if (!clientInScope(actor, clientId)) throw forbidden('This client is outside your assigned scope');
  return (await db.query(`select * from rate_lines where client_id=$1 ${includeArchived ? '' : `and status='active'`} order by applicable_from desc, activation_at desc`, [clientId])).rows;
}

/** Rate lines are keyed by Invoicing and approved by Finance or Administrator, never by the person who keyed them. Only approved lines are used for quotes. */
export async function approveRate(db: Db, actor: Actor, id: string, decision: 'approved' | 'rejected', note?: string) {
  requireAbility(actor, 'rate.approve');
  const r = (await db.query('select * from rate_lines where id=$1 for update', [id])).rows[0];
  if (!r) throw notFound();
  if (isSelf(actor, r.created_by) || isSelf(actor, r.updated_by)) throw forbidden('A rate line must be approved by someone other than the person who keyed or last changed it');
  if (r.approval_status !== 'pending') throw invalid({ approval: `Rate line is already ${r.approval_status}` });
  if (decision === 'rejected' && !note?.trim()) throw invalid({ reason: 'A reason is required to reject' });
  const u = (await db.query(`update rate_lines set approval_status=$2, approved_by=$3, approved_at=now(), approval_note=$4 where id=$1 returning *`, [id, decision, actor.employeeId, note?.trim() || null])).rows[0];
  await audit(db, actor, { entityType: 'rate_line', entityId: id, action: 'approval', from: 'pending', to: decision, reason: note, scope: { clientId: r.client_id } });
  return u;
}
