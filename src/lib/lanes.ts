import type { Db } from './db';
import type { Actor } from './access';
import { invalid } from './errors';

/** A lane is the internal record behind an origin → destination pair (no screen of its own). It carries delivery days, POD days, distance and default consignee. */
export interface LaneDetails { transit_days?: number | null; pod_days?: number | null; distance_km?: string | null; default_consignee?: string | null; approval_region?: string | null; approval_location?: string | null }

/** Find the active lane for this pair, or create it. Details given here (not null/undefined) are written onto the lane. */
export async function ensureLane(db: Db, actor: Actor, originId: string, destinationId: string, d: LaneDetails = {}, overwrite = false): Promise<{ id: string; created: boolean }> {
  if (originId === destinationId) throw invalid({ destination_place_id: 'Origin and destination must differ' });
  const pl = (await db.query('select id, name, status, allowed_as from places where id = any($1::uuid[])', [[originId, destinationId]])).rows;
  const o = pl.find((p) => p.id === originId), t = pl.find((p) => p.id === destinationId);
  const e: Record<string, string> = {};
  if (!o || o.status !== 'active') e.origin_place_id = 'Select an active place'; else if (!['origin', 'both'].includes(o.allowed_as)) e.origin_place_id = 'This place is not allowed as an origin';
  if (!t || t.status !== 'active') e.destination_place_id = 'Select an active place'; else if (!['destination', 'both'].includes(t.allowed_as)) e.destination_place_id = 'This place is not allowed as a destination';
  if (Object.keys(e).length) throw invalid(e);
  // Without permission to edit rates a new rate row may only FILL a blank lane detail; changing one others rely on (delivery days, approval scope) needs Edit on client rates.
  const pick = (col: string, n: string) => (overwrite ? `coalesce(${n},${col})` : `coalesce(${col},${n})`);
  const set = (id: string) => db.query(`update routes set transit_days=${pick('transit_days', '$2')}, pod_days=${pick('pod_days', '$3')}, distance_km=${pick('distance_km', '$4')}, default_consignee=${pick('default_consignee', '$5')}, approval_region=${pick('approval_region', '$7')}, approval_location=${pick('approval_location', '$8')}, updated_by=$6, updated_at=now(), revision=revision+1
    where id=$1 and ($2::int is not null or $3::int is not null or $4::numeric is not null or $5::text is not null or $7::text is not null or $8::text is not null)`, [id, d.transit_days ?? null, d.pod_days ?? null, d.distance_km ?? null, d.default_consignee ?? null, actor.employeeId, d.approval_region ?? null, d.approval_location ?? null]);
  const have = (await db.query(`select id from routes where origin_place_id=$1 and destination_place_id=$2 and status='active' order by created_at limit 1`, [originId, destinationId])).rows[0];
  if (have) { await set(have.id); return { id: have.id, created: false }; }
  let name = `${o.name} → ${t.name}`;
  if ((await db.query('select 1 from routes where lower(name)=lower($1)', [name])).rowCount) name += ` (${Date.now().toString(36)})`; // an archived lane keeps its name
  const r = await db.query(`insert into routes (org_id, name, origin_place_id, destination_place_id, created_by, updated_by) values ($1,$2,$3,$4,$5,$5) returning id`, [actor.orgId, name, originId, destinationId, actor.employeeId]);
  await set(r.rows[0].id);
  return { id: r.rows[0].id, created: true };
}

/** A place tied to one client (a client's own taluka) can only be used on that client's trips and rates. */
export async function checkPlaceClient(db: Db, clientId: string | null | undefined, places: Record<string, string | null | undefined>): Promise<Record<string, string>> {
  const ids = Object.values(places).filter(Boolean) as string[];
  if (!ids.length) return {};
  const rows = (await db.query('select id, client_id from places where id = any($1::uuid[])', [ids])).rows;
  const e: Record<string, string> = {};
  for (const [field, id] of Object.entries(places)) { const p = rows.find((r) => r.id === id); if (p?.client_id && p.client_id !== clientId) e[field] = 'This place belongs to another client'; }
  return e;
}
