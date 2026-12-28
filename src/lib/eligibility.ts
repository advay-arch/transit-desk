import type { Db } from './db';
import { type Actor, clientInScope, requireAbility } from './access';
import { forbidden, notFound } from './errors';
import { effectiveSettings, resolveAdvancePercent } from './workflow';
import { selectRate, type RateQuery, type RateSelection } from './rates';
import { MANDATORY, CHARGES } from './masters/registry';

export interface Issue { code: string; message: string }

/** Billing vendor: the allocating vendor when the primary vendor is unregistered and the vehicle is allocated, else the primary vendor. Historical LR snapshots are never changed. */
export function effectiveBillingVendorId(v: { primary_vendor_id: string; allocated_by_other: boolean; allocating_vendor_id: string | null }): string {
  return v.allocated_by_other && v.allocating_vendor_id ? v.allocating_vendor_id : v.primary_vendor_id;
}

export async function checkVendor(db: Db, vendorId: string, at: Date = new Date(), asBilling = true): Promise<Issue[]> {
  const v = (await db.query('select * from vendors where id=$1', [vendorId])).rows[0];
  if (!v) return [{ code: 'vendor_missing', message: 'Vendor not found' }];
  const out: Issue[] = [];
  if (v.status === 'archived') out.push({ code: 'vendor_archived', message: `${v.name} is archived` });
  if (v.placement_status !== 'approved') out.push({ code: `vendor_${v.placement_status}`, message: `${v.name} placement is ${v.placement_status}` });
  if (asBilling) {
    if (!v.gst_registered || !v.gstin) out.push({ code: 'vendor_not_gst_registered', message: `${v.name} must be GST registered with a GSTIN to be the billing vendor` });
    else if (!v.gst_billing) out.push({ code: 'vendor_gst_billing_off', message: `${v.name} is not set to issue GST bills` });
    else if (v.gst_effective_from && new Date(v.gst_effective_from) > at) out.push({ code: 'vendor_gst_not_effective', message: `${v.name} GST details apply only from ${new Date(v.gst_effective_from).toISOString()}` });
  }
  return out;
}

/** Document validity is inclusive: a document valid through 31 Jan is valid on 31 Jan and expired on 1 Feb. */
export async function checkVehicle(db: Db, vehicleId: string, tripDate: string, at: Date = new Date()): Promise<{ issues: Issue[]; billingVendorId: string | null }> {
  const v = (await db.query('select * from vehicles where id=$1', [vehicleId])).rows[0];
  if (!v) return { issues: [{ code: 'vehicle_missing', message: 'Vehicle not found' }], billingVendorId: null };
  const issues: Issue[] = [];
  if (v.status === 'archived') issues.push({ code: 'vehicle_archived', message: `${v.number} is archived` });
  for (const [col, label] of [['insurance_valid_to', 'Insurance'], ['permit_valid_to', 'Permit'], ['fitness_valid_to', 'Fitness']] as const)
    if (v[col] < tripDate) issues.push({ code: `${col.split('_')[0]}_expired`, message: `${label} expired on ${v[col]} (trip date ${tripDate})` });
  const billing = effectiveBillingVendorId(v);
  issues.push(...(await checkVendor(db, billing, at, true)));
  if (billing !== v.primary_vendor_id) issues.push(...(await checkVendor(db, v.primary_vendor_id, at, false)).filter((i) => i.code !== 'vendor_pending'));
  return { issues, billingVendorId: billing };
}

export interface PreLoadingInput extends RateQuery { driverId?: string | null; vehicleId: string }

/** Phase 2 interface: obligations and eligibility reported before loading. Generates no LR. */
export async function preLoadingCheck(db: Db, actor: Actor, p: PreLoadingInput) {
  requireAbility(actor, 'master.read');
  if (!clientInScope(actor, p.clientId)) throw forbidden('This client is outside your assigned scope');
  const at = p.at ?? new Date();
  const client = (await db.query('select * from clients where id=$1', [p.clientId])).rows[0];
  if (!client) throw notFound('Client not found');
  const issues: Issue[] = [];
  if (client.status === 'archived') issues.push({ code: 'client_archived', message: 'Client is archived' });
  const veh = await checkVehicle(db, p.vehicleId, p.tripDate, at);
  issues.push(...veh.issues);
  const vehicle = (await db.query('select * from vehicles where id=$1', [p.vehicleId])).rows[0];
  const route = p.routeId ? (await db.query('select * from routes where id=$1', [p.routeId])).rows[0] : undefined;
  if (p.routeId && (!route || route.status === 'archived')) issues.push({ code: 'route_inactive', message: 'The From and To places on this trip are no longer active' });
  if (p.driverId) {
    const d = (await db.query('select * from drivers where id=$1', [p.driverId])).rows[0];
    if (!d || d.status === 'archived') issues.push({ code: 'driver_inactive', message: 'Driver is missing or archived' });
    else if (d.vendor_id && vehicle && d.vendor_id !== vehicle.primary_vendor_id && d.vendor_id !== veh.billingVendorId) issues.push({ code: 'driver_vendor_mismatch', message: 'Driver belongs to a different vendor' });
  }
  const rate: RateSelection = await selectRate(db, actor, { ...p, at, vendorId: p.vendorId ?? vehicle?.primary_vendor_id ?? null });
  if (rate.status === 'none') issues.push({ code: 'no_eligible_rate', message: rate.reason });
  if (rate.status === 'ambiguous') issues.push({ code: 'ambiguous_rate', message: 'More than one equivalent rate applies; select the rate line explicitly' });
  const settings = await effectiveSettings(db, at);
  const podDays = client.pod_days ?? route?.pod_days ?? settings.pod_invoicing.default_pod_days;
  const podSource = client.pod_days != null ? 'client' : route?.pod_days != null ? 'route' : settings.pod_invoicing.default_pod_days != null ? 'workflow_default' : 'none';
  const adv = resolveAdvancePercent({ rateOverride: rate.rate?.advance_override_pct, clientDefault: client.default_advance_pct, category: rate.rate?.advance_category, settings });
  return {
    eligible: issues.length === 0,
    issues,
    rate,
    billingVendorId: veh.billingVendorId,
    obligations: {
      requiredTripFields: MANDATORY.filter((m) => client.mandatory_fields?.[m.key] === true).map((m) => m.key),
      charges: Object.fromEntries(CHARGES.map((c) => [c.key, client.charge_rules?.[c.key] ?? 'no'])),
      pod: { mode: client.pod_mode, days: podDays, daysSource: podSource, routeHardCopy: !!route?.hard_copy_pod },
      credit: { days: client.credit_days, startChoice: client.credit_start, dueDateRule: 'actual_submission_date_plus_saved_credit_days' },
      vendorCost: { mode: client.vendor_cost_mode, sharePct: client.vendor_share_pct },
      advance: adv,
    },
  };
}
