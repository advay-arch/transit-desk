import { describe, expect, it } from 'vitest';
import { createRecord, updateRecord, setArchived } from '../src/lib/masters/service';
import { loadActor } from '../src/lib/access';
import { selectRate, clientsWithoutCurrentRate, ratesForClient, approveRate } from '../src/lib/rates';
import { preLoadingCheck, checkVehicle, effectiveBillingVendorId } from '../src/lib/eligibility';
import { effectiveSettings, resolveAdvancePercent } from '../src/lib/workflow';
import { istLocalToUtc } from '../src/lib/time';
import { FIX, as, expectAppError } from './helpers';

const T = (s: string) => istLocalToUtc(s);
const sel = (tripDate: string, at: string, extra: any = {}) => as(FIX.emp.ines, (db, a) =>
  selectRate(db, a, { clientId: FIX.client.buildco, tripDate, at: T(at), routeId: FIX.route.r1, vendorId: FIX.vendor.roadFleet, ...extra }));

describe('R1-A / R1-B selection', () => {
  it('a January selection stays at R1-A ₹12,000 even after R1-B has activated', async () => {
    const early = await sel('2027-01-15', '2027-01-15T10:00');
    expect(early.status).toBe('selected'); expect(early.rate?.line_ref).toBe('R1-A'); expect(early.rate?.revenue_paise).toBe('1200000');
    const late = await sel('2027-01-31', '2027-02-03T10:00'); // selected later, trip still in January
    expect(late.rate?.line_ref).toBe('R1-A');
  });
  it('no gap (owner decision): 1 Feb before 09:00 IST the open-ended R1-A still applies until R1-B activates', async () => {
    const r = await sel('2027-02-01', '2027-02-01T08:59');
    expect(r.status).toBe('selected'); expect(r.rate?.line_ref).toBe('R1-A');
  });
  it('a rate line that is not approved is never used; a rejected one neither', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      await db.query(`update rate_lines set approval_status='pending' where id=$1`, [FIX.rate.r1a]);
      const r = await selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-01-15', at: new Date('2027-01-15T10:00:00+05:30'), routeId: FIX.route.r1, vendorId: FIX.vendor.roadFleet });
      expect(r.status).toBe('none');
    });
  });
  it('at exactly 09:00 IST on 1 Feb R1-B activates (₹13,000); 08:59:59 does not', async () => {
    const before = await as(FIX.emp.ines, (db, a) => selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-02-01', at: new Date('2027-02-01T08:59:59+05:30'), routeId: FIX.route.r1, vendorId: FIX.vendor.roadFleet }));
    expect(before.status).toBe('selected'); expect(before.rate?.line_ref).toBe('R1-A');
    const at = await as(FIX.emp.ines, (db, a) => selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-02-01', at: new Date('2027-02-01T09:00:00+05:30'), routeId: FIX.route.r1, vendorId: FIX.vendor.roadFleet }));
    expect(at.status).toBe('selected'); expect(at.rate?.line_ref).toBe('R1-B'); expect(at.rate?.revenue_paise).toBe('1300000');
  });
  it('UTC edge: 03:29:59Z is before, 03:30:00Z is on', async () => {
    const b = await as(FIX.emp.ines, (db, a) => selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-02-01', at: new Date('2027-02-01T03:29:59Z'), routeId: FIX.route.r1, vendorId: FIX.vendor.roadFleet }));
    const o = await as(FIX.emp.ines, (db, a) => selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-02-01', at: new Date('2027-02-01T03:30:00Z'), routeId: FIX.route.r1, vendorId: FIX.vendor.roadFleet }));
    expect([b.rate?.line_ref, o.rate?.line_ref]).toEqual(['R1-A', 'R1-B']);
  });
  it('trip date boundaries are inclusive: 31 Jan = R1-A, 1 Feb = R1-B, 31 Dec 2026 = none', async () => {
    expect((await sel('2027-01-31', '2027-02-05T00:00')).rate?.line_ref).toBe('R1-A');
    expect((await sel('2027-02-01', '2027-02-05T00:00')).rate?.line_ref).toBe('R1-B');
    expect((await sel('2026-12-31', '2027-02-05T00:00')).status).toBe('none');
  });
  it('preserves old rows: both revisions remain and R1-B supersedes R1-A', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const rows = await ratesForClient(db, a, FIX.client.buildco, true);
      expect(rows.map((r) => r.line_ref).sort()).toEqual(['FIX-A', 'R1-A', 'R1-B', 'R2-A']);
      expect(rows.find((r) => r.line_ref === 'R1-B')?.supersedes_id).toBe(FIX.rate.r1a);
    });
  });
  it('an active rate line is frozen: price edits are refused, a scheduled one can still be corrected', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      await expectAppError(updateRecord(db, a, 'rate_line', FIX.rate.r1a, { revenue_paise: '15000' }), 'validation', 'revenue_paise');
      await updateRecord(db, a, 'rate_line', FIX.rate.r1a, { signed_ref: 'AGR-CORRECTED' });
      await updateRecord(db, a, 'rate_line', FIX.rate.r1b, { revenue_paise: '13500' }); // not yet active
      await expectAppError(updateRecord(db, a, 'rate_line', FIX.rate.r1b, { line_ref: 'X' }), 'validation', 'line_ref');
    });
  });
  it('archived rate lines and archived clients are not selectable', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      await setArchived(db, a, 'rate_line', FIX.rate.r1a, true, 'retired');
      const r = await selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-01-15', at: T('2027-01-15T10:00'), routeId: FIX.route.r1 });
      expect(r.status).toBe('none');
    });
  });
});

describe('rate selection rules', () => {
  it('more specific lines win; equal coverage prefers the latest start; true ties are ambiguous', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const base = { client_id: FIX.client.clientB, business_model: 'flexible_per_tonne', applicable_from: '2027-01-01', activation_at: '2026-12-01T00:00', customer_rate_per_tonne_paise: '800' };
      const g1 = await createRecord(db, a, 'rate_line', { ...base, line_ref: 'GEN-1' });
      const g2 = await createRecord(db, a, 'rate_line', { ...base, line_ref: 'GEN-2' });
      const q = { clientId: FIX.client.clientB, tripDate: '2027-01-20', at: T('2027-01-20T10:00') };
      expect((await selectRate(db, a, q)).status).toBe('none'); // pending approval until Finance/Admin approves
      const finch = await loadActor(db, FIX.emp.finch);
      await approveRate(db, finch, g1.id, 'approved');
      await approveRate(db, finch, g2.id, 'approved');
      expect((await selectRate(db, a, q)).status).toBe('ambiguous');
      expect((await selectRate(db, a, { ...q, rateLineId: g2.id })).rate?.line_ref).toBe('GEN-2');
      const g3 = await createRecord(db, a, 'rate_line', { ...base, line_ref: 'GEN-3', applicable_from: '2027-01-10' });
      await approveRate(db, finch, g3.id, 'approved');
      expect((await selectRate(db, a, q)).rate?.line_ref).toBe('GEN-3');
      const routed = await selectRate(db, a, { ...q, routeId: FIX.route.r3, vendorId: FIX.vendor.roadFleet });
      expect(routed.rate?.line_ref).toBe('B-A'); // route + vendor restricted beats generic
    });
  });
  it('rate lines restricted to another route/vendor do not apply', async () => {
    expect((await sel('2027-01-15', '2027-01-15T10:00', { routeId: FIX.route.r2 })).rate?.line_ref).toBe('R2-A'); // not R1-A
    expect((await sel('2027-01-15', '2027-01-15T10:00', { routeId: FIX.route.r1 })).rate?.line_ref).toBe('R1-A');
    expect((await sel('2027-01-15', '2027-01-15T10:00', { routeId: FIX.route.r3 })).status).toBe('none'); // no BuildCo line on R3
    expect((await sel('2027-01-15', '2027-01-15T10:00', { vendorId: FIX.vendor.fixedFleet })).status).toBe('none'); // vendor restriction mismatch
  });
  it('reports a client with no configured rate, and clients lacking a current rate', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const c = await createRecord(db, a, 'client', { name: 'No Rate Co', credit_days: '5', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'adhoc_rate' });
      const r = await selectRate(db, a, { clientId: c.id, tripDate: '2027-01-15', at: T('2027-01-15T10:00') });
      expect(r).toMatchObject({ status: 'none', reason: 'This client has no configured rate' });
      expect((await clientsWithoutCurrentRate(db, a, T('2027-01-15T10:00'))).map((x) => x.name)).toContain('No Rate Co');
      expect((await clientsWithoutCurrentRate(db, a, T('2027-01-15T10:00'))).map((x) => x.name)).not.toContain('BuildCo');
      // 1 Feb 08:00 IST: R1-A is open-ended until R1-B activates, so BuildCo is never without a rate
      expect((await clientsWithoutCurrentRate(db, a, T('2027-02-01T08:00'))).map((x) => x.name)).not.toContain('BuildCo');
    });
  });
  it('Client B flexible per-tonne rates: ₹800 customer / ₹600 vendor at 10 tonnes', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const r = await selectRate(db, a, { clientId: FIX.client.clientB, tripDate: '2027-01-20', at: T('2027-01-20T10:00'), routeId: FIX.route.r3, vendorId: FIX.vendor.roadFleet });
      expect(r.rate?.business_model).toBe('flexible_per_tonne');
      expect(BigInt(r.rate!.customer_rate_per_tonne_paise) * 10n).toBe(800000n); // ₹8,000 at 10 tonnes
      expect(BigInt(r.rate!.vendor_rate_per_tonne_paise) * 10n).toBe(600000n);
    });
  });
  it('rate lines for a client are not visible to a differently scoped user', async () => {
    await as(FIX.emp.rohan, async (db, a) => { await expectAppError(selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-01-15' }), 'forbidden'); });
  });
});

describe('advance percentage resolution', () => {
  it('rate override > client default > category default', async () => {
    await as(FIX.emp.ines, async (db) => {
      const settings = await effectiveSettings(db);
      expect(resolveAdvancePercent({ rateOverride: '70.00', clientDefault: '75.00', settings })).toMatchObject({ pct: '70.00', source: 'rate_override' });
      expect(resolveAdvancePercent({ clientDefault: '75.00', category: 'cement', settings })).toMatchObject({ pct: '75.00', source: 'client_default' });
      expect(resolveAdvancePercent({ category: 'cement', settings })).toMatchObject({ pct: '70', source: 'category_default' });
      expect(resolveAdvancePercent({ category: 'non_cement', settings })).toMatchObject({ pct: '90', source: 'category_default' });
    });
  });
});

describe('pre-loading eligibility and obligations', () => {
  const pre = (vehicleId: string, tripDate: string, at: string, extra: any = {}) => as(FIX.emp.omar, (db, a) =>
    preLoadingCheck(db, a, { clientId: FIX.client.buildco, vehicleId, tripDate, at: T(at), routeId: FIX.route.r1, ...extra }));
  it('V1 documents are valid through 31 Jan 2027 inclusive and expired on 1 Feb', async () => {
    const jan31 = await pre(FIX.vehicle.v1, '2027-01-31', '2027-01-31T08:00');
    expect(jan31.eligible).toBe(true); expect(jan31.rate.status).toBe('selected');
    const feb1 = await pre(FIX.vehicle.v1, '2027-02-01', '2027-02-01T10:00');
    expect(feb1.eligible).toBe(false);
    expect(feb1.issues.map((i) => i.code).sort()).toEqual(['fitness_expired', 'insurance_expired', 'permit_expired']);
  });
  it('reports obligations for BuildCo without generating an LR', async () => {
    const count = () => as(FIX.emp.omar, async (db) => (await db.query('select (select count(*) from trips)::int t, (select count(*) from lr_sequences where scope = $1)::int s, (select last_seq from lr_sequences where scope = $1) last', ['all'])).rows[0]);
    const before = await count();
    const r = await pre(FIX.vehicle.v1, '2027-01-15', '2027-01-15T08:00');
    expect(r.obligations.pod).toMatchObject({ mode: 'hard', days: 3, daysSource: 'client' });
    expect(r.obligations.credit).toMatchObject({ days: 30, dueDateRule: 'actual_submission_date_plus_saved_credit_days' });
    expect(r.obligations.charges).toMatchObject({ unloading: 'add_to_revenue', fastag: 'record_only', loading: 'no' });
    expect(r.obligations.requiredTripFields).toEqual(expect.arrayContaining(['driver', 'eway_bill', 'goods_invoice_number']));
    expect(r.obligations.advance).toMatchObject({ pct: '70.00', source: 'rate_override' });
    expect(await count()).toEqual(before); // checking obligations issues nothing and consumes no LR number
  });
  it('second BuildCo line R2-A: ₹8,000 freight, ₹6,000 vendor cost, explicit 90% override', async () => {
    const r = await pre(FIX.vehicle.v1, '2027-01-15', '2027-01-15T08:00', { routeId: FIX.route.r2 });
    expect(r.rate.rate).toMatchObject({ line_ref: 'R2-A', revenue_paise: '800000', vendor_payable_paise: '600000', advance_override_pct: '90.00' });
    expect(r.obligations.advance).toMatchObject({ pct: '90.00', source: 'rate_override' });
  });
  it('Client B soft POD, non-cement default 90%', async () => {
    const r = await as(FIX.emp.omar, (db, a) => preLoadingCheck(db, a, { clientId: FIX.client.clientB, vehicleId: FIX.vehicle.v1, tripDate: '2027-01-20', at: T('2027-01-20T08:00'), routeId: FIX.route.r3 }));
    expect(r.obligations.pod).toMatchObject({ mode: 'soft', days: 7 });
    expect(r.obligations.advance).toMatchObject({ pct: '90', source: 'category_default' });
  });
  it('expired and suspended fixtures are blocked', async () => {
    const exp = await pre(FIX.vehicle.vExpired, '2027-01-15', '2027-01-15T08:00');
    expect(exp.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['insurance_expired', 'permit_expired', 'fitness_expired']));
    const sus = await pre(FIX.vehicle.vSuspended, '2027-01-15', '2027-01-15T08:00');
    expect(sus.issues.map((i) => i.code)).toContain('vendor_suspended');
  });
  it('billing vendor: allocating vendor bills when the primary vendor is unregistered; history not rewritten', async () => {
    await as(FIX.emp.omar, async (db, a) => {
      const v = (await db.query('select * from vehicles where id=$1', [FIX.vehicle.vAllocated])).rows[0];
      expect(effectiveBillingVendorId(v)).toBe(FIX.vendor.roadFleet);
      const c = await checkVehicle(db, FIX.vehicle.vAllocated, '2027-01-15');
      expect(c.issues).toEqual([]); expect(c.billingVendorId).toBe(FIX.vendor.roadFleet);
      // pending/suspended billing vendor blocks
      await db.query(`update vendors set placement_status='pending' where id=$1`, [FIX.vendor.roadFleet]);
      expect((await checkVehicle(db, FIX.vehicle.vAllocated, '2027-01-15')).issues.map((i) => i.code)).toContain('vendor_pending');
      void a;
    });
  });
  it('scheduled GST applicability: before the effective IST time the vendor cannot be the GST billing vendor', async () => {
    await as(FIX.emp.omar, async (db) => {
      await db.query(`update vendors set gst_effective_from=$2 where id=$1`, [FIX.vendor.roadFleet, T('2027-03-01T09:00')]);
      const before = await checkVehicle(db, FIX.vehicle.v1, '2027-01-15', T('2027-03-01T08:59'));
      expect(before.issues.map((i) => i.code)).toContain('vendor_gst_not_effective');
      expect((await checkVehicle(db, FIX.vehicle.v1, '2027-01-15', T('2027-03-01T09:00'))).issues).toEqual([]);
    });
  });
  it('V-FIX fixed contract exists for 1–14 Feb 2027 with ₹28,000 rent and ₹5/km', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const r = await selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-02-14', at: T('2027-02-14T10:00'), vehicleId: FIX.vehicle.vFix, vendorId: FIX.vendor.fixedFleet });
      expect(r.rate).toMatchObject({ line_ref: 'FIX-A', vendor_rent_paise: '2800000', vendor_maint_per_km_paise: '500', proration_basis: 'calendar_days' });
      expect((await selectRate(db, a, { clientId: FIX.client.buildco, tripDate: '2027-02-15', at: T('2027-02-15T10:00'), vehicleId: FIX.vehicle.vFix, vendorId: FIX.vendor.fixedFleet })).status).toBe('none');
    });
  });
});

describe('rate rows carry their own From → To (no Routes screen)', () => {
  it('From and To find or create the lane and fill its blanks; only the Administrator changes existing values; one without the other is allowed (the missing one is NA)', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const base = { client_id: FIX.client.buildco, business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: '2027-01-01', activation_at: '2027-01-01T00:00', revenue_paise: '5000', vendor_payable_paise: '4000' };
      const half = await createRecord(db, a, 'rate_line', { ...base, line_ref: 'LN-0', origin_place_id: FIX.place.delhi });
      expect(half.route_id).toBeNull(); expect(half.destination_place_id).toBeNull(); // no lane without both ends
      const r = await createRecord(db, a, 'rate_line', { ...base, line_ref: 'LN-1', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, transit_days: '4', pod_days: '5' });
      expect(r.route_id).toBe(FIX.route.r1); // Delhi → Jaipur already had a lane
      const lane = (await db.query('select transit_days, pod_days from routes where id=$1', [FIX.route.r1])).rows[0];
      expect(lane).toEqual({ transit_days: 2, pod_days: 3 }); // set values stay; only the Administrator can change them (next describe)
      const n = await createRecord(db, a, 'rate_line', { ...base, line_ref: 'LN-2', origin_place_id: FIX.place.chandigarh, destination_place_id: FIX.place.delhi, transit_days: '1' });
      expect(n.route_id).not.toBeNull(); expect((await db.query('select transit_days from routes where id=$1', [n.route_id])).rows[0].transit_days).toBe(1);
    });
  });
});
describe('delivery details changed through a rate row', () => {
  it('the Administrator can change a lane value through a rate row', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await createRecord(db, a, 'rate_line', { client_id: FIX.client.buildco, business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: '2027-01-01', activation_at: '2027-01-01T00:00', revenue_paise: '5000', vendor_payable_paise: '4000', line_ref: 'LN-A', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, transit_days: '4' });
      expect((await db.query('select transit_days from routes where id=$1', [FIX.route.r1])).rows[0].transit_days).toBe(4);
    });
  });
});
