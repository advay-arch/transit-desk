import { describe, expect, it } from 'vitest';
import { saveAdvance, submitAdvance, financeDecide, createBatch, verifyBatch, recordPayment } from '../src/lib/advances';
import { previewSettlement } from '../src/lib/settlements';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, issue, pod, V, TODAY } from './settlement-helpers';

describe('advance paid below the calculated amount', () => {
  for (const how of ['discount', 'later'] as const) it(`asks what the difference is and treats it as ${how}`, async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a); const adv = await saveAdvance(db, a.omar, t.id, { cash_trf: '7000' }); await submitAdvance(db, a.omar, adv.id); await financeDecide(db, a.finch, adv.id, 'accept');
      const b = await createBatch(db, a.finch, { sheetDate: TODAY, advanceIds: [adv.id] }); await verifyBatch(db, a.casey, b.id, 'verify');
      const pay = (amount: string, shortTreatment?: string) => recordPayment(db, a.finch, b.id, { vendorId: V.roadFleet, utr: `SHORTUTR${how.toUpperCase()}`, paidOn: TODAY, amount, shortTreatment });
      await expectAppError(pay('7000.01'), 'validation', 'amount');
      await expectAppError(pay('6500'), 'validation', 'short_treatment');
      expect((await pay('6500', how)).short_paise).toBe('50000');
      await pod(db, a, t.id, '2027-01-22', '2027-01-23');
      const line = (await previewSettlement(db, a.ines, V.roadFleet, '2027-01')).lines.find((l: any) => l.trip_id === t.id) as any;
      expect(line.advance_bank_paise).toBe('650000');
      expect(line.recoveries_paise).toBe(how === 'discount' ? '50000' : '0');
    });
  });
});
