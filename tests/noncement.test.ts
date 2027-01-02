import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { loadActor } from '../src/lib/access';
import { createRecord } from '../src/lib/masters/service';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, confirmZeroAdvance } from '../src/lib/trips';
import { recordDelivery, recordPod, reviewPod } from '../src/lib/delivery';
import { createInvoice, approveInvoice, updateBill, getInvoice } from '../src/lib/invoices';
import { fillGmiBlanks } from '../src/lib/invoices';
import { gmiDoc, gmiWorkbook, gmiWords } from '../src/lib/gmi';
import { billTotals, gmiBlanks } from '../src/lib/bill';
import { isNonCement } from '../src/lib/business';
import { saveSettings } from '../src/lib/workflow';
import type { Db } from '../src/lib/db';
import { FIX, inOrg, expectAppError } from './helpers';

const D_ = (d: string) => new Date(`${d}T05:00:00Z`);
const actors = async (db: Db) => { const a = (id: string) => loadActor(db, id); const [omar, north, hari, finch, ines, casey, asha] = await Promise.all([FIX.emp.omar, FIX.emp.north, FIX.emp.hari, FIX.emp.finch, FIX.emp.ines, FIX.emp.casey, FIX.emp.asha].map(a)); return { omar, north, hari, finch, ines, casey, asha }; };
/** A non-cement rate of ₹1,24,500 a trip on Delhi → Jaipur, the only rate BuildCo has. */
async function setup(db: Db) {
  const a = await actors(db);
  await db.query(`update rate_lines set status='archived' where client_id=$1`, [FIX.client.buildco]);
  await createRecord(db, a.asha, 'business_type', { name: 'Non Cement' });
  const rate = await createRecord(db, a.asha, 'rate_line', { client_id: FIX.client.buildco, business_type: 'Non Cement', vehicle_type: 'Truck 20ft', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, revenue_paise: '124500' });
  return { a, rate };
}
let n = 0;
const req = (tripDate: string) => ({ hard_lr_ref: `NC-${Date.now()}-${++n}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: tripDate, consignee: 'Synthetic Depot', tonnes: '35', transit_days: '4',
  goods: [{ description: 'Egg Free Chocolate', packages: '1444' }], manual_vendor_cost: '1',
  extra: { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'KNP06374', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'C-1', seal_number: 'S-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' } });
const tripDate = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

describe('non-cement trips', () => {
  it('knows a non-cement type', () => {
    expect(['Non Cement', 'non-cement', 'FMCG'].map(isNonCement)).toEqual([true, true, true]);
    expect(['Cement', 'Cement Business', null, ''].map(isNonCement)).toEqual([false, false, false, false]);
  });
  it('a rate needs only its revenue; the manager keys the cost; a cost equal to the revenue or above goes to the Administrator', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const { a, rate } = await setup(db);
      expect(rate).toMatchObject({ business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: tripDate, vendor_payable_paise: null });
      await expectAppError(createRecord(db, a.asha, 'rate_line', { client_id: FIX.client.buildco, business_type: 'Non Cement', vehicle_type: 'Truck 20ft' }), 'validation', 'revenue_paise');

      const t = await saveRequisition(db, a.omar, req(tripDate));
      const sent = await submitRequisition(db, a.omar, t.id);
      expect(sent).toMatchObject({ status: 'requisition_submitted', manual_vendor_cost_paise: null }); // an executive's figure is not carried forward
      await expectAppError(reviewRequisition(db, a.north, t.id, 'approve'), 'validation', 'vendor_cost');
      const ok = await reviewRequisition(db, a.north, t.id, 'approve', '', new Date(), { vendorCost: '124499' }); // just under the revenue: the manager's own
      expect(ok).toMatchObject({ status: 'trip_draft', manual_vendor_cost_paise: '12449900' });

      const u = await saveRequisition(db, a.omar, req(tripDate)); await submitRequisition(db, a.omar, u.id);
      const up = await reviewRequisition(db, a.north, u.id, 'approve', '', new Date(), { vendorCost: '124500', charges: {} });
      expect(up).toMatchObject({ status: 'requisition_submitted', review_level: 'administrator' });
      await expectAppError(reviewRequisition(db, a.north, u.id, 'approve', '', new Date(), { vendorCost: '1' }), 'forbidden');
      await expectAppError(reviewRequisition(db, a.asha, u.id, 'approve', '', new Date(), { vendorCost: '1' }), 'conflict', /closed/); // entered once
      const by = await reviewRequisition(db, a.asha, u.id, 'approve');
      expect(by.status).toBe('trip_draft'); expect(by.cap_exception_by).toBe(FIX.emp.asha); expect(by.review_level).not.toBe('administrator');
      // raised before any LR is issued here, so the POD hold does not get in the way
      const w = await saveRequisition(db, a.omar, req(tripDate)); await submitRequisition(db, a.omar, w.id);
      const r = await saveRequisition(db, a.omar, req(tripDate)); await submitRequisition(db, a.omar, r.id);
      await submitTrip(db, a.omar, u.id);
      expect((await reviewTrip(db, a.hari, u.id, 'approve')).lr_no).toBeTruthy(); // one Administrator decision is enough

      // if nobody has entered them by the final approval, the Head does, once
      await reviewRequisition(db, a.north, w.id, 'approve', '', new Date(), { vendorCost: '100000' });
      await db.query(`update trips set charges = charges - 'split' where id=$1`, [w.id]); await submitTrip(db, a.omar, w.id);
      const issued = await reviewTrip(db, a.hari, w.id, 'approve', { costs: { vendorCost: '90000', charges: { unloading: '500' } } });
      expect(issued.quote.components).toMatchObject({ vendorCost: '9000000', extraCost: { unloading: '50000' } });

      // a return opens them again
      await reviewRequisition(db, a.north, r.id, 'approve', '', new Date(), { vendorCost: '100000' }); await submitTrip(db, a.omar, r.id);
      expect((await reviewTrip(db, a.hari, r.id, 'return', { reason: 'Wrong freight' })).charges.split).toBeUndefined();
    });
  });
});

describe('General Mills invoice', () => {
  it('adds CGST and SGST to the paisa and writes the amount as the client does', () => {
    const t = billTotals(41789800n, '18', 'gmi');
    expect([t.cgst, t.sgst, t.gross]).toEqual([3761082n, 3761082n, 49311964n]);
    expect(gmiWords(t.gross)).toBe('Rupees Four Lac Ninety Three Thousand One Hundred And Nineteen Rupees And Sixty Four Paise Only.');
  });
  it('fills the sheet from the trip, waits for bank details and exports it', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const { a } = await setup(db);
      await db.query(`update clients set bill_format=null, site_code='SITE-9' where id=$1`, [FIX.client.buildco]);
      const t0 = await saveRequisition(db, a.omar, req(tripDate)); await submitRequisition(db, a.omar, t0.id);
      await reviewRequisition(db, a.north, t0.id, 'approve', '', new Date(), { vendorCost: '100000' }); await submitTrip(db, a.omar, t0.id);
      const t = await reviewTrip(db, a.hari, t0.id, 'approve');
      const day = (n: number) => new Date(Date.now() + n * 86400e3).toISOString().slice(0, 10);
      await recordDelivery(db, a.ines, t.id, { delivered_at: `${day(1)}T10:00` }, D_(day(2)));
      await recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: day(2) }, D_(day(2)));
      await confirmZeroAdvance(db, a.finch, t.id, 'No advance on this synthetic LR');
      await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: day(2) }, D_(day(2)));
      // the client's usual layout is the standard one; the preparer picks General Mills for this invoice
      const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: day(3), trip_ids: [t.id], format: 'gmi' }, D_(day(3)));
      expect(inv.bill_format).toBe('gmi');
      const line = (await getInvoice(db, a.casey, inv.id)).lrs[0];
      expect(line.bill).toMatchObject({ lr_date: tripDate, from: 'Delhi', to: 'Jaipur', goods: 'Egg Free Chocolate', party_invoice_no: 'KNP06374', unloading_date: day(1), packages: '1444', weight: '35', rate_paise: '12450000' });
      await updateBill(db, a.ines, inv.id, { [line.id]: { arriving_date: day(1), goods: 'Chocolate' } });
      await saveSettings(db, a.asha, 'letterhead', { company_name: 'Synthetic Carriers', address: '1 Test Street', gstin: '27AAFHV3053B1ZD', sac: '996519' });
      await expectAppError(approveInvoice(db, a.casey, inv.id, D_(day(3))), 'conflict'); // no bank details yet
      await saveSettings(db, a.asha, 'letterhead', { company_name: 'Synthetic Carriers', address: '1 Test Street', gstin: '27AAFHV3053B1ZD', pan: 'AAFHV3053B', sac: '996519', bank_account_name: 'Synthetic Carriers', bank_name: 'Test Bank', bank_account_no: '000111222333', bank_ifsc: 'TEST0000001', bank_branch: 'Test Road' });
      await db.query(`update workflow_setting_revisions set effective_from = now() - interval '1 minute' where setting_group='letterhead'`);
      await expectAppError(approveInvoice(db, a.casey, inv.id, D_(day(3))), 'conflict'); // boxes on the sheet are still empty
      await db.query(`update clients set site_code=null where id=$1`, [FIX.client.buildco]);
      const blanksNow = async () => { const d = await gmiDoc(db, await getInvoice(db, a.asha, inv.id)); return gmiBlanks(d.letterhead, d.client, d.lines.map((l) => ({ id: l.id, lr_no: l.lr_no, bill: l }))); };
      const missing = await blanksNow();
      expect(missing.map((x) => x.name)).toContain('client.site_code');
      await expectAppError(fillGmiBlanks(db, a.casey, inv.id, { 'company.phone': '9000000000' }), 'forbidden'); // company details are the Administrator's
      const sample: Record<string, string> = { 'company.phone': '9000000000', 'company.email': 'bills@example.test', 'client.gstin': '07AAAAB0001C1Z5', 'client.address': '2 Test Road', 'client.site_code': 'SITE-9' };
      await fillGmiBlanks(db, a.asha, inv.id, Object.fromEntries(missing.map((x) => [x.name, sample[x.name] ?? (x.date ? day(1) : '1')])));
      expect(await blanksNow()).toEqual([]);
      await updateBill(db, a.ines, inv.id, { [line.id]: { party_invoice_no: '' } }); // may not apply: prints a dash and does not block approval
      expect(await blanksNow()).toEqual([{ name: `line.${line.id}.party_invoice_no`, label: expect.any(String), optional: true }]);
      await db.query(`update workflow_setting_revisions set effective_from = now() - interval '1 minute' where setting_group='letterhead'`);
      await approveInvoice(db, a.casey, inv.id, D_(day(3)));
      const doc = await gmiDoc(db, await getInvoice(db, a.casey, inv.id));
      expect(doc.client.site_code).toBe('SITE-9'); expect(doc.letterhead.bank_ifsc).toBe('TEST0000001');
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await gmiWorkbook(doc)) as never);
      const ws = wb.worksheets[0];
      expect(['B17', 'F17', 'Q17'].map((c) => ws.getCell(c).value)).toEqual(['LR No', 'Vehicle No', 'Amount']);
      expect([ws.getCell('G18').value, ws.getCell('M18').value, ws.getCell('N18').value]).toEqual(['Chocolate', 35, 124500]);
    });
  });
});
