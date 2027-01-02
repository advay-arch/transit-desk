import { describe, expect, it } from 'vitest';
import { createRecord } from '../src/lib/masters/service';
import { approveRate, selectRate } from '../src/lib/rates';
import { loadActor } from '../src/lib/access';
import { FIX, as } from './helpers';

const T = (s: string) => new Date(`${s}+05:30`);

describe('rate list by client: business type, sub type, vehicle type, origin, destination, NA', () => {
  it('NA fields stay empty, the reference numbers itself, and the matching line wins over the NA one', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const cement = await createRecord(db, a, 'business_type', { name: 'Cement Business' });
      await createRecord(db, a, 'business_sub_type', { name: 'Bags', business_type_id: cement.id });
      const steel = await createRecord(db, a, 'business_type', { name: 'Steel Business' });
      await createRecord(db, a, 'business_sub_type', { name: 'Coils', business_type_id: steel.id });
      const base = { client_id: FIX.client.clientB, business_model: 'flexible_per_tonne', applicable_from: '2027-01-01', activation_at: '2026-12-01T00:00' };
      // both types are compulsory (owner decision); places and sub type may be NA
      await expect(createRecord(db, a, 'rate_line', { ...base, business_type: 'NA', customer_rate_per_tonne_paise: '700' })).rejects.toMatchObject({ fields: { vehicle_type: expect.any(String) } });
      await expect(createRecord(db, a, 'rate_line', { ...base, business_type: 'NA', vehicle_type: 'Truck 20ft', customer_rate_per_tonne_paise: '700' })).rejects.toMatchObject({ fields: { business_type: expect.any(String) } });
      const any = await createRecord(db, a, 'rate_line', { ...base, destination_place_id: FIX.place.jaipur, business_type: 'Cement Business', vehicle_type: 'Truck 20ft', business_sub_type: 'NA', customer_rate_per_tonne_paise: '700' });
      expect(any.business_sub_type).toBeNull(); expect(any.origin_place_id).toBeNull(); expect(any.line_ref).toMatch(/^RATE-[0-9A-F]{8}$/);
      // a full line for one vehicle type
      const six = await createRecord(db, a, 'rate_line', { ...base, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, business_type: 'cement business', business_sub_type: 'Bags', vehicle_type: 'Truck', customer_rate_per_tonne_paise: '600' });
      expect(six.business_type).toBe('Cement Business');
      const finch = await loadActor(db, FIX.emp.finch);
      await approveRate(db, finch, any.id, 'approved'); await approveRate(db, finch, six.id, 'approved');
      const q = { clientId: FIX.client.clientB, tripDate: '2027-01-20', at: T('2027-01-20T10:00'), originId: FIX.place.delhi, destinationId: FIX.place.jaipur, routeId: FIX.route.r1 };
      expect((await selectRate(db, a, { ...q, vehicleType: 'Truck' })).rate?.id).toBe(six.id);       // the specific line
      expect((await selectRate(db, a, { ...q, vehicleType: 'Truck 20ft' })).rate?.id).toBe(any.id);  // other vehicle type: only its own line applies
      expect((await selectRate(db, a, { ...q, originId: FIX.place.delhi, destinationId: FIX.place.ludhiana })).rate).toBeNull(); // a different destination matches neither
    });
  });
  it('a business type that is not on the list is refused', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const base = { client_id: FIX.client.clientB, business_model: 'flexible_per_tonne', applicable_from: '2027-01-01', activation_at: '2026-12-01T00:00', customer_rate_per_tonne_paise: '1', vehicle_type: 'Truck 20ft' };
      // a sub type only goes with its own business type
      await expect(createRecord(db, a, 'rate_line', { ...base, business_type: 'Cement Business', business_sub_type: 'Coils' })).rejects.toMatchObject({ code: 'validation', fields: { business_sub_type: expect.stringContaining('not a sub type') } });
      await expect(createRecord(db, a, 'rate_line', { ...base, business_sub_type: 'Bags' })).rejects.toMatchObject({ code: 'validation', fields: { business_type: expect.any(String) } });
      await expect(createRecord(db, a, 'rate_line', { ...base, business_type: 'Nope' })).rejects.toMatchObject({ code: 'validation' });
    });
  });
});
