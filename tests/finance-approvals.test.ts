import { describe, expect, it } from 'vitest';
import type { Actor } from '../src/lib/access';
import { linkExistingUtr, saveAdvance, submitAdvance, financeDecide, setAdvancePayee } from '../src/lib/advances';
import { verifyVendorGst, recordOnboardingAdvance, decideOnboardingAdvance } from '../src/lib/settlements';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip, closeTrip } from '../src/lib/trips';
import { FIX, as, expectAppError } from './helpers';
import { actors, settings } from './settlement-helpers';

const NONE = '00000000-0000-4000-8000-000000000000';
const executive = (a: Actor): Actor => ({ ...a, role: 'finance_executive', overrides: {} });

describe('the Finance Executive does the work but cannot get past a Finance Head approval', () => {
  it('cannot verify vendor GST (which releases the payment) or link a UTR around the payment sheet', () => as(FIX.emp.finch, async (db, a) => {
    await expectAppError(verifyVendorGst(db, executive(a), NONE, {}), 'forbidden');
    await expectAppError(linkExistingUtr(db, executive(a), NONE, {}), 'forbidden');
  }));

  it('cannot change who is paid once the advance is approved', () => as(FIX.emp.asha, async (db) => {
    const { loadActor } = await import('../src/lib/access'); const who = (id: string) => loadActor(db, id);
    const omar = await who(FIX.emp.omar), north = await who(FIX.emp.north), hari = await who(FIX.emp.hari), finch = await who(FIX.emp.finch);
    await settings(db, await actors(db)); // the fixture limit of 6,000 would send this 7,000 advance to the manager
    const t = await saveRequisition(db, omar, { client_id: FIX.client.buildco, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, trip_date: '2027-01-29', consignee: 'Site', transit_days: '2', tonnes: '10', goods: [{ description: 'Cement', net_kg: '10000', gross_kg: '10200' }], extra: { goods_invoice_number: 'I-1', goods_invoice_date: '2027-01-28', eway_bill: '123456789012', container_number: 'C', seal_number: 'S', gate_in: '2027-01-29T09:00', gate_out: '2027-01-29T11:00' } } as any);
    await submitRequisition(db, omar, t.id); await reviewRequisition(db, north, t.id, 'approve'); await submitTrip(db, omar, t.id); await reviewTrip(db, hari, t.id, 'approve');
    const adv = await saveAdvance(db, omar, t.id, { cash_trf: '7000' }); await submitAdvance(db, omar, adv.id); await financeDecide(db, finch, adv.id, 'accept');
    await expectAppError(setAdvancePayee(db, executive(finch), adv.id, FIX.vendor.fixedFleet, 'switch'), 'forbidden');
  }));
});

describe('trip closure and onboarding approval stay with approvers', () => {
  it('an executive can record an onboarding advance but not approve it or close a trip', () => as(FIX.emp.finch, async (db, a) => {
    const rec = await recordOnboardingAdvance(db, executive(a), FIX.vendor.roadFleet, '1000', 'ONB-T');
    expect(rec.status).toBe('pending');
    await expectAppError(decideOnboardingAdvance(db, executive(a), rec.id, 'approve'), 'forbidden');
    await expectAppError(closeTrip(db, executive(a), NONE), 'forbidden');
  }));
});
