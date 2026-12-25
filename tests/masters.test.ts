import { describe, expect, it } from 'vitest';
import { MASTERS, toFormValues, parseInput } from '../src/lib/masters/registry';
import { createRecord, getRecord, updateRecord } from '../src/lib/masters/service';
import { paiseToRupees, rupeesToPaise, formatInr } from '../src/lib/money';
import { istLocalToUtc } from '../src/lib/time';
import { effectiveSettings, saveSettings } from '../src/lib/workflow';
import { A, FIX, as, inOrg, expectAppError } from './helpers';

describe('registry matches the schema', () => {
  it('every registry field is a real column on its table', async () => {
    await inOrg(A, async (db) => {
      for (const def of Object.values(MASTERS)) {
        const cols = new Set((await db.query(`select column_name from information_schema.columns where table_name=$1`, [def.table])).rows.map((r) => r.column_name));
        for (const f of def.fields) {
          if (def.entity === 'vendor_bank' && f.key === 'account_number') continue; // stored encrypted as account_number_enc
          expect(cols.has(f.key), `${def.table}.${f.key}`).toBe(true);
        }
      }
    });
  });
});

describe('money and IST time', () => {
  it('parses rupees exactly and formats Indian grouping', () => {
    expect(rupeesToPaise('6000.01')).toBe(600001n);
    expect(rupeesToPaise('0.1')).toBe(10n);
    expect(rupeesToPaise('1.001')).toBeNull();
    expect(rupeesToPaise('-1')).toBeNull();
    expect(paiseToRupees(600001n)).toBe('6000.01');
    expect(formatInr(1250000)).toBe('₹12,500.00');
  });
  it('IST wall clock converts to UTC at +05:30', () => {
    expect(istLocalToUtc('2027-02-01T09:00').toISOString()).toBe('2027-02-01T03:30:00.000Z');
    expect(istLocalToUtc('2027-01-01T00:00').toISOString()).toBe('2026-12-31T18:30:00.000Z');
  });
});

describe('client master', () => {
  const base = { name: 'RT Client', gstin: '07AAAAB0009C1Z5', address: 'Addr', client_type: 'Retail', billing_contact: 'Bill', whatsapp_number: '9000000555', credit_days: '45', credit_start: 'customer_acceptance',
    pod_mode: 'hard', pod_days: '4', default_advance_pct: '62.5', vendor_cost_mode: 'percent_of_revenue', vendor_share_pct: '80',
    charge_rules: { loading: 'record_only', unloading: 'add_to_revenue', fastag: 'record_only', detention: 'no', driver_bhatta: 'add_to_revenue', other: 'record_only' },
    mandatory_fields: { driver: true, consignor_name: true, gate_out: true } };
  it('round-trips every value', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const c = await createRecord(db, a, 'client', base);
      const back = toFormValues(MASTERS.client, await getRecord(db, a, 'client', c.id));
      expect(back).toMatchObject({ name: 'RT Client', gstin: '07AAAAB0009C1Z5', credit_days: 45, credit_start: 'customer_acceptance', pod_mode: 'hard', pod_days: 4, default_advance_pct: '62.50', vendor_cost_mode: 'percent_of_revenue', vendor_share_pct: '80.00', whatsapp_number: '9000000555' });
      expect(back.charge_rules).toEqual(base.charge_rules);
      expect(back.mandatory_fields.driver).toBe(true); expect(back.mandatory_fields.gate_out).toBe(true); expect(back.mandatory_fields.eway_bill).toBe(false);
    });
  });
  it('flags invalid percentages and other field errors', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const e = await expectAppError(createRecord(db, a, 'client', { ...base, name: 'Bad', default_advance_pct: '101', vendor_share_pct: '150', credit_days: '-3', gstin: 'NOTAGSTIN', whatsapp_number: '123' }), 'validation');
      expect(Object.keys(e.fields).sort()).toEqual(['credit_days', 'default_advance_pct', 'gstin', 'vendor_share_pct', 'whatsapp_number']);
      await expectAppError(createRecord(db, a, 'client', { ...base, name: 'Bad2', default_advance_pct: '70.555' }), 'validation', 'default_advance_pct');
      await expectAppError(createRecord(db, a, 'client', { ...base, name: 'Bad3', vendor_share_pct: '' }), 'validation', 'vendor_share_pct');
      await expectAppError(createRecord(db, a, 'client', { ...base, name: 'Bad4', charge_rules: { loading: 'maybe' } }), 'validation', 'charge_rules.loading');
    });
  });
  it('rejects duplicate names (case-insensitive)', async () => {
    await expectAppError(as(FIX.emp.ines, (db, a) => createRecord(db, a, 'client', { ...base, name: 'buildco' })), 'validation', 'name');
  });
  it('uses optimistic revisions so concurrent edits are not silently lost', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const c = await getRecord(db, a, 'client', FIX.client.buildco);
      await updateRecord(db, a, 'client', c.id, { address: 'New address' }, { expectedRevision: c.revision });
      await expectAppError(updateRecord(db, a, 'client', c.id, { address: 'Stale' }, { expectedRevision: c.revision }), 'conflict');
      const rev = (await db.query(`select count(*)::int n from master_revisions where entity_type='client' and entity_id=$1`, [c.id])).rows[0].n;
      expect(rev).toBe(2);
    });
  });
  it('request ids make retries idempotent: a replay writes nothing', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const first = await createRecord(db, a, 'client', { ...base, name: 'Idem Co' }, { requestId: 'req-001' });
      const again = await createRecord(db, a, 'client', { ...base, name: 'Idem Co' }, { requestId: 'req-001' });
      expect(again.id).toBe(first.id); expect(again.replayed).toBe(true);
      expect((await db.query(`select count(*)::int n from clients where name='Idem Co'`)).rows[0].n).toBe(1);
      expect((await db.query(`select count(*)::int n from audit_events where request_id='req-001'`)).rows[0].n).toBe(1);
    });
  });
  it('every change leaves an audit event with actor, action, revision and scope', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      await updateRecord(db, a, 'client', FIX.client.buildco, { address: 'Audited' }, { reason: 'correction' });
      const ev = (await db.query(`select * from audit_events where entity_id=$1 and action='update' order by id desc limit 1`, [FIX.client.buildco])).rows[0];
      expect(ev.actor_employee_id).toBe(FIX.emp.ines); expect(ev.reason).toBe('correction'); expect(ev.revision).toBe(2); expect(ev.scope.clientId).toBe(FIX.client.buildco);
    });
  });
});

describe('vendor master', () => {
  it('GST fields are conditional', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      await expectAppError(createRecord(db, a, 'vendor', { name: 'V1', gst_registered: 'true' }), 'validation', 'gstin');
      await expectAppError(createRecord(db, a, 'vendor', { name: 'V2', gst_registered: 'false', gstin: '07AAAAV0001C1Z1' }), 'validation', 'gstin');
      await expectAppError(createRecord(db, a, 'vendor', { name: 'V3', gst_registered: 'false', gst_billing: 'true' }), 'validation', 'gst_billing');
      const v = await createRecord(db, a, 'vendor', { name: 'V4', gst_registered: 'false', tds_pct: '1.5', supplier_code: '00123' });
      expect(v.placement_status).toBe('pending'); expect(v.supplier_code).toBe('00123');
      await expectAppError(createRecord(db, a, 'vendor', { name: 'V5', gst_registered: 'false', supplier_code: '00123' }), 'validation', 'supplier_code');
    });
  });
});

describe('places, routes, vehicles, drivers', () => {
  it('route endpoints must respect place direction', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      await expectAppError(createRecord(db, a, 'route', { name: 'Bad', origin_place_id: FIX.place.jaipur, destination_place_id: FIX.place.delhi }), 'validation', 'origin_place_id'); // Jaipur is destination-only
      await expectAppError(createRecord(db, a, 'route', { name: 'Bad2', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.ludhiana }), 'validation', 'destination_place_id'); // Ludhiana origin-only
      await expectAppError(createRecord(db, a, 'route', { name: 'Bad3', origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.delhi }), 'validation', 'destination_place_id');
      await createRecord(db, a, 'route', { name: 'OK', origin_place_id: FIX.place.ludhiana, destination_place_id: FIX.place.jaipur });
    });
  });
  it('archived places cannot be chosen for new routes', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const p = await createRecord(db, a, 'place', { name: 'Gone', state: 'X', allowed_as: 'both' });
      await db.query(`update places set status='archived' where id=$1`, [p.id]);
      await expectAppError(createRecord(db, a, 'route', { name: 'ToGone', origin_place_id: FIX.place.delhi, destination_place_id: p.id }), 'validation', 'destination_place_id');
    });
  });
  it('vehicle: allocation only for unregistered primary vendors; allocating vendor must be GST-billing registered', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const base = { number: 'DL09ZZ0001', primary_vendor_id: FIX.vendor.roadFleet, insurance_valid_to: '2027-12-31', permit_valid_to: '2027-12-31', fitness_valid_to: '2027-12-31' };
      await expectAppError(createRecord(db, a, 'vehicle', { ...base, allocated_by_other: 'true', allocating_vendor_id: FIX.vendor.fixedFleet }), 'validation', 'allocated_by_other');
      await expectAppError(createRecord(db, a, 'vehicle', { ...base, primary_vendor_id: FIX.vendor.unregFleet, allocated_by_other: 'true' }), 'validation', 'allocating_vendor_id');
      await expectAppError(createRecord(db, a, 'vehicle', { ...base, primary_vendor_id: FIX.vendor.unregFleet, allocated_by_other: 'true', allocating_vendor_id: FIX.vendor.unregFleet }), 'validation', 'allocating_vendor_id');
      await expectAppError(createRecord(db, a, 'vehicle', { ...base, number: 'bad number' }), 'validation', 'number');
      await expectAppError(createRecord(db, a, 'vehicle', { ...base, insurance_valid_to: '2027-02-30' }), 'validation', 'insurance_valid_to');
      const ok = await createRecord(db, a, 'vehicle', { ...base, primary_vendor_id: FIX.vendor.unregFleet, allocated_by_other: 'true', allocating_vendor_id: FIX.vendor.roadFleet });
      expect(ok.allocating_vendor_id).toBe(FIX.vendor.roadFleet);
    });
  });
  it('driver needs a valid phone; optional vendor', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      await expectAppError(createRecord(db, a, 'driver', { name: 'D', phone: '12345' }), 'validation', 'phone');
      await createRecord(db, a, 'driver', { name: 'D', phone: '+919000000777' });
    });
  });
});

describe('workflow settings', () => {
  it('validates, schedules in IST and resolves per group at the effective time', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await expectAppError(saveSettings(db, a, 'advance_policy', { cement_pct: '120', non_cement_pct: '90' }), 'validation', 'cement_pct');
      await expectAppError(saveSettings(db, a, 'lr_numbering', { lr_prefix: 'bad prefix!', sequence_mode: 'x', digits: 1, start_seq: 0 }), 'validation', 'lr_prefix');
      expect((await effectiveSettings(db)).advance_policy).toMatchObject({ cement_pct: '70', non_cement_pct: '90', fixed_pct: '75', adhoc_pct: '75' });
      await saveSettings(db, a, 'advance_policy', { cement_pct: '65', non_cement_pct: '85' }, { effectiveFromIst: '2027-03-01T09:00' });
      expect((await effectiveSettings(db, new Date('2027-03-01T08:59:59+05:30'))).advance_policy.cement_pct).toBe('70');
      expect((await effectiveSettings(db, new Date('2027-03-01T09:00:00+05:30'))).advance_policy.cement_pct).toBe('65');
      expect((await effectiveSettings(db)).pod_invoicing).toEqual({ default_pod_days: 7, default_client_gst_pct: '18' });
    });
  });
});

describe('input parsing', () => {
  it('does not accept numeric cells for text identifiers (lost leading zeros)', () => {
    const r = parseInput(MASTERS.vendor, { name: 'x', supplier_code: 123, gst_registered: 'no' }, { editing: false });
    expect(r.errors.supplier_code).toMatch(/text/);
  });
});
