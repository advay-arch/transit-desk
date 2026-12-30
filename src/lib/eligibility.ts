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

/** GST is not a trip matter (owner decision): it is checked when the vendor is settled, so a vendor without it can still be placed. */
export async function checkVendor(db: Db, vendorId: string): Promise<Issue[]> {
  const v = (await db.query('select * from vendors where id=$1', [vendorId])).rows[0];
  if (!v) return [{ code: 'vendor_missing', message: 'This vehicle\u2019s vendor no longer exists. Choose another vehicle' }];
  const out: Issue[] = [];
  if (v.status === 'archived') out.push({ code: 'vendor_archived', message: `${v.name} is blocked. Unblock them under Vendors, or choose another vehicle` });
  if (v.placement_status !== 'approved') out.push({ code: `vendor_${v.placement_status}`, message: `${v.name} is not approved for trips yet. An Operations Head, Finance Head or the Administrator approves them on the vendor\u2019s page (Vendors \u2192 ${v.name})` });
  return out;
}

export async function checkVehicle(db: Db, vehicleId: string, tripDate: string): Promise<{ issues: Issue[]; billingVendorId: string | null }> {
  const v = (await db.query('select * from vehicles where id=$1', [vehicleId])).rows[0];
  if (!v) return { issues: [{ code: 'vehicle_missing', message: 'Vehicle not found' }], billingVendorId: null };
  const issues: Issue[] = [];
  if (v.status === 'archived') issues.push({ code: 'vehicle_archived', message: `${v.number} is blocked. Choose another vehicle` });
  for (const [col, label] of [['insurance_valid_to', 'Insurance'], ['permit_valid_to', 'Permit'], ['fitness_valid_to', 'Fitness']] as const)
    if (v[col] < tripDate) issues.push({ code: `${col.split('_')[0]}_expired`, message: `${v.number}: ${label.toLowerCase()} expired on ${v[col]}, before the trip date ${tripDate}. Enter the renewed date under Vehicles, or choose another vehicle` });
  const billing = effectiveBillingVendorId(v);
  issues.push(...(await checkVendor(db, billing)));
  if (billing !== v.primary_vendor_id) issues.push(...(await checkVendor(db, v.primary_vendor_id)).filter((i) => i.code !== 'vendor_pending'));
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
  if (client.status === 'archived') issues.push({ code: 'client_archived', message: 'This client is blocked. Unblock it under Clients before raising a trip' });
  const veh = await checkVehicle(db, p.vehicleId, p.tripDate);
  issues.push(...veh.issues);
  const vehicle = (await db.query('select * from vehicles where id=$1', [p.vehicleId])).rows[0];
  const route = p.routeId ? (await db.query('select * from routes where id=$1', [p.routeId])).rows[0] : undefined;
  if (p.routeId && (!route || route.status === 'archived')) issues.push({ code: 'route_inactive', message: 'The From or To place on this trip is blocked. Choose another place, or unblock it under Places' });
  if (p.driverId) {
    const d = (await db.query('select * from drivers where id=$1', [p.driverId])).rows[0];
    if (!d || d.status === 'archived') issues.push({ code: 'driver_inactive', message: 'This driver is blocked. Choose another driver' });
    else if (d.vendor_id && vehicle && d.vendor_id !== vehicle.primary_vendor_id && d.vendor_id !== veh.billingVendorId) issues.push({ code: 'driver_vendor_mismatch', message: 'This driver works for a different vendor. Choose a driver of this vehicle\u2019s vendor, or change the driver under Drivers' });
  }
  const rate: RateSelection = await selectRate(db, actor, { ...p, at, vendorId: p.vendorId ?? vehicle?.primary_vendor_id ?? null });
  if (rate.status === 'none') issues.push({ code: 'no_eligible_rate', message: rate.reason });
  if (rate.status === 'ambiguous') issues.push({ code: 'ambiguous_rate', message: 'More than one equivalent rate applies; select the rate line explicitly' });
  const settings = await effectiveSettings(db, at);
  const podDays = client.pod_days ?? settings.pod_invoicing.default_pod_days;
  const podSource = client.pod_days != null ? 'client' : settings.pod_invoicing.default_pod_days != null ? 'workflow_default' : 'none';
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
