import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { loadActor } from '../src/lib/access';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, confirmZeroAdvance } from '../src/lib/trips';
import { recordDelivery, recordPod, reviewPod } from '../src/lib/delivery';
import { createInvoice, approveInvoice, updateBill, getInvoice, invoiceBalance } from '../src/lib/invoices';
import { billDoc, billWorkbook } from '../src/lib/bill-doc';
import { saveSettings } from '../src/lib/workflow';
import { FIX, inOrg, expectAppError } from './helpers';

const D_ = (d: string) => new Date(`${d}T05:00:00Z`);

describe('a client billed on its own freight-bill format', () => {
  it('numbers in the client series, bills the delivered quantity, waits for company details and exports the sheet', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = async (id: string) => loadActor(db, id);
      const [omar, north, hari, finch, ines, casey] = await Promise.all([a(FIX.emp.omar), a(FIX.emp.north), a(FIX.emp.hari), a(FIX.emp.finch), a(FIX.emp.ines), a(FIX.emp.casey)]);
      await db.query(`update clients set bill_format='jsw_cement', bill_prefix='JSW', bill_start=264, vendor_code='10064069' where id=$1`, [FIX.client.buildco]);
      await db.query(`update rate_lines set billing_basis='per_tonne', customer_rate_paise=500000 where client_id=$1`, [FIX.client.buildco]);
      const t0 = await saveRequisition(db, omar, { transit_days: '2', hard_lr_ref: `BILL-${Date.now()}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'BuildCo Site', tonnes: '10', extra: { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00', shipment_ref: 'SH-7' } });
      await submitRequisition(db, omar, t0.id); await reviewRequisition(db, north, t0.id, 'approve'); await submitTrip(db, omar, t0.id); const t = await reviewTrip(db, hari, t0.id, 'approve');
      await recordDelivery(db, ines, t.id, { delivered_at: '2027-01-21T10:00' }, D_('2027-01-22'));
      await recordPod(db, ines, t.id, { reference: 'P', physical_received_date: '2027-01-22' }, D_('2027-01-22'));
      await confirmZeroAdvance(db, finch, t.id, 'No advance on this synthetic LR');
      await reviewPod(db, ines, t.id, 'accept', '', { acceptedDate: '2027-01-22' }, D_('2027-01-22'));

      const inv = await createInvoice(db, ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [t.id] }, D_('2027-02-10'));
      expect(inv.bill_format).toBe('jsw_cement');
      const line = (await getInvoice(db, casey, inv.id)).lrs[0];
      expect(line.bill).toMatchObject({ consignor_invoice_no: 'INV-1', shipment_no: 'SH-7', loaded: '10.000', delivered: '10.000', destination: 'Jaipur' });
      const full = BigInt(line.base_paise);
      await expectAppError(updateBill(db, casey, inv.id, { [line.id]: { delivered: '9' } }), 'forbidden'); // the approver cannot change and then approve
      await expectAppError(updateBill(db, ines, inv.id, { [line.id]: { delivered: '11' } }), 'validation', `${line.id}.delivered`);
      await updateBill(db, ines, inv.id, { [line.id]: { delivered: '9', sales_document: 'SD-1' } });
      const after = (await getInvoice(db, casey, inv.id));
      const rate = BigInt(after.lrs[0].bill.rate_paise);
      expect(rate).toBe(500000n);
      expect(BigInt(after.lrs[0].base_paise)).toBe(full - rate);
      expect(BigInt(after.invoice.gross_paise) % 100n).toBe(0n);

      // a per-trip contract price stays whole however much was delivered
      await db.query(`update rate_lines set billing_basis='per_trip' where client_id=$1`, [FIX.client.buildco]);
      await updateBill(db, ines, inv.id, { [line.id]: { delivered: '9' } });
      expect((await getInvoice(db, casey, inv.id)).lrs[0]).toMatchObject({ base_paise: String(full), bill: { rate_paise: '500000' } });
      await db.query(`update rate_lines set billing_basis='per_tonne' where client_id=$1`, [FIX.client.buildco]);
      await updateBill(db, ines, inv.id, { [line.id]: { delivered: '9' } });
      await expectAppError(approveInvoice(db, casey, inv.id, D_('2027-02-10')), 'conflict'); // no company details yet
      await saveSettings(db, await a(FIX.emp.asha), 'letterhead', { company_name: 'Synthetic Carriers', address: '1 Test Street\nPune', gstin: '27AAFHV3053B1ZD', sac: 'TPT 00996791' });
      const ok = await approveInvoice(db, casey, inv.id, D_('2027-02-10'));
      expect(ok.invoice_no).toBe('JSW/0264/26-27');
      expect((await invoiceBalance(db, inv.id)).outstanding).toBe(BigInt(after.invoice.gross_paise));

      const doc = await billDoc(db, await getInvoice(db, casey, inv.id));
      expect(doc.totals.gross).toBe(BigInt(after.invoice.gross_paise));
      const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await billWorkbook(doc)) as never);
      const ws = wb.worksheets[0];
      expect(ws.getCell('B5').value).toBe('BILL NO: JSW/0264/26-27');
      expect([ws.getCell('C16').value, ws.getCell('G16').value, ws.getCell('N16').value]).toEqual(['INV-1', 'SH-7', 9]);
    });
  });
});
