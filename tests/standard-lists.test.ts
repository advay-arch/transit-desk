import { describe, expect, it } from 'vitest';
import { createRecord, loadStandardList, updateRecord } from '../src/lib/masters/service';
import { STANDARD_PLACES, STANDARD_TRUCK_TYPES, STATES } from '../src/lib/masters/standard-lists';
import { FIX, as, expectAppError } from './helpers';

describe('standard places and truck types', () => {
  it('lists are clean: every place has a known state and no name repeats', () => {
    expect(STATES).toHaveLength(36);
    const names = STANDARD_PLACES.map((p) => p.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    expect(STANDARD_PLACES.every((p) => (STATES as readonly string[]).includes(p.state))).toBe(true);
    const t = STANDARD_TRUCK_TYPES.map((x) => x.toLowerCase());
    expect(new Set(t).size).toBe(t.length);
  });

  it('loading is idempotent, keeps existing spellings, and is refused without the ability', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const before = (await db.query(`select count(*)::int n from places`)).rows[0].n;
      const one = await loadStandardList(db, a, 'place');
      expect(one.added).toBeGreaterThan(300);
      expect(one.added + one.skipped).toBe(STANDARD_PLACES.length);
      expect((await db.query(`select count(*)::int n from places`)).rows[0].n).toBe(before + one.added);
      const two = await loadStandardList(db, a, 'place');
      expect(two.added).toBe(0);
      expect((await db.query(`select state from places where id=$1`, [FIX.place.jaipur])).rows[0].state).toBe('Rajasthan'); // untouched
    });
    await as(FIX.emp.finch, async (db, a) => { await expectAppError(loadStandardList(db, a, 'place'), 'forbidden'); });
  });

  it('place state is a list: a made-up state is refused, a listed one is accepted in any letter case', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      await expectAppError(createRecord(db, a, 'place', { name: 'Nowhere', state: 'Atlantis', allowed_as: 'both' }), 'validation');
      const p = await createRecord(db, a, 'place', { name: 'Somewhere', state: 'goa', allowed_as: 'both' });
      expect(p.state).toBe('Goa');
    });
  });

  it('vehicle truck type comes from the list, matched without letter case, stored in the list spelling', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const base = { primary_vendor_id: FIX.vendor.roadFleet, rated_tonnes: '10', insurance_valid_to: '2027-12-31', permit_valid_to: '2027-12-31', fitness_valid_to: '2027-12-31' };
      const v = await createRecord(db, a, 'vehicle', { ...base, number: 'DL01TT0001', vehicle_type: 'truck 20FT' });
      expect(v.vehicle_type).toBe('Truck 20ft');
      await expectAppError(createRecord(db, a, 'vehicle', { ...base, number: 'DL01TT0002', vehicle_type: 'Hovercraft' }), 'validation');
      await createRecord(db, a, 'truck_type', { name: 'Hovercraft' });
      const w = await updateRecord(db, a, 'vehicle', v.id, { vehicle_type: 'hovercraft' });
      expect(w.vehicle_type).toBe('Hovercraft');
    });
  });
});
