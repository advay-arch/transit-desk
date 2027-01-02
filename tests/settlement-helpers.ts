// Shared synthetic fixtures for the vendor settlement and Phase 4B tests.
import { loadActor } from '../src/lib/access';
import type { Db } from '../src/lib/db';
import { saveSettings } from '../src/lib/workflow';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, confirmZeroAdvance } from '../src/lib/trips';
import { createInvoice, approveInvoice } from '../src/lib/invoices';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment, setAdvancePayee } from '../src/lib/advances';
import { recordDelivery, recordPod, reviewPod } from '../src/lib/delivery';
import { prepareSettlement } from '../src/lib/settlements';
import { FIX } from './helpers';

export const E = FIX.emp; export const V = FIX.vendor; export const D_ = (d: string, t = '05:00') => new Date(`${d}T${t}:00Z`);
export const TODAY = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
export const EXTRA = { consignee_address: '9 Synthetic Site Rd', goods_invoice_number: 'INV-1', goods_invoice_date: '2027-01-20', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' };
let n = 0;
export async function actors(db: Db) { const a = (id: string) => loadActor(db, id); return { omar: await a(E.omar), north: await a(E.north), hari: await a(E.hari), finch: await a(E.finch), casey: await a(E.casey), asha: await a(E.asha), ines: await a(E.ines), rohan: await a(E.rohan) }; }
export type A = Awaited<ReturnType<typeof actors>>;
export const settings = (db: Db, a: A, gst = '18') => saveSettings(db, a.asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', trip_limit: '10000', pump_rate_gate: 'off', vendor_gst_pct: gst, settlement_due_days: '7' });
export async function issue(db: Db, a: A, tripDate = '2027-01-20') {
  const t = await saveRequisition(db, a.omar, { hard_lr_ref: `ST-${Date.now()}-${++n}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: tripDate, consignee: 'BuildCo Site', tonnes: '10', transit_days: '2', extra: EXTRA });
  await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id); return reviewTrip(db, a.hari, t.id, 'approve');
}
/** Pays a bank advance of ₹7,000 with a UTR, then records delivery and POD (accepted on `acc`). */
export async function advanced(db: Db, a: A, tag: string, o: { payee?: string } = {}) {
  const t = await issue(db, a); const adv = await saveAdvance(db, a.hari, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.hari, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
  if (o.payee) await setAdvancePayee(db, a.finch, adv.id, o.payee, 'Beneficiary chosen by Finance');
  const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b.id, 'verify');
  await recordPayment(db, a.finch, b.id, { vendorId: o.payee ?? V.roadFleet, utr: `STLUTR${tag}`, paidOn: TODAY, amount: '7000' });
  return t;
}
/** Delivery and an accepted POD, then (unless `invoice` is false) an approved, ledger-posted client invoice: vendor F&F needs both. A trip with no advance is first confirmed as needing none. */
export async function pod(db: Db, a: A, tripId: string, del: string, rec: string, acc = rec, invoice = true) {
  await recordDelivery(db, a.ines, tripId, { delivered_at: `${del}T10:00` }, D_(rec));
  await recordPod(db, a.ines, tripId, { reference: 'P', physical_received_date: rec }, D_(rec));
  const out = await reviewPod(db, a.ines, tripId, 'accept', '', { acceptedDate: acc }, D_(acc));
  if (invoice) await invoiceLr(db, a, tripId, acc);
  return out;
}
export async function invoiceLr(db: Db, a: A, tripId: string, date: string) {
  if (!(await db.query('select 1 from advances where trip_id=$1', [tripId])).rowCount) await confirmZeroAdvance(db, a.finch, tripId, 'No advance on this synthetic LR');
  const inv = await createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: date, trip_ids: [tripId] }, D_(date));
  return approveInvoice(db, a.casey, inv.id, D_(date));
}
export const prep = (db: Db, a: A, month = '2027-01', extra: Record<string, string> = {}) => prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month, ...extra }, D_('2027-02-01'));

