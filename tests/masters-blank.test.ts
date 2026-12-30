// Only the fields marked compulsory are needed: everything else may be left blank on a new record.
import { describe, expect, it } from 'vitest';
import { loadActor } from '../src/lib/access';
import { createRecord } from '../src/lib/masters/service';
import { MASTERS } from '../src/lib/masters/registry';
import { FIX, inOrg } from './helpers';

describe('optional fields', () => {
  it('saves a new record with only the compulsory fields filled', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const admin = await loadActor(db, FIX.emp.asha); const n = Date.now() % 100000;
      const only: Record<string, Record<string, string>> = {
        client: { name: `Blank ${n}`, credit_days: '30', pod_mode: 'soft' },
        place: { name: `Blankville ${n}`, state: 'Goa', allowed_as: 'both' },
        truck_type: { name: `T ${n}` }, business_type: { name: `B ${n}` }, business_sub_type: { name: `S ${n}` },
        petrol_pump: { name: `Pump ${n}`, state: 'Goa', location: 'Panaji', discount_paise: '1' },
      };
      for (const [entity, values] of Object.entries(only)) {
        const required = MASTERS[entity].fields.filter((f) => f.required && !f.hidden).map((f) => f.key).sort();
        expect(Object.keys(values).sort(), entity).toEqual(required);
        await expect(createRecord(db, admin, entity, values), entity).resolves.toBeTruthy();
      }
    });
  });
});
