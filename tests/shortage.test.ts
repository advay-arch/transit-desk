import { describe, expect, it } from 'vitest';
import { recordDelivery, recordPod, reviewPod, clearException } from '../src/lib/delivery';
import { prepareSettlement, approveSettlement, previewSettlement } from '../src/lib/settlements';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, issue, invoiceLr, D_, V } from './settlement-helpers';

describe('shortage at delivery', () => {
  it('asks for a deduction when the vendor F&F is prepared and takes it off what is paid', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await issue(db, a);
      await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-22T10:00', exception_kind: 'shortage', exception_note: '3 bags short' }, D_('2027-01-23'));
      await clearException(db, a.asha, t.id, 'Client accepted');
      await recordPod(db, a.ines, t.id, { reference: 'P', physical_received_date: '2027-01-23' }, D_('2027-01-23'));
      await reviewPod(db, a.ines, t.id, 'accept', '', { acceptedDate: '2027-01-23' }, D_('2027-01-23'));
      await invoiceLr(db, a, t.id, '2027-01-23');
      const before = await previewSettlement(db, a.ines, V.roadFleet, '2027-01');
      const line = before.lines.find((l: any) => l.trip_id === t.id) as any;
      expect(line.shortage).toMatchObject({ note: '3 bags short', paise: null });
      await expectAppError(prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01' }), 'validation', `shortage.${t.id}`);
      const st = await prepareSettlement(db, a.ines, { vendor_id: V.roadFleet, month: '2027-01', shortages: { [t.id]: '450' } });
      expect(BigInt(st.base_payable_paise)).toBeLessThan(BigInt(before.totals.base_payable_paise as string));
      expect(st.recoveries_paise).toBe('45000');
      expect((await approveSettlement(db, a.finch, st.id)).status).toBe('approved');
      expect((await db.query(`select amount_paise::text a from ledger_entries where settlement_id=$1 and entry_type='vendor_recovery'`, [st.id])).rows.map((r) => r.a)).toEqual(['-45000']);
    });
  });
});
