import { createHash } from 'node:crypto';
import type { Db } from './db';
import type { Actor } from './access';
import { selectRate, type RateSelection } from './rates';
import { effectiveBillingVendorId } from './eligibility';
import { effectiveSettings, resolveAdvancePercent, contractTypeOf, type ContractType } from './workflow';
import { CHARGES } from './masters/registry';
import { isNonCement } from './business';
import { findDieselRate } from './fuel';

export interface Blocker { code: string; message: string }
export interface Quote {
  ok: boolean;
  needsAdmin?: boolean;            // negative margin (or, on a cement ad hoc trip, no margin): only an Administrator can approve it
  nonCement?: boolean;             // the Operations Manager keys the vendor cost and charges while approving
  blockers: Blocker[];
  warnings?: Blocker[];            // e.g. cost above the cap but covered by an Administrator exception
  contractType?: ContractType;
  fixedNoLrPrice?: boolean;        // fixed LR with no per-LR price: Finance approves the vendor amount before the advance
  rate: null | { id: string; line_ref: string; revision: number; business_model: string; signed_ref: string | null; applicable_from: string };
  candidates?: { id: string; line_ref: string }[];
  tripDate: string; at: string;
  components: { base: string; charges: Record<string, string>; extraCost?: Record<string, string>; recordedOnly: Record<string, string>; revenue: string; vendorCost: string; margin: string };
  vendorCostSource: string;
  advance: null | { pct: string; source: string; target: string };
  policySource: { rate: string | null; advance: string; vendorCostMode: string };
  freightFixed?: boolean;          // fixed vehicle: freight comes from the contract rate
  advancePct?: string | null;      // shown while the manager is still typing costs
  /** Set when the Operations Manager keyed the cost break-up: what the advance is made of (paise, litres as text). */
  split?: { litres: string; pumpId: string | null; ratePaise: string | null; rateSource: string | null; rateId: string | null; diesel: string; loading: string; unloading: string; fastag: string; bhatta: string; other: string; cashTrf: string };
  retainedInputs?: Record<string, unknown>; // monthly rental inputs kept for Phase 4
  hash: string;
}

const milli = (t: string) => BigInt(Math.round(Number(t) * 1000));
/** paise-per-unit x quantity in thousandths, half-up. */
const perTonne = (ratePaise: bigint, tonnes: string) => (ratePaise * milli(tonnes) + 500n) / 1000n;
const bp = (pct: string) => BigInt(Math.round(Number(pct) * 100));
const big = (v: unknown) => (v === null || v === undefined || v === '' ? null : BigInt(v as string));

/**
 * Builds the quote for a trip as at `at` (IST activation applies). Pure read: never writes. The hash lets an approver prove the quote
 * they reviewed is the one being issued; a changed rate, revision or charge makes it stale.
 */
export async function buildQuote(db: Db, actor: Actor, trip: Record<string, any>, opts: { at?: Date; rateLineId?: string | null } = {}): Promise<Quote> {
  const at = opts.at ?? new Date();
  const blockers: Blocker[] = [];
  const client = (await db.query('select * from clients where id=$1', [trip.client_id])).rows[0];
  const vehicle = (await db.query('select * from vehicles where id=$1', [trip.vehicle_id])).rows[0];
  const billingVendor = trip.billing_vendor_id ?? effectiveBillingVendorId(vehicle);
  const adhocRevenue = (client.revenue_mode ?? 'contract_rate') === 'adhoc_rate'; const fixedVeh = !!vehicle.fixed_vehicle;
  // A contract rate row is needed for the client price (contract clients) and for a fixed vehicle's vendor cost. Ad hoc client + ad hoc vehicle needs neither.
  const sel: RateSelection = (adhocRevenue && !fixedVeh) ? { status: 'none', rate: null, candidates: [], reason: '' } : await selectRate(db, actor, { clientId: trip.client_id, tripDate: trip.trip_date, at, vendorId: billingVendor, routeId: trip.route_id, vehicleId: trip.vehicle_id, rateLineId: opts.rateLineId ?? trip.rate_line_id ?? null, category: trip.category });
  const zero = { base: '0', charges: {}, extraCost: {}, recordedOnly: {}, revenue: '0', vendorCost: '0', margin: '0' };
  const settings = await effectiveSettings(db, at);
  const warnings: Blocker[] = [];
  const q: Omit<Quote, 'hash'> = {
    ok: false, blockers, warnings, rate: null, tripDate: trip.trip_date, at: at.toISOString(), components: zero, vendorCostSource: 'none', advance: null,
    policySource: { rate: null, advance: 'none', vendorCostMode: 'pending' },
  };
  const seal = (x: Omit<Quote, 'hash'>): Quote => ({ ...x, ok: x.blockers.length === 0, hash: createHash('sha256').update(JSON.stringify({ r: x.rate?.id, rv: x.rate?.revision, c: x.components, a: x.advance, b: x.blockers.map((b) => b.code), w: (x.warnings ?? []).map((b) => b.code), t: x.contractType })).digest('hex').slice(0, 24) });

  if (sel.status === 'none' && !(adhocRevenue && !fixedVeh)) { blockers.push({ code: 'no_eligible_rate', message: fixedVeh && adhocRevenue ? 'A fixed vehicle needs a contract rate row for this client and lane: it supplies the vendor cost. ' + sel.reason : sel.reason }); return seal(q); }
  if (sel.status === 'ambiguous') {
    q.nonCement = sel.candidates.every((c) => isNonCement(c.business_type));
    blockers.push({ code: 'ambiguous_rate', message: 'More than one equivalent rate applies. Choose the rate line explicitly.' });
    q.candidates = sel.candidates.map((c) => ({ id: c.id, line_ref: c.line_ref }));
    return seal(q);
  }
  const r = sel.rate ?? { business_model: 'adhoc', advance_category: null, id: null, line_ref: '', revision: 0, signed_ref: null, applicable_from: trip.trip_date } as Record<string, any>;
  const nonCement = isNonCement(r.business_type); q.nonCement = nonCement;
  const contractType = contractTypeOf({ category: trip.category ?? (nonCement ? 'non_cement' : r.advance_category), fixedVehicle: !!vehicle.fixed_vehicle, businessModel: r.business_model });
  q.contractType = contractType;
  q.freightFixed = fixedVeh && !nonCement;
  if (sel.rate) q.rate = { id: r.id, line_ref: r.line_ref, revision: r.revision, business_model: r.business_model, signed_ref: r.signed_ref, applicable_from: r.applicable_from };
  if (sel.rate) q.policySource.rate = `${r.line_ref} rev ${r.revision}${r.signed_ref ? ` (${r.signed_ref})` : ''}`;

  let base: bigint | null = null; let rateVendorCost: bigint | null = null;
  if (!sel.rate) { /* ad hoc client with an ad hoc vehicle: nothing to read from a rate row */ }
  else if (r.business_model === 'flexible_per_tonne') {
    if (r.customer_rate_per_tonne_paise == null) blockers.push({ code: 'rate_incomplete', message: 'The rate line has no customer rate per tonne' });
    else base = perTonne(BigInt(r.customer_rate_per_tonne_paise), trip.tonnes);
    if (r.vendor_rate_per_tonne_paise != null) rateVendorCost = perTonne(BigInt(r.vendor_rate_per_tonne_paise), trip.tonnes);
  } else if (r.business_model === 'fixed_term') {
    if (r.billing_basis === 'per_trip') base = big(r.revenue_paise ?? r.customer_rate_paise);
    else if (r.billing_basis === 'per_tonne' && r.customer_rate_paise != null) base = perTonne(BigInt(r.customer_rate_paise), trip.tonnes);
    else blockers.push({ code: 'unsupported_basis', message: `Fixed-term billing basis "${r.billing_basis}" has no per-LR amount. The rate is kept for Phase 4.` });
    if (base === null && !blockers.length) blockers.push({ code: 'rate_incomplete', message: 'The rate line has no contracted amount' });
    rateVendorCost = big(r.vendor_payable_paise ?? r.vendor_rate_per_trip_paise); // vendor is paid per trip
  } else {
    // Monthly rental (a fixed LR): no per-LR price. The LR may issue; Finance approves the vendor amount before the advance (P2-02). Rental inputs are kept for Phase 4.
    q.fixedNoLrPrice = true;
    q.retainedInputs = { customer_rent_paise: r.customer_rent_paise, vendor_rent_paise: r.vendor_rent_paise, customer_maint_per_km_paise: r.customer_maint_per_km_paise, vendor_maint_per_km_paise: r.vendor_maint_per_km_paise, customer_bonus_per_tonne_paise: r.customer_bonus_per_tonne_paise, proration_basis: r.proration_basis, onboarding_recovery_terms: r.onboarding_recovery_terms };
    q.ok = true; q.components = { ...zero }; q.vendorCostSource = 'fixed_amount_approval';
    return seal(q);
  }
  if (adhocRevenue) {
    for (let i = blockers.length - 1; i >= 0; i--) if (['rate_incomplete', 'unsupported_basis'].includes(blockers[i].code)) blockers.splice(i, 1);
    base = big(trip.manual_revenue_paise);
    if (base === null || base <= 0n) { blockers.push({ code: 'revenue_missing', message: 'Enter the client revenue for this trip (this client is on the ad hoc rate method)' }); return seal(q); }
  }
  if (base === null) return seal(q);

  // Charges are always a cost. Only the amount marked billable to the client joins revenue.
  let revenue = base; let extra = 0n; const billed: Record<string, string> = {}; const extraCost: Record<string, string> = {};
  for (const c of CHARGES) {
    const amt = big(trip.charges?.[c.key]);
    if (!amt || amt <= 0n) continue;
    extra += amt; extraCost[c.key] = amt.toString();
    const claim = big(trip.charges?.[`claim.${c.key}`]);
    if (claim && claim > 0n) { revenue += claim; billed[c.key] = claim.toString(); }
  }
  // Diesel from the manager's break-up: valued at the pump location's approved rate for the trip date.
  const split = trip.charges?.split === '1';
  const litres = String(trip.charges?.diesel_litres ?? ''); let diesel = 0n; let pumpId: string | null = null; let dRate: { ratePaise: number | null; id: string | null; status: string; rateDate: string | null } | null = null;
  if (split && Number(litres) > 0) {
    const pump = trip.charges?.pump_id ? (await db.query("select * from petrol_pumps where id=$1 and status='active'", [trip.charges.pump_id])).rows[0] : null;
    if (!pump) blockers.push({ code: 'diesel', message: 'Select an active petrol pump for the diesel' });
    else {
      pumpId = pump.id; dRate = await findDieselRate(db, { date: trip.trip_date, location: pump.location, state: pump.state });
      if (dRate.status === 'approved' || dRate.status === 'earlier_approved') { diesel = (BigInt(dRate.ratePaise!) * BigInt(Math.round(Number(litres) * 100)) + 50n) / 100n; extra += diesel; extraCost.diesel = diesel.toString(); }
      else blockers.push({ code: 'diesel', message: `No approved diesel rate for ${pump.location}, ${pump.state} on or before ${trip.trip_date}. Ask Finance to approve one.` });
    }
  }

  // Vendor cost: a fixed vehicle is paid the contract rate; an ad hoc vehicle is paid what was typed on the requisition (a contract rate that carries a vendor cost is the fallback).
  let cost: bigint | null; let source = 'contract_rate';
  const typed = big(trip.manual_vendor_cost_paise);
  if (nonCement) { // a non-cement rate carries revenue only
    cost = typed; source = 'keyed_by_operations_manager';
    if (cost === null) blockers.push({ code: 'vendor_cost_missing', message: 'The Operations Manager enters the vendor cost when approving the requisition' });
  } else if (!fixedVeh && typed !== null) { cost = typed; source = 'keyed_on_requisition'; }
  else {
    cost = rateVendorCost;
    if (cost === null) blockers.push({ code: 'vendor_cost_missing', message: fixedVeh ? 'This fixed vehicle has no vendor rate on its contract row for this client and lane' : 'Enter the vendor cost for this ad hoc vehicle' });
  }
  const total = cost === null ? null : cost + extra; // the trip's full cost: vendor plus additional charges
  q.components = { base: base.toString(), charges: billed, extraCost, recordedOnly: {}, revenue: revenue.toString(), vendorCost: (cost ?? 0n).toString(), margin: (total === null ? 0n : revenue - total).toString() };
  q.vendorCostSource = source; q.policySource.vendorCostMode = source;
  if (total !== null && revenue > 0n) {
    const pct = (Number(revenue - total) * 100 / Number(revenue)).toFixed(1);
    if (fixedVeh && !nonCement) {
      const minPct = String(settings.advance_policy.min_margin_fixed_pct ?? '5').trim() || '5'; // Administrator setting, up to 2 decimals
      if ((revenue - total) * 10000n < revenue * BigInt(Math.round(Number(minPct) * 100))) {
        q.needsAdmin = !trip.cap_exception_by;
        const m = `A fixed vehicle must earn at least ${minPct}% margin. This trip earns ${pct}%. Only an Administrator can approve this.`;
        if (trip.cap_exception_by) warnings.push({ code: 'margin_excepted', message: `${m} Approved.` }); else blockers.push({ code: 'fixed_min_margin', message: m });
      }
    } else if (nonCement ? total > revenue : revenue <= total) {
      q.needsAdmin = !trip.cap_exception_by;
      const m = `${nonCement ? 'Total cost is more than the revenue' : 'Revenue is not higher than the total cost'} (${pct}% margin). Only an Administrator can approve this.`;
      if (trip.cap_exception_by) warnings.push({ code: 'margin_excepted', message: `${m} Approved.` }); else blockers.push({ code: 'margin_not_positive', message: m });
    }
  }
  // Base-freight cap (owner map Q6/D-P2-03): vendor cost above the contract type's cap % of base freight holds the LR; only an Administrator exception releases it.
  const capKey = ({ cement: 'cap_cement', non_cement: 'cap_non_cement', ad_hoc: 'cap_ad_hoc', fixed: null } as const)[contractType];
  const capPct = capKey ? String(settings.advance_policy[capKey] ?? '').trim() : '';
  if (cost !== null && base > 0n && capPct !== '') {
    if (cost * 10000n > base * bp(capPct)) {
      const m = `Vendor cost is above ${capPct}% of base freight. Only an Administrator can approve an exception.`;
      if (trip.cap_exception_by) warnings.push({ code: 'cost_over_cap_excepted', message: `${m} Exception approved.` }); else blockers.push({ code: 'cost_over_cap', message: m });
    }
  }
  const pct = resolveAdvancePercent({ rateOverride: r.advance_override_pct, clientDefault: client.default_advance_pct, contractType, settings });
  q.advancePct = pct.pct;
  if (cost !== null) {
    q.policySource.advance = pct.source;
    if (pct.pct !== null) {
      const part = (amount: bigint) => (amount * bp(pct.pct!) + 5000n) / 10000n;
      let target = part(cost);
      if (split) {
        // the % applies to freight, diesel and other charges; the rest is advanced in full
        const at = (k: string) => BigInt(extraCost[k] ?? 0);
        const share = part(cost + diesel + at('other'));
        target = share + at('loading') + at('unloading') + at('fastag') + at('driver_bhatta') + at('detention');
        if (diesel > share) blockers.push({ code: 'diesel', message: 'The diesel is worth more than the advance share of freight, diesel and other charges. Reduce the litres.' });
        q.split = { litres: Number(litres || 0).toFixed(2), pumpId, ratePaise: dRate?.ratePaise == null ? null : String(dRate.ratePaise), rateSource: dRate?.ratePaise == null ? null : dRate.status === 'approved' ? `approved ${dRate.rateDate}` : `latest earlier approved ${dRate.rateDate}`, rateId: dRate?.id ?? null,
          diesel: diesel.toString(), loading: at('loading').toString(), unloading: at('unloading').toString(), fastag: at('fastag').toString(), bhatta: at('driver_bhatta').toString(), other: at('detention').toString(), cashTrf: (share - diesel).toString() };
      }
      q.advance = { pct: pct.pct, source: pct.source, target: target.toString() };
    }
  }
  return seal(q);
}
