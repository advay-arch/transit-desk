// What each role is asked for and shown: the order of the Records tabs, PAN, diesel, charges, and work that was turned down.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { advanceContext, financeDecide, saveAdvance, submitAdvance } from '../src/lib/advances';
import { proposeAdjustment } from '../src/lib/adjustments';
import { againFrom } from '../src/lib/again';
import { MASTERS } from '../src/lib/masters/registry';
import { createRecord, getRecord, listRecords, updateRecord } from '../src/lib/masters/service';
import { gstHistory } from '../src/lib/masters/vendor';
import { listAttachments, readAttachment, saveAttachment } from '../src/lib/files';
import { reviewDiesel, submitDiesel } from '../src/lib/fuel';
import { nextTabs, RECORD_TABS } from '../src/lib/record-tabs';
import { getTrip, reviewRequisition, saveRequisition, submitRequisition, tripBlockers } from '../src/lib/trips';
import { runsOnDiesel } from '../src/lib/business';
import { effectiveSettings, saveSettings } from '../src/lib/workflow';
import { FIX, expectAppError, inOrg } from './helpers';
import { actors, settings, issue, EXTRA, type A } from './settlement-helpers';

const org = (fn: (db: Db, a: A) => Promise<void>) => () => inOrg(FIX.orgA, async (db) => { const a = await actors(db); await settings(db, a); await fn(db, a); });
const trip = (ref: string, over: object = {}) => ({ hard_lr_ref: ref, client_id: FIX.client.buildco, vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', transit_days: '2', consignee: 'Site', tonnes: '10', vehicle_busy_reason: 'Test', extra: EXTRA, ...over });
const PDF = Buffer.from('%PDF-1.4\n%%EOF');

describe('records', () => {
  it('run Client to Import Data, and saving one leads to the next the person can add to', org(async (db, a) => {
    expect(RECORD_TABS.map((t) => t.label)).toEqual(['Client', 'Business Type', 'Vehicle Type', 'Driver', 'Vehicle', 'Vendor', 'Diesel', 'Place', 'Import Data']);
    for (const [from, to] of [['client', 'Business Type'], ['rate_line', 'Business Type'], ['business_type', 'Vehicle Type'], ['truck_type', 'Driver'], ['driver', 'Vehicle'], ['vehicle', 'Vendor'], ['place', 'Import Data']]) expect(nextTabs(a.asha, from)[0].label).toBe(to);
  }));
  it('a rate needs its business type, vehicle type and contract copy', org(async (db, a) => {
    await expectAppError(createRecord(db, a.asha, 'rate_line', { client_id: FIX.client.buildco, business_type: 'Cement', revenue_paise: '1' }), 'validation', 'vehicle_type');
    await expectAppError(createRecord(db, a.asha, 'rate_line', { client_id: FIX.client.buildco, vehicle_type: 'Truck 20ft', revenue_paise: '1' }), 'validation', 'business_type');
    expect(MASTERS.rate_line.fields.find((f) => f.attach)?.attach).toMatchObject({ kind: 'contract', required: true });
  }));
  it('Operations never receives a vendor PAN: not in the record, the list, the search or the file', org(async (db, a) => {
    const v = await createRecord(db, a.ines, 'vendor', { name: 'Pan Hidden Ltd', gst_registered: 'false', pan: 'ABCDE1234F' });
    const f = await saveAttachment(db, a.ines, { ownerType: 'vendor', ownerId: v.id, kind: 'kyc_pan', filename: 'pan.pdf', bytes: PDF });
    for (const who of [a.omar, a.north, a.hari]) {
      expect(JSON.stringify([await getRecord(db, who, 'vendor', v.id), await listRecords(db, who, 'vendor', { q: 'Pan Hidden' }), await listAttachments(db, who, 'vendor', v.id)])).not.toMatch(/ABCDE1234F|pan\.pdf/);
      expect((await listRecords(db, who, 'vendor', { q: 'ABCDE1234F' })).total).toBe(0);
      await expect(readAttachment(db, who, f.id)).rejects.toThrow();
    }
    expect((await getRecord(db, a.finch, 'vendor', v.id)).pan).toBe('ABCDE1234F');
  }));
  it('nor the GSTIN, which has the PAN inside it: not the record, the history or the certificate, and Operations cannot enter or change one', org(async (db, a) => {
    const id = FIX.vendor.roadFleet; const { gstin } = await getRecord(db, a.finch, 'vendor', id); expect(gstin).toBeTruthy();
    const f = await saveAttachment(db, a.ines, { ownerType: 'vendor', ownerId: id, kind: 'kyc_gst', filename: 'gst.pdf', bytes: PDF });
    for (const who of [a.omar, a.north, a.hari]) {
      expect(JSON.stringify([await getRecord(db, who, 'vendor', id), await listRecords(db, who, 'vendor'), await listAttachments(db, who, 'vendor', id), await gstHistory(db, who, id)])).not.toMatch(new RegExp(`${gstin}|gst\\.pdf`));
      await expect(readAttachment(db, who, f.id)).rejects.toThrow();
      await expect(saveAttachment(db, who, { ownerType: 'vendor', ownerId: id, kind: 'kyc_gst', filename: 'x.pdf', bytes: PDF })).rejects.toThrow();
    }
    const ops = { ...a.hari, overrides: { 'vendor.add': true, 'vendor.write': true } }; // even when given the vendor switches
    await expectAppError(createRecord(db, ops, 'vendor', { name: 'Ops Gst', gst_registered: 'true', gstin, gst_registration_date: '2020-01-01' }), 'validation', 'gstin');
    await expectAppError(updateRecord(db, ops, 'vendor', id, { gst_registered: 'false' }), 'validation', 'gst_registered');
    expect((await createRecord(db, ops, 'vendor', { name: 'Ops Plain Ltd' })).gst_registered).toBe(false);
    await updateRecord(db, ops, 'vendor', id, { trade_name: 'Renamed Traders' }); // an ordinary change leaves the tax details alone
    expect(await getRecord(db, a.finch, 'vendor', id)).toMatchObject({ trade_name: 'Renamed Traders', gstin, gst_registered: true });
  }));
  it('Invoicing reads what a vendor is paid but never enters it: not on a rate, a revision or a charge after delivery', org(async (db, a) => {
    const rate = { client_id: FIX.client.buildco, business_type: 'Cement', vehicle_type: 'Truck 20ft', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, applicable_from: '2027-03-01', revenue_paise: '9000' };
    await expectAppError(createRecord(db, a.ines, 'rate_line', { ...rate, vendor_payable_paise: '7000' }), 'validation', 'vendor_payable_paise');
    expect((await createRecord(db, a.ines, 'rate_line', rate)).vendor_payable_paise).toBeNull();
    const old = await getRecord(db, a.ines, 'rate_line', FIX.rate.r1a); expect(old.vendor_payable_paise).toBe('1000000');
    await expectAppError(updateRecord(db, a.ines, 'rate_line', FIX.rate.r1a, { vendor_payable_paise: '9999' }), 'validation', 'vendor_payable_paise');
    expect((await createRecord(db, a.ines, 'rate_line', { ...rate, line_ref: 'REV-1' }, { supersedes: FIX.rate.r1a })).vendor_payable_paise).toBe('1000000');
    const charge = { category: 'detention', client_effect: 'none', vendor_effect: 'charge', vendor_amount: '300', reason: 'Wait' };
    await expectAppError(proposeAdjustment(db, a.ines, FIX.trip.lrA, charge), 'validation', 'vendor_effect');
    for (const who of [a.north, a.hari]) expect((await proposeAdjustment(db, who, FIX.trip.lrA, charge)).status).toBe('proposed');
    expect((await proposeAdjustment(db, a.ines, FIX.trip.lrA, { category: 'detention', client_effect: 'charge', client_amount: '500', vendor_effect: 'none', reason: 'Wait' })).status).toBe('proposed');
  }));
});

describe('the requisition', () => {
  it('goes through without a consignee GSTIN, even for a client that had it ticked; a wrong one is still refused', org(async (db, a) => {
    await db.query(`update clients set mandatory_fields = mandatory_fields || '{"consignee_gstin":true}' where id=$1`, [FIX.client.buildco]);
    const t = await saveRequisition(db, a.omar, trip('RR-1')); expect((await submitRequisition(db, a.omar, t.id)).status).toBe('requisition_submitted');
    await expectAppError(saveRequisition(db, a.omar, trip('RR-2', { extra: { ...EXTRA, consignee_gstin: 'NOPE' } })), 'validation', 'extra.consignee_gstin');
  }));
  it('the missing pump rate stops a cement trip, never a non-cement one, and a non-cement trip takes no diesel', org(async (db, a) => {
    await saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', pump_rate_gate: 'all' });
    await expectAppError(saveRequisition(db, a.omar, trip('RR-3')), 'conflict', /pump rates/);
    await db.query(`update rate_lines set status='archived' where client_id=$1`, [FIX.client.buildco]);
    await createRecord(db, a.asha, 'business_type', { name: 'FMCG' });
    await createRecord(db, a.asha, 'rate_line', { client_id: FIX.client.buildco, business_type: 'FMCG', vehicle_type: 'Truck 20ft', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, revenue_paise: '50000' });
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); // a non-cement rate starts today
    const t = await saveRequisition(db, a.omar, trip('RR-4', { trip_date: today })); await submitRequisition(db, a.omar, t.id);
    await expectAppError(reviewRequisition(db, a.north, t.id, 'approve', '', new Date(), { vendorCost: '40000', charges: {}, dieselLitres: '10', pumpId: FIX.pump.sample }), 'validation', 'diesel_litres');
    expect((await reviewRequisition(db, a.north, t.id, 'approve', '', new Date(), { vendorCost: '40000', charges: {} })).status).toBe('trip_draft');
  }));
  it('the Administrator picks which business types run on diesel, and the diesel rule follows that choice', org(async (db, a) => {
    const rule = (diesel_types: string[] | undefined, gate = 'all') => saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', pump_rate_gate: gate, diesel_types });
    const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
    await db.query(`update rate_lines set status='archived' where client_id=$1`, [FIX.client.buildco]);
    await createRecord(db, a.asha, 'business_type', { name: 'FMCG' });
    await createRecord(db, a.asha, 'rate_line', { client_id: FIX.client.buildco, business_type: 'FMCG', vehicle_type: 'Truck 20ft', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, revenue_paise: '50000' });
    await rule(['FMCG']); await expectAppError(saveRequisition(db, a.omar, trip('RR-20', { trip_date: today })), 'conflict', /pump rates/); // ticked: waits
    await rule(['FMCG'], 'off'); const on = await saveRequisition(db, a.omar, trip('RR-21', { trip_date: today })); // ticked, rule off: no wait, diesel still offered
    expect((await tripBlockers(db, a.north, on.id)).quote).toMatchObject({ noDiesel: false, nonCement: true });
    await rule(['Cement']); const off = await saveRequisition(db, a.omar, trip('RR-22', { trip_date: today })); // not ticked: no wait, no diesel
    expect((await tripBlockers(db, a.north, off.id)).quote?.noDiesel).toBe(true);
    await rule([]); expect((await effectiveSettings(db)).advance_policy.diesel_types).toEqual([]); // none ticked is a choice, not "not set"
    await rule(undefined); expect((await effectiveSettings(db)).advance_policy.diesel_types).toBeNull();
    expect([runsOnDiesel('Cement', null), runsOnDiesel('FMCG', null), runsOnDiesel('fmcg', ['FMCG']), runsOnDiesel(null, [])]).toEqual([true, false, true, null]);
  }));
  it('keeps what the manager entered when the executive corrects a returned one, without showing it', org(async (db, a) => {
    const t = await saveRequisition(db, a.omar, trip('RR-5')); await submitRequisition(db, a.omar, t.id);
    await db.query(`update trips set manual_vendor_cost_paise=777700, charges='{"loading":"55500"}' where id=$1`, [t.id]); await reviewRequisition(db, a.north, t.id, 'return', 'Wrong site');
    await saveRequisition(db, a.omar, trip('RR-5', { consignee: 'Right site', manual_vendor_cost: '1', charges: { loading: '1' } }), { id: t.id });
    expect((await db.query('select manual_vendor_cost_paise::text c, charges from trips where id=$1', [t.id])).rows[0]).toEqual({ c: '777700', charges: { loading: '55500' } });
    for (const who of [a.omar, a.ines]) expect(JSON.stringify((await getTrip(db, who, t.id)).trip)).not.toMatch(/777700|55500/);
  }));
  it('the advance, which is worked out from the cost, is closed to Executives and Invoicing', org(async (db, a) => {
    const t = await issue(db, a); for (const who of [a.omar, a.ines]) expect(await advanceContext(db, who, t.id)).toBeNull();
    expect((await advanceContext(db, a.north, t.id))?.target).toBeTruthy();
  }));
  it('a returned advance is revised and sent again by the manager, who then cannot approve it', org(async (db, a) => {
    const t = await issue(db, a); const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id);
    await financeDecide(db, a.finch, adv.id, 'return', 'Wrong beneficiary'); await db.query('update advances set requested_by=$2 where id=$1', [adv.id, a.omar.employeeId]); // as when it was raised from the cost break-up
    await saveAdvance(db, a.north, t.id, { cash_trf: '7000' });
    expect(await submitAdvance(db, a.north, adv.id)).toMatchObject({ status: 'finance_review', requested_by: a.north.employeeId });
    await expectAppError(submitAdvance(db, a.omar, adv.id), 'forbidden');
  }));
});

describe('work that was turned down', () => {
  it('opens again for the person who entered it, filled in and with the reason, and for nobody else', org(async (db, a) => {
    const d = await submitDiesel(db, a.hari, { rate_date: '2027-01-02', location: 'Jaipur', state: 'Rajasthan', rate: '91.10' }); await reviewDiesel(db, a.finch, d.id, 'rejected', 'Wrong city');
    expect(await againFrom(db, a.hari, `diesel:${d.id}`)).toMatchObject({ why: 'Wrong city', values: { rate: '91.10', city: 'Rajasthan|Jaipur' } });
    expect(await againFrom(db, a.omar, `diesel:${d.id}`)).toBeNull(); expect(await againFrom(db, a.hari, `diesel:${d.id}' or 1=1`)).toBeNull();
  }));
  it('a vendor whose KYC was rejected can be corrected by whoever added it', org(async (db, a) => {
    const v = await createRecord(db, a.ines, 'vendor', { name: 'Turned Down Ltd', gst_registered: 'false' });
    await db.query(`update vendors set kyc_status='rejected', kyc_note='Unclear' where id=$1`, [v.id]);
    expect((await updateRecord(db, a.ines, 'vendor', v.id, { contact_person: 'New Contact' })).contact_person).toBe('New Contact');
  }));
});
