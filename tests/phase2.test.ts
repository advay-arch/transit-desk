import { describe, expect, it } from 'vitest';
import { loadActor, advanceRouting, type Actor } from '../src/lib/access';
import { getPool, type Db } from '../src/lib/db';
import { createRecord } from '../src/lib/masters/service';
import { saveBank } from '../src/lib/masters/vendor';
import { submitDiesel, reviewDiesel } from '../src/lib/fuel';
import { saveSettings } from '../src/lib/workflow';
import { istLocalToUtc } from '../src/lib/time';
import { buildQuote } from '../src/lib/pricing';
import { tripBlockers, cleanTripInput, saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, createMissingTrip, reviewMissingTrip, approveFixedAmount, approveCapException, getTrip, listTrips, tripQuote, nextSeq } from '../src/lib/trips';
import { allocateByPercent, saveAdvance, submitAdvance, financeDecide, managerDecide, adminDecide, createBatch, verifyBatch, recordPayment, returnPayment, decideReturn, batchWorkbook, getBatch, recoveryInfo, getAdvance } from '../src/lib/advances';
import { recordReading, correctReading, listReadings } from '../src/lib/readings';
import { readAttachment } from '../src/lib/files';
import { FIX, inOrg, expectAppError } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF proof\n');
const proof = (n: string) => ({ filename: n, bytes: PDF });
const E = FIX.emp;
const EXTRA = { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' };
let n = 0;
const BASE = (over: any = {}) => ({ hard_lr_ref: `T2-${Date.now()}-${++n}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA, ...over });

async function actors(db: Db) {
  const a = async (id: string) => loadActor(db, id);
  return { omar: await a(E.omar), north: await a(E.north), south: await a(E.manager_south), hari: await a(E.hari), finch: await a(E.finch), casey: await a(E.casey), asha: await a(E.asha), ines: await a(E.ines), rohan: await a(E.rohan) };
}
type A = Awaited<ReturnType<typeof actors>>;
/** A trip taken all the way to LR issue through the real approval path. */
async function issued(db: Db, a: A, over: any = {}, reviewer: Actor = a.north) {
  const t = await saveRequisition(db, a.omar, BASE(over));
  await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, reviewer, t.id, 'approve');
  await submitTrip(db, a.omar, t.id); return reviewTrip(db, reviewer.role === 'operations_manager' ? a.hari : reviewer, t.id, 'approve');
}

// payment dates track the real IST day (the sheet is verified at the database clock)
const TODAY_IST = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

describe('acceptance examples (fixtures)', () => {
  it('LR-A: ₹12,000 + ₹500 unloading = ₹12,500 revenue, ₹10,000 cost, ₹2,000 margin (unloading is also a cost), ₹7,000 advance, ₹4,150 bank, ₹60 discount', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = (await getTrip(db, a.finch, FIX.trip.lrA)).trip;
      expect(t.hard_lr_ref).toBe('HARD-2027-001'); expect(t.status).toBe('issued'); expect(t.lr_no).toMatch(/^TD-\d{6}$/); expect(t.trip_no).toMatch(/^TRIP-\d{6}$/);
      expect(t.quote.components).toMatchObject({ base: '1200000', revenue: '1250000', vendorCost: '1000000', margin: '200000', charges: { unloading: '50000' } });
      expect(t.quote.rate).toMatchObject({ line_ref: 'R1-A', revision: 1 }); expect(t.quote.advance).toMatchObject({ pct: '70.00', source: 'rate_override', target: '700000' });
      const adv = (await getAdvance(db, a.finch, (await db.query('select id from advances where trip_id=$1', [FIX.trip.lrA])).rows[0].id)).advance;
      expect(adv).toMatchObject({ diesel_litres: '30.00', diesel_rate_paise: '9500', diesel_paise: '285000', cash_trf_paise: '300000', fastag_paise: '50000', unloading_paise: '50000', bhatta_paise: '15000', total_paise: '700000', bank_paise: '415000', diesel_discount_paise: '6000', status: 'paid' });
      const hist = (await getAdvance(db, a.finch, adv.id)).events.map((e: any) => e.kind);
      expect(hist).toEqual(['created', 'submitted', 'escalated_to_manager', 'manager_approved', 'admin_approved', 'finance_final_accepted', 'batched', 'sheet_verified', 'payment_recorded']);
      const pay = (await db.query('select * from advance_payments')).rows; expect(pay).toHaveLength(1); expect(pay[0]).toMatchObject({ amount_paise: '415000', utr: 'SYNTHUTR0001', kind: 'bank' });
      expect(await recoveryInfo(db, a.finch, FIX.trip.lrA)).toMatchObject({ totalAdvancePaise: '700000', bankPaidPaise: '415000', dieselPaise: '285000', lrNo: t.lr_no, hardLrRef: 'HARD-2027-001' });
    });
  });
  it('LR-B and the Client B per-tonne trip; Client B stays outside BuildCo', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const b = (await getTrip(db, a.finch, FIX.trip.lrB)).trip; const c = (await getTrip(db, a.finch, FIX.trip.clientB)).trip;
      expect(b.quote.components).toMatchObject({ revenue: '800000', vendorCost: '600000' }); expect(b.quote.advance).toMatchObject({ pct: '90.00', target: '540000' });
      expect(c.quote.components).toMatchObject({ revenue: '800000', vendorCost: '600000' }); expect(c.quote.advance).toMatchObject({ pct: '90', source: 'category_default', target: '540000' });
      expect(c.client_id).toBe(FIX.client.clientB); expect(c.client_id).not.toBe(b.client_id);
      const onlyBuildco = (await listTrips(db, a.finch, { clientId: FIX.client.buildco })).rows.map((r) => r.id);
      expect(onlyBuildco).toContain(FIX.trip.lrA); expect(onlyBuildco).not.toContain(FIX.trip.clientB);
    });
  });
  it('fixed readings: V-FIX 10,000 to 10,300 is 300 km with both private proofs', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const r = (await listReadings(db, a.hari, { vehicleId: FIX.vehicle.vFix }))[0];
      expect(Number(r.derived_km)).toBe(300); expect(r.opening_proof_id).toBeTruthy(); expect(r.closing_proof_id).toBeTruthy(); expect(r.opening_proof_id).not.toBe(r.closing_proof_id);
    });
  });
  it('fixed LR (monthly rental): no per-LR price, the LR issues, Finance approves the vendor amount, and the advance is 75% of it (10,000 -> 7,500)', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); const at = new Date('2027-02-05T06:00:00Z');
      const t = await saveRequisition(db, a.omar, BASE({ vehicle_id: FIX.vehicle.vFix, driver_id: FIX.driver.d2, trip_date: '2027-02-05' }));
      const q = await buildQuote(db, a.finch, t, { at });
      expect(q).toMatchObject({ ok: true, fixedNoLrPrice: true, contractType: 'fixed' });
      expect(q.retainedInputs).toMatchObject({ vendor_rent_paise: '2800000', proration_basis: 'calendar_days' });
      await submitRequisition(db, a.omar, t.id, at); await reviewRequisition(db, a.north, t.id, 'approve', undefined, at);
      await submitTrip(db, a.omar, t.id, at); const issuedT = await reviewTrip(db, a.hari, t.id, 'approve', { now: at });
      await expectAppError(saveAdvance(db, a.hari, issuedT.id, { cash_trf: '7500' }), 'conflict', 'Finance must approve'); // no amount yet
      await expectAppError(approveFixedAmount(db, a.omar, issuedT.id, '10000', 'x'), 'forbidden');
      await approveFixedAmount(db, a.finch, issuedT.id, '10000', 'Rental sheet FIX-1');
      const adv = await saveAdvance(db, a.hari, issuedT.id, { cash_trf: '7500' });
      expect(adv).toMatchObject({ basis: 'actual', basis_amount_paise: '1000000', pct: '75.00', target_paise: '750000', contract_type: 'fixed' });
    });
  });
});

describe('requisition validation and pre-loading checks', () => {
  it('requires unique hard LR ref (case-insensitive), consignee, date, positive tonnes; keeps field errors', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await saveRequisition(db, a.omar, BASE({ hard_lr_ref: 'dup-1' }));
      await expectAppError(saveRequisition(db, a.omar, BASE({ hard_lr_ref: 'DUP-1' })), 'validation', 'hard_lr_ref');
      const e = await expectAppError(saveRequisition(db, a.omar, BASE({ consignee: '', tonnes: '0', trip_date: '2027-13-40' })), 'validation');
      expect(Object.keys(e.fields)).toEqual(expect.arrayContaining(['consignee', 'tonnes', 'trip_date']));
    });
  });
  it('goods: at most 5 lines, a used line needs a description, net cannot exceed gross', () => {
    const g = (i: number) => ({ description: `g${i}`, gross_kg: '10', net_kg: '9' });
    expect(cleanTripInput({ ...BASE(), goods: [1, 2, 3, 4, 5, 6].map(g) }).e.goods).toMatch(/at most 5/);
    expect(cleanTripInput({ ...BASE(), goods: [{ description: '', gross_kg: '5' }] }).e['goods.0.description']).toBeTruthy();
    expect(cleanTripInput({ ...BASE(), goods: [{ description: 'x', gross_kg: '5', net_kg: '6' }] }).e['goods.0.net_kg']).toMatch(/exceed/);
    const ok = cleanTripInput({ ...BASE(), goods: [g(1), { description: '', gross_kg: '', net_kg: '' }] });
    expect(ok.e).toEqual({}); expect(ok.v.goods).toHaveLength(1);
  });
  it('a requisition needs gate times; container, seal and hard-copy LR are optional', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE({ transit_days: '2', extra: { ...EXTRA, gate_out: '' } })); // the draft still saves
      await expectAppError(submitRequisition(db, a.omar, t.id), 'validation', 'extra.gate_out');
      const bare = await saveRequisition(db, a.omar, BASE({ hard_lr_ref: '', transit_days: '2', extra: { ...EXTRA, container_number: '', seal_number: '' } }));
      expect(bare.hard_lr_ref).toBeNull();
      await submitRequisition(db, a.omar, bare.id);
    });
  });
  it('client mandatory-field switches apply on submit and name the field', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE({ driver_id: '', extra: {} })); // draft saves with missing client fields
      const e = await expectAppError(submitRequisition(db, a.omar, t.id), 'validation');
      expect(Object.keys(e.fields)).toEqual(expect.arrayContaining(['driver_id', 'extra.goods_invoice_number', 'extra.eway_bill']));
    });
  });
  it('inclusive document validity, and vendor approval block beside the vehicle field; GST does not block a trip', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await db.query(`update vehicles set insurance_valid_to='2027-01-19' where id=$1`, [FIX.vehicle.v1]);
      const exp = await saveRequisition(db, a.omar, BASE());
      expect((await expectAppError(submitRequisition(db, a.omar, exp.id), 'validation')).fields.vehicle_id).toMatch(/insurance expired on 2027-01-19/);
      await db.query(`update vehicles set insurance_valid_to='2027-01-20' where id=$1`, [FIX.vehicle.v1]); // valid through the trip date, inclusive
      await submitRequisition(db, a.omar, exp.id);
      const susp = await saveRequisition(db, a.omar, BASE({ vehicle_id: FIX.vehicle.vSuspended }));
      expect((await expectAppError(submitRequisition(db, a.omar, susp.id), 'validation')).fields.vehicle_id).toMatch(/not approved/);
      const noGst = await createRecord(db, a.hari, 'vehicle', { number: 'DL01NG0009', primary_vendor_id: FIX.vendor.unregFleet, vehicle_type: 'Truck', rated_tonnes: '10', insurance_valid_to: '2027-12-31', permit_valid_to: '2027-12-31', fitness_valid_to: '2027-12-31' });
      const dr = await createRecord(db, a.hari, 'driver', { name: 'NG Driver', phone: '9000000099', vendor_id: FIX.vendor.unregFleet });
      const ng = await saveRequisition(db, a.omar, BASE({ vehicle_id: noGst.id, driver_id: dr.id }));
      await submitRequisition(db, a.omar, ng.id); // GST is checked at billing, not at trip creation
      const alloc = await saveRequisition(db, a.omar, BASE({ vehicle_id: FIX.vehicle.vAllocated })); // allocator RoadFleet is GST-billing, so it passes
      await submitRequisition(db, a.omar, alloc.id);
      const row = (await db.query('select primary_vendor_id, allocating_vendor_id, billing_vendor_id from trips where id=$1', [alloc.id])).rows[0];
      expect(row).toEqual({ primary_vendor_id: FIX.vendor.unregFleet, allocating_vendor_id: FIX.vendor.roadFleet, billing_vendor_id: FIX.vendor.roadFleet });
    });
  });
  it('the lane follows origin and destination; everyone except Finance creates; client scope is enforced', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE({ origin_place_id: FIX.place.ludhiana }));
      expect(t.route_id).not.toBe(FIX.route.r1); // Ludhiana → Jaipur found or created its own lane; no Route is chosen
      expect((await saveRequisition(db, a.hari, BASE({ hard_lr_ref: `HEAD-${Date.now()}` }))).created_by).toBe(E.hari); // Q1: Operations Head and Admin may create trips too
      expect((await saveRequisition(db, a.asha, BASE({ hard_lr_ref: `ADM-${Date.now()}` }))).created_by).toBe(E.asha);
      await expectAppError(saveRequisition(db, a.finch, BASE()), 'forbidden');
    });
  });
});

describe('approvals, separation, return and issue', () => {
  it('full path issues ONE trip number and ONE LR; later actions never renumber; issued values are immutable', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await issued(db, a);
      expect(t.lr_no).toMatch(/^TD-\d{6}$/);
      const next = await issued(db, a);
      expect(Number(next.lr_no.slice(3))).toBe(Number(t.lr_no.slice(3)) + 1);
      await expectAppError(reviewTrip(db, a.hari, t.id, 'approve'), 'conflict');
      await expectAppError(saveRequisition(db, a.omar, BASE(), { id: t.id }), 'conflict');
      for (const sql of ['update trips set tonnes=99 where id=$1', `update trips set status='trip_draft' where id=$1`]) {
        await db.query('savepoint imm'); await expect(db.query(sql, [t.id])).rejects.toThrow(/immutable/); await db.query('rollback to savepoint imm');
      }
      expect((await tripQuote(db, a.hari, t.id)).hash).toBe(t.quote.hash); // issued quote is frozen
    });
  });
  it('maker and reviewer must differ; only authorised, in-scope reviewers; Executive cannot review', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE());
      await submitRequisition(db, a.omar, t.id);
      await expectAppError(reviewRequisition(db, a.omar, t.id, 'approve'), 'forbidden');
      await expectAppError(reviewRequisition(db, a.finch, t.id, 'approve'), 'forbidden');
      await expectAppError(reviewRequisition(db, a.south, t.id, 'approve'), 'not_found'); // outside South's region/client scope
      await db.query('update trips set created_by=$2 where id=$1', [t.id, E.hari]); // head prepared it, so head cannot review it
      await expectAppError(reviewRequisition(db, a.hari, t.id, 'approve'), 'forbidden'); // the first approval is the Manager's
      await db.query('update trips set created_by=$2 where id=$1', [t.id, E.north]);
      await expectAppError(reviewRequisition(db, a.north, t.id, 'approve'), 'forbidden', 'different people');
      await db.query('update trips set created_by=$2 where id=$1', [t.id, E.omar]);
      await reviewRequisition(db, a.north, t.id, 'approve');
    });
  });
  it('return keeps history and revalidates; the executive resubmits', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE({ consignee: 'Wrong site' }));
      await submitRequisition(db, a.omar, t.id);
      await expectAppError(reviewRequisition(db, a.north, t.id, 'return'), 'validation', 'reason');
      await reviewRequisition(db, a.north, t.id, 'return', 'Consignee is wrong');
      await saveRequisition(db, a.omar, BASE({ consignee: 'Right site', hard_lr_ref: t.hard_lr_ref }), { id: t.id });
      await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve');
      await db.query(`update vehicles set permit_valid_to='2027-01-01' where id=$1`, [FIX.vehicle.v1]); // lapses before final approval
      await expectAppError(submitTrip(db, a.omar, t.id), 'validation', 'vehicle_id');
      await db.query(`update vehicles set permit_valid_to='2027-12-31' where id=$1`, [FIX.vehicle.v1]);
      await submitTrip(db, a.omar, t.id); await reviewTrip(db, a.hari, t.id, 'return', { reason: 'Wrong charge' });
      expect((await getTrip(db, a.hari, t.id)).events.map((e: any) => e.kind)).toEqual(['created', 'requisition_submitted', 'requisition_returned', 'edited', 'requisition_submitted', 'requisition_approved', 'trip_submitted', 'trip_returned']);
      expect((await getTrip(db, a.hari, t.id)).trip.status).toBe('requisition_returned'); // straight back to whoever raised it
      await expectAppError(submitTrip(db, a.omar, t.id), 'conflict'); // no direct trip resubmit
    });
  });
  it('stale quote is caught at approval; an explicit rate choice resolves equal competing rates', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE({ trip_date: '2027-01-21' }));
      await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id);
      const seen = (await tripQuote(db, a.hari, t.id)).hash;
      await db.query(`update rate_lines set revision = revision + 1 where id=$1`, [FIX.rate.r1a]); // a revision lands after the reviewer looked
      await expectAppError(reviewTrip(db, a.hari, t.id, 'approve', { quoteHash: seen }), 'conflict', 'changed since you reviewed');
      await reviewTrip(db, a.hari, t.id, 'approve', { quoteHash: (await tripQuote(db, a.hari, t.id)).hash });
      // equal competing rates for a new client
      const c = await createRecord(db, a.ines, 'client', { name: 'Tie Co', credit_days: '5', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'contract_rate' });
      const mk = async (ref: string) => { const r = await createRecord(db, a.asha, 'rate_line', { business_type: 'Cement', vehicle_type: 'Truck 20ft', line_ref: ref, client_id: c.id, business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: '2027-01-01', activation_at: '2026-12-01T00:00', revenue_paise: '5000', vendor_payable_paise: '3000', advance_override_pct: '50' }); return r; };
      const t1 = await mk('TIE-1'); await mk('TIE-2');
      const tt = await saveRequisition(db, a.omar, BASE({ client_id: c.id }));
      const q = await buildQuote(db, a.finch, tt); expect(q.blockers[0].code).toBe('ambiguous_rate'); expect(q.candidates).toHaveLength(2);
      expect((await buildQuote(db, a.finch, tt, { rateLineId: t1.id })).ok).toBe(true);
    });
  });
  it('effective-time cutoff: R1-B takes over from 09:00 IST on 1 Feb; 08:59 still prices on R1-A with no gap', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await saveRequisition(db, a.omar, BASE({ trip_date: '2027-02-01' }));
      const at = (s: string) => istLocalToUtc(s);
      const before = await buildQuote(db, a.finch, t, { at: at('2027-02-01T08:59') }); const after = await buildQuote(db, a.finch, t, { at: at('2027-02-01T09:00') });
      expect(before.rate?.line_ref).toBe('R1-A'); expect(before.components.base).toBe('1200000');
      expect(after.rate?.line_ref).toBe('R1-B'); expect(after.components.base).toBe('1300000');
    });
  });
  it('the vendor cost an executive types is never kept: the manager keys it, and a cost at or above the revenue then goes to the Administrator; missing revenue is refused; vendor supply type is enforced', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const north = { ...a.north, managerScopeType: 'all' as const, managerScopeValue: null, assignedClientIds: [] }; // the fixture manager covers one region only
      const c = await createRecord(db, a.ines, 'client', { name: 'Margin Co', credit_days: '5', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'adhoc_rate' });
      const mk = async (over: any) => saveRequisition(db, a.omar, BASE({ client_id: c.id, ...over }));
      const bad = await mk({ manual_revenue: '10000', manual_vendor_cost: '10000' });
      const sub = await submitRequisition(db, a.omar, bad.id);
      expect(sub).toMatchObject({ review_level: 'manager', manual_vendor_cost_paise: null });
      await expectAppError(reviewRequisition(db, north, bad.id, 'approve'), 'validation', 'vendor_cost');
      expect(await reviewRequisition(db, north, bad.id, 'approve', undefined, new Date(), { vendorCost: '10000', charges: {} })).toMatchObject({ status: 'requisition_submitted', review_level: 'administrator' });
      const good = await mk({ manual_revenue: '10000' }); await submitRequisition(db, a.omar, good.id);
      expect((await reviewRequisition(db, north, good.id, 'approve', undefined, new Date(), { vendorCost: '8000', charges: { loading: '100' } })).status).toBe('trip_draft');
      // none of it is shown to the executive or to Invoicing, in the trip, the list or the quote
      for (const who of [a.omar, a.ines]) { const seen = JSON.stringify([(await getTrip(db, who, good.id)).trip, (await listTrips(db, who, { limit: 200 })).rows.find((r) => r.id === good.id), await tripBlockers(db, who, good.id)]); expect(seen).not.toMatch(/800000|810000|190000|"loading"/); }
      expect(JSON.stringify(await tripBlockers(db, north, good.id))).toMatch(/800000/);
      const none = await mk({ manual_vendor_cost: '8000' });
      await expectAppError(submitRequisition(db, a.omar, none.id), 'validation', 'manual_revenue');
      const veh = (await db.query('select primary_vendor_id from vehicles where id=$1', [FIX.vehicle.v1])).rows[0].primary_vendor_id;
      await db.query(`update vendors set supply_type='fixed' where id=$1`, [veh]);
      await expectAppError(mk({ manual_revenue: '10000', manual_vendor_cost: '8000' }), 'validation', 'vehicle_id');
      await db.query(`update vendors set supply_type='both' where id=$1`, [veh]);
    });
  });
  it('vendor cost: 100% of the revenue or more is held for the Administrator, on typed and contract costs; a fixed vehicle keeps its minimum margin', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const mkClient = async (name: string, extra: any, vendorPayable = '10000') => {
        const c = await createRecord(db, a.ines, 'client', { name, credit_days: '5', credit_start: 'invoice_date', pod_mode: 'soft', ...extra });
        await createRecord(db, a.asha, 'rate_line', { business_type: 'Cement', vehicle_type: 'Truck 20ft', line_ref: `${name}-R`, client_id: c.id, business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: '2027-01-01', activation_at: '2026-12-01T00:00', revenue_paise: '12000', vendor_payable_paise: vendorPayable, advance_override_pct: '70' });
        return c; // the Administrator's own rate is live at once
      };
      const q = async (cid: string, over: any) => buildQuote(db, a.finch, await saveRequisition(db, a.hari, BASE({ client_id: cid, charges: { unloading: '500', 'claim.unloading': '500' }, ...over })));
      const adhoc = await mkClient('Adhoc Co', { revenue_mode: 'adhoc_rate' });
      expect((await q(adhoc.id, {})).blockers.map((b) => b.code)).toContain('revenue_missing');
      expect((await q(adhoc.id, { manual_revenue: '12500' })).blockers.map((b) => b.code)).toContain('vendor_cost_missing');
      const low = await q(adhoc.id, { manual_revenue: '12500', manual_vendor_cost: '13000' }); // revenue 13,000 with the billed charge: cost equal to revenue
      expect(low.blockers.map((b) => b.code)).toContain('margin_not_positive'); expect(low.needsAdmin).toBe(true);
      const ok = await q(adhoc.id, { manual_revenue: '12500', manual_vendor_cost: '11000' }); expect(ok.ok).toBe(true); expect(ok.components).toMatchObject({ revenue: '1300000', vendorCost: '1100000', margin: '150000' }); expect(ok.needsAdmin).toBeFalsy();
      // a contract client with an ad hoc vehicle keys the cost too; revenue comes from the rate row
      const con = await mkClient('Contract Co', { revenue_mode: 'contract_rate' });
      expect((await q(con.id, { manual_vendor_cost: '12501' })).blockers.map((b) => b.code)).toContain('margin_not_positive');
      // a fixed vehicle takes its cost from the rate row and cannot go below 5% margin
      const onlyClaim = { charges: { unloading: '1', 'claim.unloading': '500' } }; // billed ₹500, costs ₹1: margins stay as the rate rows set them
      await db.query('update vehicles set fixed_vehicle = true where id=$1', [BASE().vehicle_id]);
      const fx = await mkClient('FixedHi Co', {}, '12100'); // 12,500 revenue vs 12,100 cost = 3.2%
      expect((await q(fx.id, onlyClaim)).blockers.map((b) => b.code)).toContain('fixed_min_margin');
      expect((await q(fx.id, onlyClaim)).needsAdmin).toBe(true);
      const low5 = await saveRequisition(db, a.omar, BASE({ client_id: fx.id }));
      await expectAppError(approveCapException(db, a.finch, low5.id, 'x'), 'forbidden');
      await approveCapException(db, a.asha, low5.id, 'Agreed rate for this lane');
      const after = await buildQuote(db, a.finch, (await db.query('select * from trips where id=$1', [low5.id])).rows[0]);
      expect(after.blockers.map((b) => b.code)).not.toContain('fixed_min_margin'); expect((after.warnings ?? []).map((b) => b.code)).toContain('margin_excepted');
      const fxOk = await mkClient('FixedLo Co', {}, '10000'); expect((await q(fxOk.id, onlyClaim)).blockers.map((b) => b.code)).not.toContain('fixed_min_margin');
      const setMin = (pct: string) => saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', pump_rate_gate: 'off', min_margin_fixed_pct: pct });
      await expectAppError(saveSettings(db, a.finch, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', min_margin_fixed_pct: '2' }), 'forbidden'); // Administrator only
      await setMin('2'); expect((await q(fx.id, onlyClaim)).blockers.map((b) => b.code)).not.toContain('fixed_min_margin'); // 3.2% now clears
      await setMin('25'); expect((await q(fxOk.id, onlyClaim)).blockers.map((b) => b.code)).toContain('fixed_min_margin'); // 20% no longer does
      await db.query('update vehicles set fixed_vehicle = false where id=$1', [BASE().vehicle_id]);
      // 97.6% of the revenue is the manager's to approve; 100% and above is held until an Administrator excepts it
      const near = await mkClient('Near Co', { revenue_mode: 'contract_rate' }, '12200'); expect((await q(near.id, onlyClaim)).blockers).toEqual([]);
      const hi = await mkClient('HiCost Co', { revenue_mode: 'contract_rate' }, '12499'); // with the ₹1 charge, exactly the ₹12,500 revenue
      const tr = await saveRequisition(db, a.hari, BASE({ client_id: hi.id, ...onlyClaim }));
      const held = await buildQuote(db, a.finch, tr); expect(held.blockers.map((b) => b.code)).toEqual(['margin_not_positive']); expect(held).toMatchObject({ needsAdmin: true, blockers: [{ message: expect.stringContaining('100.0%') }] });
      await expectAppError(approveCapException(db, a.finch, tr.id, 'x'), 'forbidden'); // Finance cannot
      await expectAppError(approveCapException(db, a.asha, tr.id, ''), 'validation', 'reason');
      await approveCapException(db, a.asha, tr.id, 'Owner approved higher vendor rate');
      const hq = await buildQuote(db, a.finch, (await getTrip(db, a.finch, tr.id)).trip); expect(hq.ok).toBe(true); expect(hq.warnings![0].code).toBe('margin_excepted');
      expect(hq.components).toMatchObject({ revenue: '1250000', vendorCost: '1249900', margin: '0' });
      const within = await mkClient('Within Co', { revenue_mode: 'contract_rate' }, '11400'); // exactly 95% of base freight
      expect((await q(within.id, {})).ok).toBe(true);
    });
  });
});

describe('missing-trip path', () => {
  it('needs a reason, then Operations Head, then Finance; no step can be skipped or taken by the wrong role', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await expectAppError(createMissingTrip(db, a.omar, BASE(), ' '), 'validation', 'missing_reason');
      const t = await createMissingTrip(db, a.omar, BASE(), 'Truck left before the requisition was raised');
      expect(t.status).toBe('missing_head_review');
      await expectAppError(reviewMissingTrip(db, a.finch, t.id, 'approve'), 'forbidden'); // Finance cannot jump the Operations Head step
      await expectAppError(reviewTrip(db, a.hari, t.id, 'approve'), 'conflict'); // regular reviewers cannot issue it
      await expectAppError(reviewMissingTrip(db, a.omar, t.id, 'approve'), 'forbidden');
      expect((await reviewMissingTrip(db, a.hari, t.id, 'approve')).status).toBe('missing_finance_review');
      await expectAppError(reviewMissingTrip(db, a.hari, t.id, 'approve'), 'forbidden'); // head cannot also be Finance
      const issuedT = await reviewMissingTrip(db, a.finch, t.id, 'approve');
      expect(issuedT.status).toBe('issued'); expect(issuedT.lr_no).toBeTruthy();
    });
  });
});

describe('LR numbering', () => {
  it('calendar-year mode keeps a counter per year; the counter row is transactionally guarded', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await saveSettings(db, a.asha, 'lr_numbering', { lr_prefix: 'YR', sequence_mode: 'calendar_year', digits: 4, start_seq: 100 }, { effectiveFromIst: '2020-01-02T00:00' });
      const t1 = await issued(db, a); const t2 = await issued(db, a);
      const yr = new Date().toISOString().slice(0, 4);
      expect(t1.lr_no).toBe(`YR/${yr}/0100`); expect(t2.lr_no).toBe(`YR/${yr}/0101`);
      expect((await db.query(`select last_seq from lr_sequences where scope=$1`, [yr])).rows[0].last_seq).toBe(101);
    });
  });
});

describe('LR numbering under concurrency', () => {
  it('two simultaneous issuers on separate connections get different consecutive numbers: the second waits for the first to commit', async () => {
    const scope = `conc-${Date.now()}`; const pool = getPool();
    const open = async () => { const c = await pool.connect(); await c.query('begin'); await c.query("select set_config('app.org_id', $1, true)", [FIX.orgA]); return c; };
    const c1 = await open(); const c2 = await open();
    try {
      const a = await nextSeq(c1 as any, FIX.orgA, scope, 500);
      let second: number | null = null; const p2 = nextSeq(c2 as any, FIX.orgA, scope, 500).then((n) => (second = n));
      await Promise.race([p2, new Promise((r) => setTimeout(r, 400))]);
      expect(second).toBeNull(); // blocked on the row lock, not handed the same number
      await c1.query('commit'); await p2; await c2.query('commit');
      expect([a, second]).toEqual([500, 501]);
    } finally { await c1.query('rollback').catch(() => {}); await c2.query('rollback').catch(() => {}); c1.release(); c2.release(); }
  });
});

describe('advance request', () => {
  it('actual basis: ₹9,500 x 70% = ₹6,650; less ₹2,000 diesel and ₹300 unloading leaves ₹4,350 unallocated; ₹500 toll is staged separately', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const d = await submitDiesel(db, a.hari, { rate_date: '2027-01-20', location: 'Delhi', state: 'Delhi', rate: '100.00' }); await reviewDiesel(db, a.finch, d.id, 'approved');
      const t = await issued(db, a, { trip_date: '2027-01-20' });
      const adv = await saveAdvance(db, a.hari, t.id, { basis: 'actual', basis_amount: '9500', basis_reason: 'Vendor billed actuals', diesel_litres: '20.00', pump_id: FIX.pump.sample, unloading: '300', reimbursable_toll: '500' });
      expect(adv).toMatchObject({ target_paise: '665000', diesel_paise: '200000', unloading_paise: '30000', total_paise: '230000', unallocated_paise: '435000' });
      await expectAppError(submitAdvance(db, a.hari, adv.id), 'validation', 'total'); // cannot be submitted while unallocated
      const toll = (await db.query('select * from reimbursable_actuals where advance_id=$1', [adv.id])).rows;
      expect(toll).toEqual([expect.objectContaining({ kind: 'toll', amount_paise: '50000', status: 'staged' })]);
      await expectAppError(saveAdvance(db, a.hari, t.id, { basis: 'actual', basis_amount: '9500' }), 'validation', 'basis_reason');
    });
  });
  it('boundaries: ₹6,999.99 total on a ₹7,000 target is refused at submit; ₹7,000.01 is refused on save; percentage splits reconcile exactly', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await issued(db, a);
      const short = await saveAdvance(db, a.hari, t.id, { cash_trf: '6999.99' });
      expect(short.unallocated_paise).toBe('1');
      await expectAppError(submitAdvance(db, a.hari, short.id), 'validation', 'total');
      await expectAppError(saveAdvance(db, a.hari, t.id, { cash_trf: '7000.01' }), 'validation', 'total');
      const split = await saveAdvance(db, a.hari, t.id, { split_pct: { cash_trf: '33.33', fastag: '33.33', bhatta: '33.34' } });
      expect(BigInt(split.cash_trf_paise) + BigInt(split.fastag_paise) + BigInt(split.bhatta_paise)).toBe(700000n);
      await submitAdvance(db, a.hari, split.id);
      expect(allocateByPercent(1000n, { a: '33.33', b: '33.33', c: '33.34' })).toEqual({ a: 333n, b: 333n, c: 334n });
      expect(() => allocateByPercent(1000n, { a: '50', b: '49.99' })).toThrow();
    });
  });
  it('diesel: litres to 2 decimals, pending same-day rate needs Finance review, latest earlier approved applies, manual only if policy allows with a reason', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const base = { pump_id: FIX.pump.sample, cash_trf: '100' };
      const pending = await issued(db, a, { trip_date: '2027-01-12' });
      await expectAppError(saveAdvance(db, a.hari, pending.id, { ...base, diesel_litres: '10' }), 'validation', 'diesel_litres');
      const earlier = await issued(db, a, { trip_date: '2027-01-11' });
      const adv = await saveAdvance(db, a.hari, earlier.id, { ...base, diesel_litres: '10.00' });
      expect(adv).toMatchObject({ diesel_rate_paise: '9237', diesel_paise: '92370', diesel_rate_source: 'latest earlier approved 2027-01-10' });
      await expectAppError(saveAdvance(db, a.hari, earlier.id, { ...base, diesel_litres: '10.001' }), 'validation', 'diesel_litres');
      const none = await issued(db, a, { trip_date: '2027-01-05' });
      await expectAppError(saveAdvance(db, a.hari, none.id, { ...base, diesel_litres: '10', manual_diesel_rate: '90' }), 'validation', 'diesel_litres');
      await expectAppError(saveAdvance(db, a.hari, none.id, { ...base, diesel_litres: '10', manual_diesel_rate: '90' }, { manualDieselPolicy: true }), 'validation', 'manual_diesel_reason');
      const m = await saveAdvance(db, a.hari, none.id, { ...base, diesel_litres: '10', manual_diesel_rate: '90', manual_diesel_reason: 'Pump receipt' }, { manualDieselPolicy: true });
      expect(m).toMatchObject({ diesel_paise: '90000', diesel_rate_source: 'manual' });
    });
  });
});

describe('advance approval routing', () => {
  it('limit boundary: ₹6,000 is direct, ₹6,000.01 escalates, a blank limit escalates any positive amount', () => {
    expect(advanceRouting(600000n, 600000n)).toBe('direct'); expect(advanceRouting(600000n, 600001n)).toBe('escalate');
    expect(advanceRouting(null, 1n)).toBe('escalate'); expect(advanceRouting(null, 0n)).toBe('not_required');
  });
  it('direct accept within limit; above limit Finance cannot accept; blank-limit Finance cannot accept; chain Manager → Admin → Finance', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const small = await issued(db, a, { route_id: FIX.route.r2, origin_place_id: FIX.place.ludhiana, destination_place_id: FIX.place.delhi });
      const s = await saveAdvance(db, a.hari, small.id, { cash_trf: '5400' }); await submitAdvance(db, a.hari, s.id);
      await expectAppError(financeDecide(db, a.omar, s.id, 'accept'), 'forbidden');
      await expectAppError(financeDecide(db, a.finch, s.id, 'escalate'), 'conflict'); // within limit: accept or return
      await expectAppError(financeDecide(db, a.omar, s.id, 'accept'), 'forbidden');
      expect((await financeDecide(db, a.finch, s.id, 'accept')).status).toBe('approved');

      const big = await issued(db, a); const b = await saveAdvance(db, a.hari, big.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, b.id);
      await expectAppError(financeDecide(db, a.finch, b.id, 'accept'), 'forbidden', 'per-trip limit');
      await financeDecide(db, a.finch, b.id, 'escalate', 'Over limit');
      await expectAppError(adminDecide(db, a.asha, b.id, 'approve'), 'conflict'); // Manager must go first
      await expectAppError(managerDecide(db, a.south, b.id, 'approve'), 'not_found'); // out of region scope: the advance is invisible
      await expectAppError(managerDecide(db, a.hari, b.id, 'approve'), 'forbidden');
      await managerDecide(db, a.north, b.id, 'approve');
      await expectAppError(financeDecide(db, a.finch, b.id, 'accept'), 'conflict'); // not back with Finance yet
      await adminDecide(db, a.asha, b.id, 'approve');
      expect((await financeDecide(db, a.casey, b.id, 'accept')).status).toBe('approved'); // after Admin, Finance finalises regardless of limit
      expect((await getAdvance(db, a.finch, b.id)).events.map((e: any) => e.kind)).toEqual(['created', 'submitted', 'escalated_to_manager', 'manager_approved', 'admin_approved', 'finance_final_accepted']);
      expect((await getTrip(db, a.finch, big.id)).trip.lr_no).toBe(big.lr_no); // an advance never renumbers the LR
    });
  });
  it('return needs a reason, keeps history, and the requester can revise and resubmit', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const t = await issued(db, a); const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id);
      await expectAppError(financeDecide(db, a.finch, adv.id, 'return'), 'validation', 'reason');
      await financeDecide(db, a.finch, adv.id, 'return', 'Split diesel out');
      const rev = await saveAdvance(db, a.hari, t.id, { cash_trf: '6500', fastag: '500' }); expect(rev.revision).toBe(2);
      await submitAdvance(db, a.hari, rev.id);
      expect((await getAdvance(db, a.finch, rev.id)).events.map((e: any) => e.kind)).toEqual(['created', 'submitted', 'finance_returned', 'revised', 'submitted']); // one history
    });
  });
});

describe('batch, checker, UTR', () => {
  async function approved(db: Db, a: A, over: any = {}, cash = '5400') {
    const t = await issued(db, a, { route_id: FIX.route.r2, origin_place_id: FIX.place.ludhiana, destination_place_id: FIX.place.delhi, ...over });
    const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: cash }); await submitAdvance(db, a.hari, adv.id); await financeDecide(db, a.finch, adv.id, 'accept'); return adv;
  }
  it('preparer cannot verify; verification freezes payee (masked, hashed) and blocks later changes; grouped payment has one UTR over many allocations; duplicate UTR and double payment are refused', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const lrB = (await db.query(`select id from advances where trip_id=$1`, [FIX.trip.lrB])).rows[0];
      const x = await approved(db, a, {}, '5400');
      const batch = await createBatch(db, a.finch, { sheetDate: '2027-01-30', advanceIds: [lrB.id, x.id] });
      await expectAppError(createBatch(db, a.finch, { advanceIds: [lrB.id] }), 'conflict'); // already on a sheet
      await expectAppError(verifyBatch(db, a.finch, batch.id, 'verify'), 'forbidden', 'preparer');
      await expectAppError(recordPayment(db, a.finch, batch.id, { vendorId: FIX.vendor.roadFleet, utr: 'ABCDEFGH12', paidOn: '2026-12-20', amount: '10800' }), 'conflict', 'verified sheet');
      await verifyBatch(db, a.casey, batch.id, 'verify');
      const rows = (await db.query('select payee, payee_hash, allocation_revision from advance_batch_rows where batch_id=$1', [batch.id])).rows;
      expect(rows).toHaveLength(2); expect(JSON.stringify(rows)).not.toContain('000011110001'); expect(rows[0].payee.accountLast4).toBe('0001'); expect(rows[0].payee_hash).toBeTruthy();
      const g = (await getBatch(db, a.finch, batch.id)).groups; expect(g).toHaveLength(1); expect(g[0].bank).toBe(1080000n);
      const pay = { vendorId: FIX.vendor.roadFleet, paidOn: TODAY_IST };
      await expectAppError(recordPayment(db, a.finch, batch.id, { ...pay, utr: 'SYNTHUTR0001', amount: '10800' }, new Date()), 'validation', 'utr'); // UTR used by LR-A
      await expectAppError(recordPayment(db, a.finch, batch.id, { ...pay, utr: 'NEWUTR000001', amount: '5400' }, new Date()), 'validation', 'short_treatment'); // less, without saying why
      await expectAppError(recordPayment(db, a.finch, batch.id, { ...pay, utr: 'NEWUTR000001', amount: '10800.01' }, new Date()), 'validation', 'amount'); // more than calculated
      await expectAppError(recordPayment(db, a.finch, batch.id, { ...pay, paidOn: '2027-12-01', utr: 'NEWUTR000001', amount: '10800' }, new Date()), 'validation', 'paidOn'); // future
      await expectAppError(recordPayment(db, a.finch, batch.id, { ...pay, paidOn: '2026-12-01', utr: 'NEWUTR000001', amount: '10800' }, new Date()), 'validation', 'paidOn'); // before verification
      await saveBank(db, a.finch, { vendor_id: FIX.vendor.roadFleet, account_holder: 'Placeholder Holder', account_number: '000011119999', ifsc: 'TEST0000001', bank_name: 'Placeholder Bank', account_type: 'current' });
      await expectAppError(recordPayment(db, a.finch, batch.id, { ...pay, utr: 'NEWUTR000001', amount: '10800' }, new Date()), 'conflict', 'bank details changed'); // frozen payee revision
      // the checker returns the sheet, re-verifies against the new details on a rebuilt sheet, then payment is recorded
      await verifyBatch(db, a.casey, batch.id, 'return', 'Bank details changed after verification');
      const rebuilt = await createBatch(db, a.finch, { sheetDate: '2027-01-30', advanceIds: [lrB.id, x.id] });
      await verifyBatch(db, a.casey, rebuilt.id, 'verify');
      batch.id = rebuilt.id;
      const p = await recordPayment(db, a.finch, batch.id, { ...pay, utr: 'newutr000001', amount: '10800' }, new Date());
      expect(p.utr).toBe('NEWUTR000001');
      expect((await db.query('select amount_paise from payment_allocations where payment_id=$1 order by amount_paise', [p.id])).rows.map((r) => r.amount_paise)).toEqual(['540000', '540000']);
      await expectAppError(recordPayment(db, a.finch, batch.id, { ...pay, utr: 'OTHERUTR0002', amount: '10800' }, new Date()), 'conflict'); // duplicate bank payment on a paid sheet
      expect((await db.query('select status from advance_batches where id=$1', [batch.id])).rows[0].status).toBe('paid');
      // a failed transfer is returned, then retried with a new UTR
      const exec = { ...a.finch, role: 'finance_executive' as const, employeeId: a.casey.employeeId, overrides: {} };
      expect((await returnPayment(db, exec, p.id, 'Bank rejected the transfer')).status).toBe('recorded'); // only asked
      await expectAppError(decideReturn(db, exec, p.id, 'approve'), 'forbidden');
      expect((await decideReturn(db, a.finch, p.id, 'approve')).status).toBe('returned');
      const retry = await recordPayment(db, a.finch, batch.id, { ...pay, utr: 'RETRYUTR0003', amount: '10800' }, new Date());
      expect(retry.utr).toBe('RETRYUTR0003');
    });
  });
  it('checker can return a sheet: advances go back to approved and can be re-batched; diesel-only groups are recorded without cash or UTR', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const x = await approved(db, a);
      const b1 = await createBatch(db, a.finch, { sheetDate: '2027-01-30', advanceIds: [x.id] });
      await expectAppError(verifyBatch(db, a.casey, b1.id, 'return'), 'validation', 'reason');
      await verifyBatch(db, a.casey, b1.id, 'return', 'Wrong vendor group');
      expect((await db.query('select status from advances where id=$1', [x.id])).rows[0].status).toBe('approved');
      // diesel-only advance: 54.00 L x ₹100 = ₹5,400 = the whole target, so nothing goes to the bank
      const d = await submitDiesel(db, a.hari, { rate_date: '2027-01-20', location: 'Delhi', state: 'Delhi', rate: '100.00' }); await reviewDiesel(db, a.finch, d.id, 'approved');
      const t = await issued(db, a, { trip_date: '2027-01-20', route_id: FIX.route.r2, origin_place_id: FIX.place.ludhiana, destination_place_id: FIX.place.delhi });
      const adv = await saveAdvance(db, a.hari, t.id, { diesel_litres: '54.00', pump_id: FIX.pump.sample });
      expect(adv).toMatchObject({ bank_paise: '0', diesel_paise: '540000', total_paise: '540000' });
      await submitAdvance(db, a.hari, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
      const b2 = await createBatch(db, a.finch, { sheetDate: '2027-01-30', advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b2.id, 'verify');
      const when = new Date();
      await expectAppError(recordPayment(db, a.finch, b2.id, { vendorId: FIX.vendor.roadFleet, utr: 'SHOULDNOTEXIST', paidOn: TODAY_IST }, when), 'validation', 'utr');
      const p = await recordPayment(db, a.finch, b2.id, { vendorId: FIX.vendor.roadFleet, paidOn: TODAY_IST }, when);
      expect(p).toMatchObject({ kind: 'diesel_only', utr: null, amount_paise: '0' });
    });
  });
  it('sheet export is Finance-only, masked and exact; account numbers never reach Operations or Invoicing', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const lrB = (await db.query(`select id from advances where trip_id=$1`, [FIX.trip.lrB])).rows[0];
      const batch = await createBatch(db, a.finch, { sheetDate: '2027-01-30', advanceIds: [lrB.id] });
      await verifyBatch(db, a.casey, batch.id, 'verify');
      const wb = await batchWorkbook(db, a.casey, batch.id);
      const text = (await (await import('jszip')).default.loadAsync(wb)).files;
      const all = (await Promise.all(Object.values(text).filter((f) => !f.dir).map((f) => f.async('string')))).join(' ');
      expect(all).not.toContain('000011110001'); expect(all).toContain('****0001'); expect(all).toContain('5400.00');
      for (const who of [a.ines, a.omar, a.hari]) { await expectAppError(batchWorkbook(db, who, batch.id), 'forbidden'); await expectAppError(getBatch(db, who, batch.id), 'forbidden'); }
    });
  });
});

describe('fixed-vehicle readings', () => {
  const R = (over: any = {}) => ({ vehicleId: FIX.vehicle.vFix, date: '2027-02-04', openingKm: '10300', closingKm: '10450', openingProof: proof('o.pdf'), closingProof: proof('c.pdf'), ...over });
  const now = new Date('2027-02-05T06:00:00Z');
  it('requires both proofs, a fixed vehicle, closing >= opening, no future date; a duplicate is a conflict; a correction keeps history', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      await expectAppError(recordReading(db, a.omar, R({ closingProof: undefined }), now), 'validation', 'closingProof');
      await expectAppError(recordReading(db, a.omar, R({ closingKm: '10299' }), now), 'validation', 'closingKm');
      await expectAppError(recordReading(db, a.omar, R({ date: '2027-03-01' }), now), 'validation', 'date');
      await expectAppError(recordReading(db, a.omar, R({ vehicleId: FIX.vehicle.v1 }), now), 'validation', 'vehicleId');
      await expectAppError(recordReading(db, a.ines, R(), now), 'forbidden');
      const r = await recordReading(db, a.omar, R(), now);
      await expectAppError(recordReading(db, a.omar, R(), now), 'conflict', 'correction');
      await expectAppError(correctReading(db, a.omar, r.id, { openingKm: '10300', closingKm: '10460', openingProof: proof('o.pdf'), closingProof: proof('c.pdf') }, now), 'validation', 'reason');
      const c = await correctReading(db, a.omar, r.id, { openingKm: '10300', closingKm: '10460', reason: 'Typo in closing km', openingProof: proof('o2.pdf'), closingProof: proof('c2.pdf') }, now);
      expect(Number(c.derived_km)).toBe(160);
      const hist = (await listReadings(db, a.hari, { vehicleId: FIX.vehicle.vFix, history: true })).filter((x) => x.reading_date === '2027-02-04');
      expect(hist.map((x) => x.status).sort()).toEqual(['active', 'superseded']); expect(hist.find((x) => x.status === 'active')!.supersedes_id).toBe(r.id);
    });
  });
  it('proofs are private: out-of-scope roles cannot download them', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const r = (await listReadings(db, a.hari, { vehicleId: FIX.vehicle.vFix }))[0];
      expect((await readAttachment(db, a.hari, r.opening_proof_id)).bytes.length).toBeGreaterThan(0);
      for (const who of [a.ines, a.rohan]) await expectAppError(readAttachment(db, who, r.opening_proof_id), 'forbidden');
      await expectAppError(listReadings(db, a.ines), 'forbidden');
    });
  });
});

describe('visibility and scope', () => {
  it('Invoicing scoped to Client B cannot see BuildCo trips by list, search or object; financials are hidden from operations roles', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      const ids = (await listTrips(db, a.rohan, {})).rows.map((r) => r.id);
      expect(ids).toEqual([FIX.trip.clientB]);
      await expectAppError(getTrip(db, a.rohan, FIX.trip.lrA), 'not_found');
      expect((await listTrips(db, a.rohan, { q: 'HARD-2027-001' })).total).toBe(0);
      const ops = (await getTrip(db, a.omar, FIX.trip.lrA)).trip; expect(ops.financialsHidden).toBe(true); expect(JSON.stringify(ops)).not.toContain('1250000');
      expect((await getTrip(db, a.omar, FIX.trip.lrA)).advance).toBeNull();
      const north = (await listTrips(db, a.north, {})).rows.map((r) => r.id); expect(north).toEqual(expect.arrayContaining([FIX.trip.lrA, FIX.trip.lrB])); expect(north).not.toContain(FIX.trip.clientB);
      expect((await listTrips(db, a.south, {})).total).toBe(0);
    });
  });
  it('list filters: search by LR/vehicle/client, stage, sort', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
      expect((await listTrips(db, a.hari, { q: 'DL01AB0001' })).total).toBeGreaterThanOrEqual(3);
      expect((await listTrips(db, a.hari, { q: 'client b' })).rows.map((r) => r.id)).toEqual([FIX.trip.clientB]);
      expect((await listTrips(db, a.hari, { stage: 'issued', sort: 'lr' })).rows[0].lr_no).toBe('TD-000003');
      expect((await listTrips(db, a.hari, { stage: 'requisition' })).total).toBe(0);
    });
  });
});
