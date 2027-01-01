// The handovers of the main flow: nothing may sit with nobody between requisition and closure.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { updateEmployee } from '../src/lib/employees';
import { loadActor } from '../src/lib/access';
import { approvalQueues } from '../src/lib/approvals';
import { closeTrip, escalateReview, getTrip, reviewRequisition, reviewTrip, saveRequisition, submitRequisition, submitTrip } from '../src/lib/trips';
import { approveSettlement, prepareSettlement, previewSettlement, recordBasePayment, recordGstPayment, verifyVendorGst } from '../src/lib/settlements';
import { proposeAdjustment } from '../src/lib/adjustments';
import { getDelivery, recordDelivery } from '../src/lib/delivery';
import { queueRows } from '../src/lib/reports';
import { FIX, expectAppError, inOrg } from './helpers';
import { actors, settings, advanced, pod, prep, EXTRA, D_, V, type A } from './settlement-helpers';

const org = (fn: (db: Db, a: A) => Promise<void>) => () => inOrg(FIX.orgA, async (db) => { const a = await actors(db); await settings(db, a); await fn(db, a); });
const queue = async (db: Db, who: any, key: string) => (await approvalQueues(db, who)).find((q) => q.key === key)?.items ?? [];
const noManagers = async (db: Db, a: A) => { for (const m of (await db.query('select id from employees')).rows) { const x = await loadActor(db, m.id).catch(() => null); if (x?.role === 'operations_manager' && x.status === 'active') await updateEmployee(db, a.asha, m.id, { status: 'inactive', reason: 'Left' }, { accessChange: true }); } };
const draft = async (db: Db, a: A, ref: string) => { const t = await saveRequisition(db, a.omar, { hard_lr_ref: ref, client_id: FIX.client.buildco, vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', transit_days: '2', consignee: 'Site', tonnes: '10', vehicle_busy_reason: 'Test', extra: EXTRA } as any); return submitRequisition(db, a.omar, t.id, D_('2027-01-20')); };

describe('approvals', () => {
  it('a trip the Head returns goes to the manager who approved it, or to the requisitioner when no manager can take it', org(async (db, a) => {
    const x = await draft(db, a, 'MF-1'); await reviewRequisition(db, a.north, x.id, 'approve', undefined, D_('2027-01-20')); await submitTrip(db, a.omar, x.id, D_('2027-01-20'));
    expect(await reviewTrip(db, a.hari, x.id, 'return', { reason: 'Check the cost' })).toMatchObject({ status: 'requisition_submitted', review_level: 'manager', review_manager_id: a.north.employeeId });
    const y = await draft(db, a, 'MF-2'); await reviewRequisition(db, a.north, y.id, 'approve', undefined, D_('2027-01-20')); await submitTrip(db, a.omar, y.id, D_('2027-01-20')); await noManagers(db, a);
    expect((await reviewTrip(db, a.hari, y.id, 'return', { reason: 'Check the cost' })).status).toBe('requisition_returned');
    expect((await queue(db, a.omar, 'trip-returned')).map((i) => i.todo.includes('Correct it') && i.sub)).toContainEqual(expect.stringContaining('Check the cost'));
  }));
  it('names whoever holds an escalated review', org(async (db, a) => {
    const x = await draft(db, a, 'MF-3'); expect((await getTrip(db, a.omar, x.id)).next.role).toBe('Operations Manager');
    await escalateReview(db, a.omar, x.id, 'On leave'); expect((await getTrip(db, a.omar, x.id)).next.role).toBe('Operations Head');
    await escalateReview(db, a.hari, x.id, 'On leave'); expect((await getTrip(db, a.omar, x.id)).next.role).toBe('Administrator');
  }));
});

describe('from the invoice to closure', () => {
  it('tells Billing to prepare the F&F, Finance to approve it, and Finance to close the trip', org(async (db, a) => {
    const t = await advanced(db, a, 'MF4'); const pq = async () => (await queryPod(db, a)).find((r) => r.id === t.id);
    expect(await pq()).toMatchObject({ note: expect.stringMatching(/^Delivery not recorded yet/), href: `/trips/${t.id}?tab=dispatch` });
    await pod(db, a, t.id, '2027-01-22', '2027-01-24');
    const ready = () => queue(db, a.ines, 'money-fnf-ready'); const next = async () => (await getTrip(db, a.finch, t.id)).next.label;
    expect(await ready()).toContainEqual(expect.objectContaining({ href: `/settlements?vendor=${V.roadFleet}&month=2027-01` })); expect(await next()).toBe('Prepare the vendor F&F');
    await proposeAdjustment(db, a.ines, t.id, { category: 'detention', client_effect: 'none', vendor_effect: 'charge', vendor_amount: '100', reason: 'Waited' } as any);
    expect((await previewSettlement(db, a.ines, V.roadFleet, '2027-01')).warnings.join()).toContain(`${t.lr_no} has a vendor charge or recovery still waiting`);
    const s = await prep(db, a); expect((await ready()).filter((i) => i.href.endsWith('2027-01'))).toHaveLength(0); expect(await next()).toBe('Approve the vendor F&F');
    await approveSettlement(db, a.finch, s.id, {}, D_('2027-02-02')); expect(await next()).toBe('Complete vendor settlement');
    const r = (await db.query('select * from vendor_settlements where id=$1', [s.id])).rows[0]; const rs = (p: any) => (Number(p) / 100).toFixed(2); const gstin = (await db.query('select gstin from vendors where id=$1', [V.roadFleet])).rows[0].gstin;
    await recordBasePayment(db, a.finch, s.id, { utr: 'MFBASE00001', paidOn: '2027-02-03', amount: rs(r.base_payable_paise) }, D_('2027-02-03'));
    expect(await queue(db, a.finch, 'trip-close')).toHaveLength(0);
    await verifyVendorGst(db, a.finch, s.id, { vendor_invoice_no: 'MF-V1', vendor_invoice_date: '2027-02-01', vendor_gstin: gstin, gstr2b_period: '2027-02', gst_amount: rs(r.gst_paise) });
    await recordGstPayment(db, a.finch, s.id, { utr: 'MFGST000001', paidOn: '2027-02-21', amount: rs(r.gst_paise) }, D_('2027-02-21'));
    expect((await queue(db, a.finch, 'trip-close')).map((i) => i.title)).toContain(t.lr_no);
    await closeTrip(db, a.finch, t.id); expect((await queue(db, a.finch, 'trip-close')).map((i) => i.title)).not.toContain(t.lr_no); expect(await next()).toBe('Trip closed');
  }));
  it('refuses a vendor F&F for a month that has not started', org(async (db, a) => {
    const t = await advanced(db, a, 'MF6'); await pod(db, a, t.id, '2027-01-22', '2027-02-08'); const ahead = '2099-01'; // late POD
    await db.query('update pod_records set eligible_month=$2 where trip_id=$1', [t.id, ahead]); // far ahead, so the real clock never reaches it
    const q = { vendor_id: V.roadFleet, month: ahead };
    expect(await previewSettlement(db, a.ines, V.roadFleet, ahead)).toMatchObject({ month_ahead: true, lines: [{ trip_id: t.id }] });
    expect((await getTrip(db, a.finch, t.id)).next).toEqual({ label: 'Wait: the vendor F&F opens on 2099-01-01', role: null });
    await expectAppError(prepareSettlement(db, a.ines, q, D_('2098-12-31')), 'conflict', /2099-01 has not started/);
    await expectAppError(prepareSettlement(db, a.asha, q, D_('2098-12-31')), 'conflict', /has not started/); // nobody, the Administrator included
    const s = await prepareSettlement(db, a.ines, q, D_('2099-01-01')); // the first day is enough
    await expectAppError(approveSettlement(db, a.finch, s.id, {}, D_('2098-12-31')), 'conflict', /has not started/);
    await approveSettlement(db, a.finch, s.id, {}, D_('2099-01-01'));
  }));
  it('an LR whose F&F was forfeited can still be closed', org(async (db, a) => {
    const t = await advanced(db, a, 'MF5'); await pod(db, a, t.id, '2027-01-22', '2027-03-20');
    expect((await db.query('select 1 from vendor_forfeitures where trip_id=$1', [t.id])).rowCount).toBe(1);
    const g = await getTrip(db, a.finch, t.id); expect(g.next.label).toBe('Review trip closure'); expect(g.progress).toMatchObject({ forfeited: true, vendorPaid: true });
    expect((await queue(db, a.ines, 'money-fnf-ready')).some((i) => i.href.includes('2027-03'))).toBe(false);
    await closeTrip(db, a.finch, t.id); expect((await getTrip(db, a.omar, t.id)).next.label).toBe('Trip closed');
  }));
});
describe('a delivery problem', () => {
  it('is not offered for clearing to the person who recorded it', org(async (db, a) => {
    const t = await advanced(db, a, 'MF6'); await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-22T10:00', outcome: 'delivered', exception_kind: 'shortage', exception_note: '3 bags short' } as any, D_('2027-01-24'));
    expect((await getDelivery(db, a.ines, t.id)).ownProblem).toBe(true); expect((await getDelivery(db, a.asha, t.id)).ownProblem).toBe(false);
  }));
});
const queryPod = (db: Db, a: A) => queueRows(db, a.ines, 'pod', '2027-01-25');
