import { describe, expect, it } from 'vitest';
import { commitAny, historyTemplate, listHistoricTrips, previewAny } from '../src/lib/history-import';
import { listLedger } from '../src/lib/ledger';
import { loadActor } from '../src/lib/access';
import { FIX, as, expectAppError } from './helpers';

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));
const TH = ['lr_no', 'trip_date', 'client_name', 'vendor_name', 'vehicle_no', 'from_place', 'to_place', 'tonnes', 'freight_rupees', 'vendor_cost_rupees', 'advance_rupees', 'status', 'legacy_id'];
const OB = ['party_type', 'party_name', 'as_on_date', 'amount_rupees', 'note'];

describe('history import', () => {
  it('templates download as csv and xlsx', async () => {
    for (const k of ['historic_trips', 'opening_balances'] as const) {
      expect((await historyTemplate(k, 'csv')).bytes.toString()).toContain('\n');
      expect((await historyTemplate(k, 'xlsx')).bytes.subarray(0, 2).toString()).toBe('PK');
    }
  });
  it('old trips: preview writes nothing, bad rows block commit, good file commits once and replays safely', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const bad = csv([TH, ['H-1', '2026-03-14', 'Old Client', '', '', '', '', '', '1200.5', '', '', 'paid', ''], ['h-1', '2026-03-15', 'Old Client', '', '', '', '', '0', 'abc', '', '', '', ''], ['H-2', '2099-01-01', '', '', '', '', '', '', '', '', '', '', ''], ['=HYPERLINK("x")', '2026-03-14', 'C', '', '', '', '', '', '', '', '', '', '']]);
      const p = await previewAny(db, a, { master: 'historic_trips', filename: 'bad.csv', bytes: bad });
      expect(p).toMatchObject({ total: 4, valid: 1, errors: 3 });
      expect((await listHistoricTrips(db, a, '')).length).toBe(0);
      await expectAppError(commitAny(db, a, p.batchId), 'conflict');
      expect((await listHistoricTrips(db, a, '')).length).toBe(0);

      const good = csv([TH, ['H-1', '2026-03-14', 'Old Client', 'Old Vendor', 'DL01AB1', 'Delhi', 'Jaipur', '25.5', '48000', '41000.50', '15000', 'delivered', 'A1'], ['H-2', '2026-03-15', 'Old Client', '', '', '', '', '', '', '', '', '', '']]);
      const g = await previewAny(db, a, { master: 'historic_trips', filename: 'good.csv', bytes: good });
      expect(g).toMatchObject({ total: 2, valid: 2, errors: 0 });
      const c = await commitAny(db, a, g.batchId);
      expect(c.status).toBe('committed');
      const rows = await listHistoricTrips(db, a, 'h-1');
      expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ freight_paise: '4800000', vendor_cost_paise: '4100050', tonnes: '25.500' });
      expect((await commitAny(db, a, g.batchId)).replayed).toBe(true);
      expect((await previewAny(db, a, { master: 'historic_trips', filename: 'again.csv', bytes: good })).replayed).toBe(true);
      expect((await listHistoricTrips(db, a, '')).length).toBe(2);
      // a different file with an LR already imported is blocked
      const dup = await previewAny(db, a, { master: 'historic_trips', filename: 'dup.csv', bytes: csv([TH, ['H-2', '2026-03-16', 'X', '', '', '', '', '', '', '', '', '', '']]) });
      expect(dup.errors).toBe(1);
    });
  });
  it('opening balances: Finance posts one ledger entry per party; admin can preview but not commit; no second posting', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const f = csv([OB, ['client', 'BuildCo', '2026-11-30', '125000.00', 'closing'], ['vendor', 'RoadFleet', '2026-11-30', '-500.25', ''], ['client', 'Nobody', '2026-11-30', '10', ''], ['client', 'Client B', '2026-11-30', '0', '']]);
      const p = await previewAny(db, a, { master: 'opening_balances', filename: 'ob.csv', bytes: f });
      expect(p).toMatchObject({ total: 4, valid: 2, errors: 2 });
      const ok = csv([OB, ['client', 'BuildCo', '2026-11-30', '125000.00', 'closing'], ['vendor', 'RoadFleet', '2026-11-30', '-500.25', '']]);
      const g = await previewAny(db, a, { master: 'opening_balances', filename: 'ob2.csv', bytes: ok });
      expect(g.errors).toBe(0);
      await expectAppError(commitAny(db, a, g.batchId), 'forbidden');
      const fin = await loadActor(db, FIX.emp.finch);
      await commitAny(db, fin, g.batchId);
      expect((await listLedger(db, 'client', FIX.client.buildco)).find((e) => e.entry_type === 'balance_adjustment')?.amount).toBe('12500000');
      expect((await listLedger(db, 'vendor', FIX.vendor.roadFleet)).find((e) => e.entry_type === 'balance_adjustment')?.amount).toBe('-50025');
      const again = await previewAny(db, a, { master: 'opening_balances', filename: 'ob3.csv', bytes: csv([OB, ['client', 'BuildCo', '2026-11-30', '5', '']]) });
      expect(again.errors).toBe(1); // already posted
    });
  });
  it('roles without import.history are refused', async () => {
    await as(FIX.emp.omar, async (db, a) => { await expectAppError(previewAny(db, a, { master: 'historic_trips', filename: 'x.csv', bytes: csv([TH]) }), 'forbidden'); });
  });
});
