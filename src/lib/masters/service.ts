import { isNonCement } from '../business';
import { rupeesToPaise } from '../money';
import { istDate } from '../time';
import { randomBytes } from 'crypto';
import { ensureLane, checkPlaceClient } from '../lanes';
import type { Db } from '../db';
import { type Ability, type Actor, requireAbility, requireClientScope, clientInScope, can, isAdmin } from '../access';
import { AppError, conflict, forbidden, invalid, notFound, type FieldErrors } from '../errors';
import { audit, idempotent } from '../audit';
import { consumeEditAuthorisation, liveAuthorisation } from '../work';
import { MASTERS, addAbility, deleteAbility, masterDef, parseInput, tidy, type MasterDef, nonCementSkipped } from './registry';
import { STANDARD_PLACES, STANDARD_TRUCK_TYPES } from './standard-lists';

export type Row = Record<string, any>;

const FROZEN_AFTER_ACTIVATION_EXCEPT = new Set(['signed_ref', 'order_type', 'onboarding_recovery_terms', 'supersedes_id', 'origin_address', 'destination_address', 'origin_gstin', 'destination_gstin']);

function uniqueFieldError(def: MasterDef, e: any): FieldErrors {
  const c: string = e.constraint ?? '';
  const key = c.includes('code') ? 'supplier_code' : c.includes('ref') ? 'line_ref' : c.includes('number') ? 'number' : def.nameField;
  return { [key]: def.entity === 'place' ? 'This place already exists in that state' : 'Already exists' };
}

async function snapshot(db: Db, actor: Actor, def: MasterDef, row: Row, reason?: string | null) {
  await db.query(
    `insert into master_revisions (org_id, entity_type, entity_id, revision, snapshot, changed_by, reason) values ($1,$2,$3,$4,$5,$6,$7)`,
    [actor.orgId, def.entity, row.id, row.revision, JSON.stringify(row), actor.employeeId, reason ?? null]);
}

export async function loadRow(db: Db, def: MasterDef, id: string, forUpdate = false): Promise<Row | undefined> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return undefined;
  const r = await db.query(`select * from ${def.table} where id = $1 ${forUpdate ? 'for update' : ''}`, [id]);
  return r.rows[0];
}

/** Referenced records must exist in this org and be active (archived records stay readable but cannot be newly selected). */
/** Operations never sees or keys a vendor's PAN, whatever switches they hold, nor the GSTIN, which has the PAN inside it. */
export const seesPan = (actor: Actor) => !actor.role.startsWith('operations_');
const TAX_IDS = ['pan', 'gstin'];
/** Meaningless to enter without the GSTIN, so Operations only reads these. */
const GST_KEYS = ['gst_registered', 'gst_registration_date', 'gst_billing', 'gst_effective_from'];
/** What the vendor is paid, on a contract rate. Whoever may not enter costs (Invoicing) still reads these. */
const COST_KEYS = ['vendor_payable_paise', 'vendor_rate_per_tonne_paise', 'vendor_rate_per_trip_paise', 'vendor_rent_paise', 'vendor_maint_per_km_paise'];
const readsOnly = (actor: Actor, def: MasterDef): string[] => def.entity === 'vendor' && !seesPan(actor) ? GST_KEYS : def.entity === 'rate_line' && !can(actor, 'trip.cost.view') ? COST_KEYS : [];
const hideTaxIds = (actor: Actor, def: MasterDef, row: Row): Row => (def.entity !== 'vendor' || seesPan(actor) ? row : Object.fromEntries(Object.entries(row).filter(([k]) => !TAX_IDS.includes(k))));
/** The form this person gets: what they may not enter is locked on a saved record and left out of a new one. */
export function defFor(actor: Actor, def: MasterDef, adding = false): MasterDef {
  const locked = readsOnly(actor, def); if (!locked.length) return def;
  let section: string | undefined; // the first field shown of a section carries its heading
  const fields: MasterDef['fields'] = [];
  for (const f of def.fields) {
    section = f.section ?? section;
    if ((def.entity === 'vendor' && TAX_IDS.includes(f.key)) || (adding && locked.includes(f.key))) continue;
    const head = section; section = undefined;
    fields.push({ ...f, section: head, ...(locked.includes(f.key) ? { readOnlyOnEdit: true } : {}) });
  }
  return { ...def, fields };
}
/** The same limits on what is sent, however it is sent. A locked box sends nothing, which changes nothing. */
function onlyAllowed(actor: Actor, def: MasterDef, raw: Row, existing?: Row): Row {
  const locked = readsOnly(actor, def); if (!locked.length) return raw;
  const given = (k: string) => String(raw[k] ?? '').trim();
  const errors: FieldErrors = {}; const out = { ...raw };
  if (def.entity === 'vendor') {
    for (const k of TAX_IDS) { if (given(k)) errors[k] = 'Operations cannot enter a vendor PAN or GST number. Leave it empty; Finance or Invoicing adds it'; delete out[k]; }
    const yes = (s: string) => (/^(false|no|off|0|)$/i.test(s) ? '' : /^(true|yes|on|1)$/i.test(s) ? 'yes' : s);
    for (const k of locked) { if (k in raw && yes(given(k)) !== yes(String(existing?.[k] ?? '')) && !(existing && !given(k))) errors[k] = 'Operations does not change the GST details; Finance or Invoicing does'; delete out[k]; }
  } else for (const k of locked) {
    if (given(k) && !(existing && rupeesToPaise(given(k))?.toString() === String(existing[k] ?? ''))) errors[k] = 'Invoicing does not enter vendor costs. Leave it empty: the Operations Manager enters the cost when approving the trip';
    delete out[k];
  }
  if (Object.keys(errors).length) throw invalid(errors);
  return out;
}

/** Turned-down work is corrected and sent again by whoever created it, even if they cannot edit other records. */
export const sentBackTo = (actor: Actor, entity: string, row: Row): boolean => row.created_by === actor.employeeId && can(actor, addAbility(masterDef(entity)))
  && ((entity === 'rate_line' && row.approval_status === 'rejected') || (entity === 'vendor' && row.kyc_status === 'rejected'));

async function checkRefs(db: Db, def: MasterDef, values: Row, existing?: Row): Promise<FieldErrors> {
  const errors: FieldErrors = {};
  for (const f of def.fields) {
    if (f.type !== 'ref' || !f.refEntity || values[f.key] == null) continue;
    if (existing && existing[f.key] === values[f.key]) continue; // unchanged references to now-archived records are tolerated
    const t = masterDef(f.refEntity);
    const r = await db.query(`select status from ${t.table} where id = $1`, [values[f.key]]);
    if (!r.rows[0]) errors[f.key] = 'Record not found';
    else if (r.rows[0].status === 'archived') errors[f.key] = 'This record is blocked and cannot be selected';
  }
  return errors;
}

/** A managed-list field (vehicle type) takes the list's own spelling, matched without letter case; a name not on the list is refused. */
async function resolveLookups(db: Db, def: MasterDef, values: Row, existing?: Row): Promise<FieldErrors> {
  const errors: FieldErrors = {};
  for (const f of def.fields) {
    if (f.type !== 'lookup' || values[f.key] == null) continue;
    if (f.key === 'business_sub_type') continue; // checked against its business type below
    if (existing && String(existing[f.key] ?? '').toLowerCase() === String(values[f.key]).toLowerCase()) { values[f.key] = existing[f.key]; continue; } // unchanged legacy value tolerated
    const t = masterDef(f.lookupEntity!);
    const r = (await db.query(`select name from ${t.table} where lower(name) = lower($1) and status = 'active'`, [values[f.key]])).rows[0];
    if (r) values[f.key] = r.name; else errors[f.key] = `"${values[f.key]}" is not in the ${t.label.toLowerCase()} list. Add it under Records, ${t.plural}.`;
  }
  return errors;
}

/** A sub type must be one of the chosen business type's. Sub types made before types had children (no parent) match any type. */
async function checkSubType(db: Db, merged: Row, values: Row, existing?: Row): Promise<FieldErrors> {
  const sub = merged.business_sub_type, type = merged.business_type;
  const same = (k: string) => existing && String(existing[k] ?? '').toLowerCase() === String(merged[k] ?? '').toLowerCase();
  if (sub == null || (same('business_type') && same('business_sub_type'))) return {};
  if (!type) return { business_type: 'Choose the business type this sub type belongs to' };
  const r = (await db.query(`select s.name from business_sub_types s left join business_types t on t.id = s.business_type_id
    where lower(s.name) = lower($1) and s.status = 'active' and (t.id is null or lower(t.name) = lower($2)) order by t.id nulls last limit 1`, [sub, type])).rows[0];
  if (!r) return { business_sub_type: `"${sub}" is not a sub type of ${type}. Add it on that business type.` };
  values.business_sub_type = r.name;
  return {};
}

/** Non-cement: the skipped fields are never cleared by a form that does not show them, and a new rate applies from today. */
function nonCementRate(def: MasterDef, raw: Row, existing?: Row): Row {
  if (def.entity !== 'rate_line' || !isNonCement(raw.business_type ?? existing?.business_type)) return raw;
  const out = { ...raw };
  for (const k of nonCementSkipped(def)) if (String(out[k] ?? '').trim() === '') delete out[k];
  if (!existing) {
    out.applicable_from ??= istDate(new Date());
    if (!String(out.revenue_paise ?? '').trim() && !String(out.customer_rate_per_tonne_paise ?? '').trim()) throw invalid({ revenue_paise: 'Enter the revenue, per tonne or per trip' });
  }
  return out;
}

/** Administrator or the list's owner loads the standard places or truck types; anything already there (any letter case) is left alone. */
export async function loadStandardList(db: Db, actor: Actor, entity: string): Promise<{ added: number; skipped: number }> {
  const def = masterDef(entity);
  requireAbility(actor, addAbility(def));
  const items: any[] | null = entity === 'place' ? STANDARD_PLACES : entity === 'truck_type' ? STANDARD_TRUCK_TYPES.map((name) => ({ name })) : null;
  if (!items) throw invalid({ name: 'No standard list for this master' });
  const r = await db.query(entity === 'place'
    ? `insert into places (org_id, name, state, district, kind, allowed_as, created_by, updated_by) select $1, n, s, d, k, 'both', $2, $2 from unnest($3::text[], $4::text[], $5::text[], $6::text[]) as t(n, s, d, k) on conflict (org_id, lower(name), lower(state)) do nothing`
    : `insert into truck_types (org_id, name, created_by, updated_by) select $1, n, $2, $2 from unnest($3::text[]) as t(n) on conflict (org_id, lower(name)) do nothing`,
    entity === 'place' ? [actor.orgId, actor.employeeId, items.map((i) => i.name), items.map((i) => i.state), items.map((i) => i.district), items.map((i) => i.kind)] : [actor.orgId, actor.employeeId, items.map((i) => i.name)]);
  // Places loaded before districts existed get their district filled in; a district someone typed is never overwritten.
  if (entity === 'place') await db.query(`update places p set district = t.d from unnest($2::text[], $3::text[], $4::text[]) as t(n, d, s) where p.org_id = $1 and lower(p.name) = lower(t.n) and lower(p.state) = lower(t.s) and p.district is null and t.d is not null`, [actor.orgId, items.map((i) => i.name), items.map((i) => i.district), items.map((i) => i.state)]);
  const added = r.rowCount ?? 0;
  await audit(db, actor, { entityType: entity, entityId: actor.orgId, action: 'load_standard_list', scope: {}, detail: { added, skipped: items.length - added } });
  return { added, skipped: items.length - added };
}

/** A rate row names From and To; the lane record behind the pair is found or created. Only the Administrator can change lane details that are already set; everyone else only fills blanks. */
async function resolveLane(db: Db, actor: Actor, merged: Row, out: Row) {
  const o = merged.origin_place_id ?? null, d = merged.destination_place_id ?? null;
  // Origin and destination may each be NA. A lane record exists only when both are given.
  if (!o || !d) {
    const pe = await checkPlaceClient(db, merged.client_id, { origin_place_id: o, destination_place_id: d }); if (Object.keys(pe).length) throw invalid(pe);
    if (merged.route_id) out.route_id = null; return;
  }
  const pe = await checkPlaceClient(db, merged.client_id, { origin_place_id: o, destination_place_id: d }); if (Object.keys(pe).length) throw invalid(pe);
  const lane = await ensureLane(db, actor, o, d, { transit_days: merged.transit_days ?? null, pod_days: merged.pod_days ?? null, distance_km: merged.distance_km ?? null, default_consignee: merged.default_consignee ?? null, approval_region: merged.approval_region ?? null, approval_location: merged.approval_location ?? null }, isAdmin(actor));
  await audit(db, actor, { entityType: 'route', entityId: lane.id, action: 'lane_details_via_rate', scope: {}, detail: { rate_line: merged.line_ref ?? null } });
  out.route_id = lane.id;
}

async function entityRules(db: Db, actor: Actor, def: MasterDef, merged: Row, existing?: Row): Promise<FieldErrors> {
  const e: FieldErrors = {};
  if (def.entity === 'route') {
    const [o, d] = await Promise.all([
      db.query('select allowed_as, state from places where id=$1', [merged.origin_place_id]),
      db.query('select allowed_as from places where id=$1', [merged.destination_place_id])]);
    if (o.rows[0] && !['origin', 'both'].includes(o.rows[0].allowed_as)) e.origin_place_id = 'This place is not allowed as an origin';
    if (d.rows[0] && !['destination', 'both'].includes(d.rows[0].allowed_as)) e.destination_place_id = 'This place is not allowed as a destination';
    if (merged.origin_place_id && merged.origin_place_id === merged.destination_place_id) e.destination_place_id = 'Origin and destination must differ';
  }
  if (def.entity === 'vehicle') {
    const pv = (await db.query('select name, gst_registered, gst_billing from vendors where id=$1', [merged.primary_vendor_id])).rows[0];
    if (pv && pv.gst_billing && !pv.gst_registered && existing?.primary_vendor_id !== merged.primary_vendor_id) e.primary_vendor_id = `${pv.name} is a billing-only vendor and owns no vehicles. Choose the vehicle\u2019s owner here; ${pv.name} can be the allocating vendor`;
    if (merged.allocated_by_other) {
      if (pv?.gst_registered) e.allocated_by_other = 'The primary vendor is GST registered, so no other vendor is needed. Untick this box';
      if (merged.allocating_vendor_id && (!existing || existing.allocating_vendor_id !== merged.allocating_vendor_id)) {
        const av = (await db.query('select gst_billing from vendors where id=$1', [merged.allocating_vendor_id])).rows[0];
        if (av && !av.gst_billing) e.allocating_vendor_id = 'This vendor is not ticked \u201cVendor issues GST bills\u201d. Tick it on their page, or choose another vendor';
      }
    }
    if (merged.default_driver_id) {
      const dr = (await db.query('select vendor_id from drivers where id=$1', [merged.default_driver_id])).rows[0];
      const billing = merged.allocated_by_other ? merged.allocating_vendor_id : merged.primary_vendor_id;
      if (dr?.vendor_id && dr.vendor_id !== merged.primary_vendor_id && dr.vendor_id !== billing) e.default_driver_id = 'Driver belongs to a different vendor';
    }
  }
  if (def.entity === 'vendor' && existing && merged.gst_billing && !merged.gst_registered) {
    if ((await db.query(`select 1 from vehicles where primary_vendor_id=$1 and status='active' limit 1`, [existing.id])).rowCount) e.gst_billing = 'This vendor owns vehicles, so it is not billing-only. Also tick \u201cGST registered\u201d and enter the GSTIN';
  }
  if (def.entity === 'rate_line') {
    if (merged.business_model === 'monthly_rental' && merged.revenue_paise == null && merged.customer_rent_paise == null) {
      /* allowed: stored for reference, per-trip input is supplied at trip time */
    }
    if (merged.vehicle_id) {
      const ve = (await db.query('select primary_vendor_id, allocating_vendor_id, allocated_by_other from vehicles where id=$1', [merged.vehicle_id])).rows[0];
      if (ve && merged.vendor_id && merged.vendor_id !== ve.primary_vendor_id && merged.vendor_id !== ve.allocating_vendor_id) e.vendor_id = 'Vendor does not match the dedicated vehicle';
    }
  }
  return e;
}

/** Admin's word is final: an Administrator edit locks those fields; anyone else changing them is refused. */
export async function adminGuard(db: Db, actor: Actor, entity: string, id: string, fields: string[]) {
  if (!fields.length) return;
  if (isAdmin(actor)) {
    await db.query(`insert into admin_locks (org_id, entity_type, entity_id, field, locked_by) select $1,$2,$3,f,$5 from unnest($4::text[]) f on conflict do nothing`, [actor.orgId, entity, id, fields, actor.employeeId]);
    return;
  }
  const held = (await db.query('select field from admin_locks where entity_type=$1 and entity_id=$2 and field = any($3)', [entity, id, fields])).rows.map((r) => r.field as string);
  if (held.length) throw invalid(Object.fromEntries(held.map((f) => [f, 'Set by the Administrator. Only the Administrator can change it.'])), 'The Administrator has set this; only the Administrator can change it');
}

export async function createRecord(db: Db, actor: Actor, entity: string, raw: Row, opts: { requestId?: string; supersedes?: string; fixedId?: string; approvedImport?: boolean } = {}): Promise<Row & { replayed?: boolean }> {
  const def = masterDef(entity);
  if (!opts.approvedImport) requireAbility(actor, addAbility(def)); // approvedImport: set only by commitImport after a Finance approval
  raw = onlyAllowed(actor, def, raw);
  return idempotent(db, actor, opts.requestId, `${entity}.create`, async () => {
    const { values, errors } = parseInput(def, nonCementRate(def, raw), { editing: false });
    Object.assign(errors, def.validate?.(values, { editing: false }) ?? {}, errors);
    if (Object.keys(errors).length) throw invalid(errors);
    Object.assign(errors, await checkRefs(db, def, values));
    if (opts.supersedes) {
      const old = await loadRow(db, def, opts.supersedes);
      if (!old) throw notFound('Rate line to supersede not found');
      requireClientScope(actor, old.client_id);
      if (old.client_id !== values.client_id) errors.client_id = 'A revision must keep the same client';
      values.supersedes_id = old.id;
      for (const k of readsOnly(actor, def)) values[k] = old[k]; // a revision keeps the vendor's side as it was
    }
    if (Object.keys(errors).length) throw invalid(errors);
    if (def.entity === 'client' && actor.assignedClientIds.length) throw forbidden('Users restricted to assigned clients cannot create new clients');
    if (def.entity === 'rate_line') {
      requireClientScope(actor, values.client_id);
      const c = (await db.query('select status from clients where id=$1', [values.client_id])).rows[0];
      if (c?.status === 'archived') throw invalid({ client_id: 'This client is blocked' });
    }
    Object.assign(errors, await entityRules(db, actor, def, values), await resolveLookups(db, def, values));
    if (def.entity === 'rate_line') Object.assign(errors, await checkSubType(db, values, values));
    if (Object.keys(errors).length) throw invalid(errors);
    if (def.entity === 'rate_line') { await resolveLane(db, actor, values, values); if (!values.line_ref) values.line_ref = `RATE-${randomBytes(4).toString('hex').toUpperCase()}`; }

    const cols = Object.keys(values);
    const legacy = raw.legacy_id ? String(raw.legacy_id) : null;
    const names = ['org_id', 'created_by', 'updated_by', ...(opts.fixedId ? ['id'] : []), ...(legacy ? ['legacy_id'] : []), ...cols];
    const params: any[] = [actor.orgId, actor.employeeId, actor.employeeId, ...(opts.fixedId ? [opts.fixedId] : []), ...(legacy ? [legacy] : []), ...cols.map((c) => (typeof values[c] === 'object' && !(values[c] instanceof Date) && !Array.isArray(values[c]) && values[c] !== null ? JSON.stringify(values[c]) : values[c]))];
    let row: Row;
    try {
      const r = await db.query(`insert into ${def.table} (${names.join(',')}) values (${names.map((_, i) => `$${i + 1}`).join(',')}) returning *`, params);
      row = r.rows[0];
    } catch (e: any) {
      if (e.code === '23505') throw invalid(uniqueFieldError(def, e), 'A record with this key already exists');
      throw e;
    }
    if (def.entity === 'rate_line' && isAdmin(actor)) row = (await db.query(`update rate_lines set approval_status='approved', approved_by=$2, approved_at=now() where id=$1 returning *`, [row.id, actor.employeeId])).rows[0];
    await snapshot(db, actor, def, row);
    await audit(db, actor, { entityType: def.entity, entityId: row.id, action: 'create', to: row.status, revision: row.revision, requestId: opts.requestId,
      scope: row.client_id ? { clientId: row.client_id } : def.entity === 'client' ? { clientId: row.id } : {}, detail: { supersedes: opts.supersedes ?? null } });
    return row;
  });
}

export async function updateRecord(db: Db, actor: Actor, entity: string, id: string, raw: Row, opts: { expectedRevision?: number; reason?: string; requestId?: string; approvedImport?: boolean } = {}): Promise<Row> {
  const def = masterDef(entity);
  // an approved edit request stands in for the write ability for exactly one saved change
  const unlock = opts.approvedImport ? null : await liveAuthorisation(db, actor, def.entity, id);
  if (!opts.approvedImport && !unlock && !can(actor, def.writeAbility)) {
    const own = await loadRow(db, def, id);
    if (!own || !sentBackTo(actor, entity, own)) requireAbility(actor, def.writeAbility);
  }
  return idempotent(db, actor, opts.requestId, `${entity}.update`, async () => {
    const existing = await loadRow(db, def, id, true);
    if (!existing) throw notFound();
    scopeCheck(actor, def, existing);
    if (existing.status === 'archived') throw conflict('Blocked records are read-only. Unblock the record to edit it.');
    if (opts.expectedRevision !== undefined && opts.expectedRevision !== existing.revision)
      throw conflict(`This record changed (now revision ${existing.revision}). Reload and re-apply your edit.`);
    raw = nonCementRate(def, onlyAllowed(actor, def, raw, existing), existing);
    const resubmit = (def.entity === 'rate_line' && existing.approval_status === 'rejected') || (def.entity === 'vendor' && existing.kyc_status === 'rejected');
    // rates approved before these were compulsory stay as they are until they are revised
    if (def.entity === 'rate_line' && existing.approval_status === 'approved') for (const k of ['business_type', 'vehicle_type']) if (existing[k] === null && !String(raw[k] ?? '').trim()) { raw = { ...raw }; delete raw[k]; }
    const editable = new Set(def.fields.filter((f) => !f.readOnlyOnEdit && !f.hidden).map((f) => f.key));
    const errors: FieldErrors = {};
    for (const k of Object.keys(raw)) {
      const f = def.fields.find((x) => x.key === k);
      if (f?.readOnlyOnEdit && String(raw[k] ?? '') !== String(formVal(existing[k]))) errors[k] = 'Cannot be changed after creation';
    }
    const { values, errors: perr } = parseInput(def, raw, { editing: true, only: editable });
    Object.assign(errors, perr);
    const merged = { ...existing, ...values };
    Object.assign(errors, def.validate?.(merged, { editing: true }) ?? {});
    if (Object.keys(errors).length) throw invalid(errors);
    Object.assign(errors, await checkRefs(db, def, values, existing));
    Object.assign(errors, await entityRules(db, actor, def, merged, existing), await resolveLookups(db, def, values, existing));
    if (def.entity === 'rate_line') Object.assign(errors, await checkSubType(db, { ...existing, ...values }, values, existing));
    if (def.entity === 'rate_line' && !resubmit && !isAdmin(actor) && new Date(existing.activation_at) <= new Date()) { // issued trips keep their own stored quote
      for (const k of Object.keys(values)) {
        if (FROZEN_AFTER_ACTIVATION_EXCEPT.has(k)) continue;
        if (changed(existing[k], values[k])) errors[k] = 'This rate line is active. Create a revision (new rate line) instead of editing price or applicability.';
      }
    }
    if (Object.keys(errors).length) throw invalid(errors);
    if (def.entity === 'rate_line') await resolveLane(db, actor, merged, values);

    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of Object.keys(values)) if (changed(existing[k], values[k])) changes[k] = { from: existing[k] ?? null, to: values[k] };
    if (!Object.keys(changes).length && !resubmit) return existing;
    const held = !isAdmin(actor) && !!(await db.query('select 1 from admin_locks where entity_type=$1 and entity_id=$2 and field = any($3) limit 1', [def.entity, id, Object.keys(changes)])).rowCount;
    const spend = !!unlock && (!can(actor, def.writeAbility) || held);
    if (!(held && unlock?.byAdmin)) await adminGuard(db, actor, def.entity, id, Object.keys(changes));
    if (spend && !(await consumeEditAuthorisation(db, actor, { targetType: def.entity, targetId: id }))) throw conflict('That edit approval has already been used or has lapsed');
    const cols = Object.keys(changes);
    const params: any[] = [id, ...cols.map((c) => (typeof values[c] === 'object' && !(values[c] instanceof Date) && !Array.isArray(values[c]) && values[c] !== null ? JSON.stringify(values[c]) : values[c])), actor.employeeId];
    let row: Row;
    try {
      const r = await db.query(
        `update ${def.table} set ${cols.map((c, i) => `${c}=$${i + 2}, `).join('')}${def.entity === 'rate_line' ? "approval_status='pending', approved_by=null, approved_at=null, " : def.entity === 'vendor' && resubmit ? "kyc_status='pending', " : ''}revision = revision + 1, updated_by = $${cols.length + 2}, updated_at = now() where id = $1 returning *`, params);
      row = r.rows[0];
    } catch (e: any) {
      if (e.code === '23505') throw invalid(uniqueFieldError(def, e), 'A record with this key already exists');
      throw e;
    }
    if (def.entity === 'rate_line' && isAdmin(actor)) row = (await db.query(`update rate_lines set approval_status='approved', approved_by=$2, approved_at=now() where id=$1 returning *`, [id, actor.employeeId])).rows[0];
    // verified means "these numbers were checked against the documents": a changed PAN or GSTIN goes back to Finance
    const recheck = def.entity === 'vendor' && !isAdmin(actor) && existing.kyc_status === 'verified' && (changes.pan || changes.gstin);
    if (recheck) row = (await db.query(`update vendors set kyc_status='pending', kyc_note=$2 where id=$1 returning *`, [id, 'PAN or GSTIN changed after KYC was verified'])).rows[0];
    await snapshot(db, actor, def, row, opts.reason);
    if (resubmit && def.entity === 'vendor') await audit(db, actor, { entityType: 'vendor', entityId: id, action: 'kyc', from: 'rejected', to: 'pending', reason: 'Corrected and sent again', revision: row.revision });
    if (recheck) await audit(db, actor, { entityType: 'vendor', entityId: id, action: 'kyc', from: 'verified', to: 'pending', reason: row.kyc_note, revision: row.revision });
    await audit(db, actor, { entityType: def.entity, entityId: id, action: 'update', reason: opts.reason, revision: row.revision, requestId: opts.requestId,
      scope: scopeOf(def, row), detail: { changes: redact(changes) } });
    return row;
  });
}

export async function setArchived(db: Db, actor: Actor, entity: string, id: string, archive: boolean, reason?: string): Promise<Row> {
  const def = masterDef(entity);
  requireAbility(actor, def.writeAbility);
  const existing = await loadRow(db, def, id, true);
  if (!existing) throw notFound();
  scopeCheck(actor, def, existing);
  if (archive && !isAdmin(actor) && (!reason || !reason.trim())) throw invalid({ reason: 'A reason is required to block' });
  const target = archive ? 'archived' : 'active';
  if (existing.status === target) throw conflict(`Record is already ${archive ? 'blocked' : 'active'}`);
  await adminGuard(db, actor, def.entity, id, ['status']);
  const r = await db.query(`update ${def.table} set status=$2, revision=revision+1, updated_by=$3, updated_at=now() where id=$1 returning *`, [id, target, actor.employeeId]);
  await snapshot(db, actor, def, r.rows[0], reason);
  await audit(db, actor, { entityType: def.entity, entityId: id, action: archive ? 'archive' : 'restore', from: existing.status, to: target, reason, revision: r.rows[0].revision, scope: scopeOf(def, r.rows[0]) });
  return r.rows[0];
}

/** Permanent delete: the Administrator, or someone given Delete for this master. A record that other records depend on is refused: block it instead. */
export async function deleteRecord(db: Db, actor: Actor, entity: string, id: string): Promise<void> {
  const def = masterDef(entity);
  if (!canDelete(actor, entity)) throw forbidden(`You cannot delete ${def.plural.toLowerCase()}`);
  const row = await loadRow(db, def, id, true);
  if (!row) throw notFound();
  scopeCheck(actor, def, row);
  if (!isAdmin(actor) && (await db.query('select 1 from admin_locks where entity_type=$1 and entity_id=$2 limit 1', [def.entity, id])).rowCount)
    throw forbidden('The Administrator has set values on this record; only the Administrator can delete it');
  const used = `${def.label} is used by other records, so it cannot be deleted. Block it instead: it disappears from every picker and keeps its history.`;
  if (def.entity === 'client' && (await db.query(`select 1 from employee_access_revisions where $1 = any(assigned_client_ids) or manager_scope_value = $1::text limit 1`, [id])).rowCount) throw conflict(used);
  await db.query('savepoint del');
  try { await db.query(`delete from ${def.table} where id=$1`, [id]); }
  catch (e: any) { await db.query('rollback to savepoint del'); if (e.code === '23503') throw conflict(used); throw e; }
  await db.query('delete from admin_locks where entity_type=$1 and entity_id=$2', [def.entity, id]);
  await audit(db, actor, { entityType: def.entity, entityId: id, action: 'delete', scope: scopeOf(def, row), detail: { name: String(row[def.nameField] ?? '') } });
}

function scopeOf(def: MasterDef, row: Row) {
  return def.entity === 'client' ? { clientId: row.id } : row.client_id ? { clientId: row.client_id } : {};
}
function scopeCheck(actor: Actor, def: MasterDef, row: Row) {
  if (def.clientScoped === 'self') requireClientScope(actor, row.id);
  if (def.clientScoped === 'client_id') requireClientScope(actor, row.client_id);
}
const formVal = (v: unknown) => (v === null || v === undefined ? '' : v);
function changed(a: unknown, b: unknown): boolean {
  const norm = (x: unknown) => (x instanceof Date ? x.toISOString() : x === null || x === undefined ? null : typeof x === 'object' ? JSON.stringify(x) : String(x));
  if (typeof a === 'string' && typeof b === 'string' && /^\d+(\.\d+)?$/.test(a) && /^\d+(\.\d+)?$/.test(b)) return Number(a) !== Number(b);
  return norm(a) !== norm(b);
}
function redact(ch: Record<string, { from: unknown; to: unknown }>) {
  const out = { ...ch };
  for (const f of ['account_number', 'account_number_enc']) delete out[f];
  return out;
}

/** The switch that lets someone see each kind of record. */
const SEE: Record<string, Ability> = { client: 'client.view', rate_line: 'rate.view', business_type: 'rate.view', business_sub_type: 'rate.view', vendor: 'vendor.view', vendor_bank: 'vendor.view',
  vehicle: 'vehicle.view', driver: 'vehicle.view', truck_type: 'vehicle.view', place: 'place.view', petrol_pump: 'diesel.view' };
export const canSee = (actor: Actor, entity: string): boolean => can(actor, SEE[entity] ?? 'master.read');
function requireSee(actor: Actor, entity: string) {
  requireAbility(actor, 'master.read');
  if (!canSee(actor, entity)) throw forbidden(`You have not been given access to see ${masterDef(entity).plural.toLowerCase()}`);
}
export async function getRecord(db: Db, actor: Actor, entity: string, id: string): Promise<Row> {
  const def = masterDef(entity);
  requireSee(actor, entity);
  const row = await loadRow(db, def, id);
  if (!row) throw notFound();
  if (def.clientScoped === 'self' && !clientInScope(actor, row.id)) throw notFound(); // out-of-scope looks absent
  if (def.clientScoped === 'client_id' && !clientInScope(actor, row.client_id)) throw notFound();
  return hideTaxIds(actor, def, row);
}

/** Named work filters: the dashboard counts and the lists they open use the same definitions. */
export const WORK_FILTERS: Record<string, { entity: string; sql: string; label: string }> = {
  placement_pending: { entity: 'vendor', sql: "placement_status = 'pending'", label: 'Vendors awaiting approval' },
  kyc_open: { entity: 'vendor', sql: "kyc_status = 'pending'", label: 'Vendors awaiting KYC check' },
  kyc_rejected: { entity: 'vendor', sql: "kyc_status = 'rejected'", label: 'Vendors to send a corrected KYC document' }, // not waiting on an approver until a new document arrives
  rate_pending: { entity: 'rate_line', sql: "approval_status = 'pending'", label: 'Rate lines awaiting approval' },
  docs_expiring: { entity: 'vehicle', sql: "least(insurance_valid_to, permit_valid_to, fitness_valid_to) <= (now() at time zone 'Asia/Kolkata')::date + 30", label: 'Vehicles with a document expired or expiring within 30 days' },
};
export interface ListOpts { byName?: boolean; filter?: string; q?: string; status?: 'active' | 'archived' | 'all'; limit?: number; offset?: number; clientId?: string }
export async function listRecords(db: Db, actor: Actor, entity: string, o: ListOpts = {}): Promise<{ rows: Row[]; total: number }> {
  const def = masterDef(entity);
  requireSee(actor, entity);
  const where: string[] = []; const p: any[] = [];
  if (o.status !== 'all') { p.push(o.status ?? 'active'); where.push(`status = $${p.length}`); }
  const nameCol = def.fields.find((f) => f.key === def.nameField)?.type === 'ref' ? undefined : def.nameField;
  if (o.q && nameCol) { p.push(`%${(def.entity === 'vehicle' ? tidy('number', o.q) : o.q.trim()).replace(/[%_]/g, '')}%`); // MH 12 AB 1234 finds MH12AB1234
    where.push(`${nameCol} ilike $${p.length}`); }
  if (actor.assignedClientIds.length) {
    if (def.clientScoped === 'self') { p.push(actor.assignedClientIds); where.push(`id = any($${p.length})`); }
    if (def.clientScoped === 'client_id') { p.push(actor.assignedClientIds); where.push(`client_id = any($${p.length})`); }
  }
  const wf = o.filter ? WORK_FILTERS[o.filter] : undefined;
  if (wf && wf.entity === def.entity) where.push(wf.sql);
  if (o.clientId && def.clientScoped === 'client_id') { p.push(o.clientId); where.push(`client_id = $${p.length}`); }
  const w = where.length ? `where ${where.join(' and ')}` : '';
  const total = Number((await db.query(`select count(*)::int n from ${def.table} ${w}`, p)).rows[0].n);
  const limit = Math.min(o.limit ?? 50, 200);
  const rows = (await db.query(`select * from ${def.table} ${w} order by ${o.byName && nameCol ? `lower(${nameCol}::text),` : ''} created_at desc, id limit ${limit} offset ${o.offset ?? 0}`, p)).rows;
  return { rows: rows.map((r) => hideTaxIds(actor, def, r)), total };
}

/** Natural-key lookup used by imports and fixtures. */
export async function findByName(db: Db, entity: string, name: string): Promise<Row | undefined> {
  const def = masterDef(entity);
  const col = def.nameField;
  const r = await db.query(`select * from ${def.table} where lower(${col}::text) = lower($1) limit 1`, [name]);
  return r.rows[0];
}

export function canWrite(actor: Actor, entity: string): boolean {
  return can(actor, masterDef(entity).writeAbility);
}
export function canAdd(actor: Actor, entity: string): boolean {
  return can(actor, addAbility(masterDef(entity))) && !(entity === 'client' && actor.assignedClientIds.length > 0); // a new client would be outside their own list
}
export function canDelete(actor: Actor, entity: string): boolean {
  const k = deleteAbility(masterDef(entity));
  return k ? can(actor, k) : isAdmin(actor);
}
/** A CSV file can both add and update, so either permission opens the import screen; each row is then checked on its own. */
export const canImport = (actor: Actor, entity: string): boolean => canAdd(actor, entity) || canWrite(actor, entity);
export { MASTERS, AppError };
