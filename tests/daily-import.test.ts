// Daily trip CSV: the executive's sheet becomes ordinary requisition drafts through the same service as the manual form.
import { describe, expect, it } from 'vitest';
import { commitAny, historyTemplate, previewAny, HISTORY } from '../src/lib/history-import';
import { submitRequisition } from '../src/lib/trips';
import { listBatches } from '../src/lib/imports';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings } from './settlement-helpers';

const H = HISTORY.daily_trips.cols.map((c) => c.h);
const row = (o: Record<string, string>) => H.map((h) => o[h] ?? '');
const file = (rows: Record<string, string>[]) => Buffer.from([H, ...rows.map(row)].map((r) => r.join(',')).join('\n'));
const GOOD = (n: string, o: Record<string, string> = {}) => ({ hard_lr_ref: `DLY-${n}-${Date.now()}`, trip_date: '2027-01-20', client_name: 'BuildCo', vehicle_no: 'DL01AB0001', from_place: 'Delhi', to_place: 'Jaipur', consignee: `Site ${n}`, tonnes: '10', category: 'cement', ...o });

describe('daily trip import', () => {
  it('the template lists every column; only people who can create trips may use it', async () => {
    expect((await historyTemplate('daily_trips', 'csv')).bytes.toString().trim().split(',')).toEqual(H);
    expect(H).toEqual(expect.arrayContaining(['hard_lr_ref', 'client_name', 'vehicle_no', 'from_place', 'to_place', 'eway_bill', 'charge_loading']));
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db);
            await expectAppError(previewAny(db, a.finch, { master: 'daily_trips', filename: 'd.csv', bytes: file([GOOD('x')]) }), 'forbidden');
    });
  });
  it('row-level errors and duplicate checks block the file and write nothing', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const before = (await db.query('select count(*)::int n from trips')).rows[0].n;
      const dup = `DUP-${Date.now()}`;
      const bad = file([
        GOOD('1', { hard_lr_ref: dup }), GOOD('2', { hard_lr_ref: dup.toLowerCase(), consignee: 'Other site' }),   // same hard-copy LR twice in the file
        GOOD('3', { hard_lr_ref: FIX.hardLr.lrA }),                                                              // already used by an existing trip
        GOOD('4', { client_name: 'Nobody Ltd', vehicle_no: 'ZZ99', from_place: 'Nope' }),                        // unknown masters
        GOOD('5', { tonnes: '0', trip_date: '2027-13-40', category: 'gravel' }),                                  // bad formats
        GOOD('6', { consignee: '=HYPERLINK("x")' }),                                                             // formula injection
        GOOD('7', { goods_description: 'Bags', goods_gross_kg: '10', goods_net_kg: '20' }),                      // net above gross
      ]);
      const p = await previewAny(db, a.omar, { master: 'daily_trips', filename: 'bad.csv', bytes: bad });
      expect(p).toMatchObject({ total: 7, valid: 1, errors: 6 });
      const msg = (n: number) => p.rows.find((r) => r.rowNo === n)!.errors.join(' | ');
      expect(msg(3)).toMatch(/duplicate of row 2|duplicate of row 1/); expect(msg(4)).toMatch(/already exists on another trip/);
      expect(msg(5)).toMatch(/Nobody Ltd.*not found/); expect(msg(5)).toMatch(/ZZ99/); expect(msg(5)).toMatch(/Nope/);
      expect(msg(6)).toMatch(/tonnes/); expect(msg(6)).toMatch(/trip_date/); expect(msg(6)).toMatch(/category/);
      expect(msg(7)).toMatch(/= \+ - @/); expect(msg(8)).toMatch(/Net weight/);
      await expectAppError(commitAny(db, a.omar, p.batchId), 'conflict');
      expect((await db.query('select count(*)::int n from trips')).rows[0].n).toBe(before);
      expect(p.rows.find((r) => r.rowNo === 2)!.ok).toBe(true);
    });
  });
  it('a good file commits as requisition DRAFTS: no LR is issued, the uploader owns them, replays and re-uploads add nothing', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const rows = [GOOD('a'), GOOD('b', { vehicle_no: 'DL01FX0002', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00', goods_description: 'Bags', goods_gross_kg: '500', goods_net_kg: '450' })];
      const buf = file(rows);
      const p = await previewAny(db, a.omar, { master: 'daily_trips', filename: 'day.csv', bytes: buf });
      expect(p).toMatchObject({ total: 2, valid: 2, errors: 0 });
      expect((await db.query('select count(*)::int n from trips where hard_lr_ref = any($1)', [rows.map((r) => r.hard_lr_ref)])).rows[0].n).toBe(0); // preview writes no trips
      await expectAppError(commitAny(db, a.hari, p.batchId), 'conflict'); // only the uploader creates the requisitions
      const c = await commitAny(db, a.omar, p.batchId);
      expect(c.rows.filter((r) => r.action === 'create')).toHaveLength(2);
      const t = (await db.query(`select status, lr_no, trip_no, created_by, charges, origin_place_id from trips where hard_lr_ref = any($1) order by hard_lr_ref`, [rows.map((r) => r.hard_lr_ref)])).rows;
      expect(t).toHaveLength(2);
      for (const x of t) expect(x).toMatchObject({ status: 'draft', lr_no: null, trip_no: null, created_by: FIX.emp.omar, origin_place_id: FIX.place.delhi });
      expect(t[1].charges).toEqual({});
      // charges are the approver's to enter, so an executive's file may not carry them
      const priced = await previewAny(db, a.omar, { master: 'daily_trips', filename: 'priced.csv', bytes: file([GOOD('c', { charge_loading: '500' })]) });
      expect(priced.rows[0].errors.join(' ')).toMatch(/Operations Manager enters these/);
      // the normal submit rules still apply: a draft missing mandatory trip details is refused exactly like a typed one
      const idA = (await db.query('select id from trips where hard_lr_ref=$1', [rows[0].hard_lr_ref])).rows[0].id;
      await expectAppError(submitRequisition(db, a.omar, idA), 'validation');
      expect((await db.query('select status from trips where id=$1', [idA])).rows[0].status).toBe('draft');
      expect((await commitAny(db, a.omar, p.batchId)).replayed).toBe(true);
      expect((await previewAny(db, a.omar, { master: 'daily_trips', filename: 'again.csv', bytes: buf })).replayed).toBe(true);
      // the same sheet with edited LR references is caught by vehicle + date + route + consignee
      const edited = file(rows.map((r, i) => ({ ...r, hard_lr_ref: `EDIT-${i}-${Date.now()}` })));
      const q = await previewAny(db, a.omar, { master: 'daily_trips', filename: 'edited.csv', bytes: edited });
      expect(q.errors).toBe(2); expect(q.rows[0].errors.join(' ')).toMatch(/already exists \(hard-copy LR DLY-a/);
    });
  });
  it('a daily sheet is visible only to its uploader and an Administrator', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      await previewAny(db, a.omar, { master: 'daily_trips', filename: 'mine.csv', bytes: file([GOOD('v')]) });
      const mine = (r: any[]) => r.filter((b) => b.master === 'daily_trips').length;
      expect(mine(await listBatches(db, a.omar))).toBeGreaterThan(0);
      expect(mine(await listBatches(db, a.hari))).toBe(0);
      expect(mine(await listBatches(db, a.asha))).toBeGreaterThan(0);
    });
  });
});
