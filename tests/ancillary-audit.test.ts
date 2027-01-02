// The parts around the main flow: records, rates, imports, readings, reminders and the small helpers every screen uses.
import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { loadActor } from '../src/lib/access';
import { createRecord, listRecords, setArchived, updateRecord } from '../src/lib/masters/service';
import { MASTERS, parseInput, tidy } from '../src/lib/masters/registry';
import { setKyc } from '../src/lib/masters/vendor';
import { saveAttachment } from '../src/lib/files';
import { columnsFor, previewImport, rejectImport, sameRate } from '../src/lib/imports';
import { HISTORY } from '../src/lib/history-import';
import { missingPumpRates, reviewDiesel, submitDiesel } from '../src/lib/fuel';
import { listReadings, recordReading } from '../src/lib/readings';
import { prepareArchive } from '../src/lib/archive';
import { istDate } from '../src/lib/time';
import { problem } from '../src/components/LiveCheck';
import { FIX, expectAppError, inOrg } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n%%EOF');
const org = (fn: (db: Db, who: (e: string) => ReturnType<typeof loadActor>) => Promise<void>) => () => inOrg(FIX.orgA, (db) => fn(db, (e) => loadActor(db, e)));

describe('typing codes and numbers', () => {
  it('accepts spaces, dashes and small letters, and stores the plain form', () => {
    const v = parseInput(MASTERS.vehicle, { number: 'mh-12 ab 1234' }, { editing: true });
    expect(v).toMatchObject({ values: { number: 'MH12AB1234' }, errors: {} });
    expect(parseInput(MASTERS.vendor, { pan: 'abcde 1234 f', mobile: '98765 43210' }, { editing: true })).toMatchObject({ values: { pan: 'ABCDE1234F', mobile: '9876543210' }, errors: {} });
    expect(parseInput(MASTERS.vendor, { pan: 'ABCDE12345' }, { editing: true }).errors.pan).toBeTruthy();
    expect(tidy('name', ' A b-c ')).toBe(' A b-c ');
    expect([problem('mobile', '98765-43210', ''), problem('pan', 'abcde1234f', '')]).toEqual(['', '']);
    expect(problem('mobile', '12345', '')).not.toBe('');
  });
  it('finds a vehicle typed with spaces', org(async (db, who) => {
    const a = await who(FIX.emp.ines); const num = (await listRecords(db, a, 'vehicle', { limit: 1 })).rows[0].number as string;
    expect((await listRecords(db, a, 'vehicle', { q: `${num.slice(0, 2)} ${num.slice(2, 4)} ${num.slice(4).toLowerCase()}` })).rows.map((r) => r.number)).toContain(num);
  }));
});

describe('vendor KYC', () => {
  it('needs an identity document, not a cancelled cheque, and is checked again when the PAN changes', org(async (db, who) => {
    const ines = await who(FIX.emp.ines), finch = await who(FIX.emp.finch);
    const { id } = await createRecord(db, ines, 'vendor', { name: 'KYC Again Ltd', gst_registered: 'false', pan: 'ABCDE1234F' });
    await saveAttachment(db, finch, { ownerType: 'vendor', ownerId: id, kind: 'bank_proof', filename: 'cheque.pdf', bytes: PDF });
    await expectAppError(setKyc(db, finch, id, 'verified'), 'validation', /PAN card or GST certificate/);
    await saveAttachment(db, ines, { ownerType: 'vendor', ownerId: id, kind: 'kyc_pan', filename: 'pan.pdf', bytes: PDF });
    await setKyc(db, finch, id, 'verified');
    expect((await updateRecord(db, ines, 'vendor', id, { address: '12 New Road' })).kyc_status).toBe('verified');
    expect(await updateRecord(db, ines, 'vendor', id, { pan: 'ABCDE9999F' })).toMatchObject({ kyc_status: 'pending', kyc_note: expect.stringContaining('PAN') });
    await setKyc(db, finch, id, 'verified');
    expect((await updateRecord(db, await who(FIX.emp.asha), 'vendor', id, { pan: 'ABCDE8888F' })).kyc_status).toBe('verified'); // the Administrator's word stands
  }));
});

describe('rates', () => {
  const base = { business_type: 'Cement', vehicle_type: 'Truck 20ft', client_id: FIX.client.buildco, business_model: 'flexible_per_tonne', applicable_from: '2027-01-01' };
  it('refuses a rate with no price, and names the rate an identical one repeats', org(async (db, who) => {
    const a = await who(FIX.emp.ines);
    await expectAppError(createRecord(db, a, 'rate_line', base), 'validation', 'customer_rate_per_tonne_paise');
    await createRecord(db, a, 'rate_line', { ...base, business_model: 'monthly_rental' });
    const one = await createRecord(db, a, 'rate_line', { ...base, line_ref: 'ANC-1', customer_rate_per_tonne_paise: '900', applicable_from: '2027-03-09' });
    expect(await sameRate(db, one.id)).toBeNull();
    const two = await createRecord(db, a, 'rate_line', { ...base, customer_rate_per_tonne_paise: '950', applicable_from: '2027-03-09' });
    expect(await sameRate(db, two.id)).toContain('ANC-1');
  }));
});

describe('imports', () => {
  it('a rejected file can be sent again', org(async (db, who) => {
    const ines = await who(FIX.emp.ines), finch = await who(FIX.emp.finch); const head = columnsFor(MASTERS.client).map((c) => c.header);
    const row: Record<string, string> = { name: 'Send Again Co', credit_days: '30', credit_start: 'invoice_submission', pod_mode: 'soft', revenue_mode: 'contract_rate', default_advance_pct: '70' };
    const file = { master: 'client', filename: 'x.csv', bytes: Buffer.from(`${head.join(',')}\n${head.map((h) => row[h] ?? '').join(',')}\n`) };
    const first = await previewImport(db, ines, file);
    expect((await previewImport(db, ines, file)).batchId).toBe(first.batchId); // still waiting: the same request
    await rejectImport(db, finch, first.batchId, 'Wrong sheet');
    const again = await previewImport(db, ines, file);
    expect(again.batchId).not.toBe(first.batchId); expect(again.valid).toBe(1);
    expect((await db.query('select status from import_batches where id=$1', [first.batchId])).rows[0].status).toBe('rejected');
  }));
  it('every template example lines up with its columns', () => {
    for (const k of Object.values(HISTORY)) expect(k.example.length).toBe(k.cols.length);
  });
});

describe('fleet, diesel, blocking and the year archive', () => {
  it('shows the reading that opens below the previous closing', org(async (db, who) => {
    const a = await who(FIX.emp.omar); const v = (await db.query('select id from vehicles where fixed_vehicle limit 1')).rows[0].id as string;
    const p = { filename: 'o.pdf', bytes: PDF }; const now = new Date('2027-02-10T06:00:00Z');
    await recordReading(db, a, { vehicleId: v, date: '2027-02-05', openingKm: '5000', closingKm: '5200', openingProof: p, closingProof: p }, now);
    await recordReading(db, a, { vehicleId: v, date: '2027-02-06', openingKm: '5100', closingKm: '5300', openingProof: p, closingProof: p }, now);
    const r = (await listReadings(db, a, { vehicleId: v, from: '2027-02-06', to: '2027-02-06' }))[0];
    expect([Number(r.opening_km), Number(r.prev_closing_km)]).toEqual([5100, 5200]);
  }));
  it('lists the places still waiting for today\'s approved diesel price', org(async (db, who) => {
    const now = new Date(); const before = await missingPumpRates(db, now);
    if (!before.length) return; // the setting does not ask for one
    const m = before[0]; const d = await submitDiesel(db, await who(FIX.emp.omar), { rate_date: istDate(now), location: m.location, state: m.state, rate: '90' });
    expect(await missingPumpRates(db, now)).toContainEqual(m);
    await reviewDiesel(db, await who(FIX.emp.finch), d.id, 'approved');
    expect(await missingPumpRates(db, now)).not.toContainEqual(m);
  }));
  it('says blocked, as the buttons do', org(async (db, who) => {
    const a = await who(FIX.emp.ines); const { id } = await createRecord(db, a, 'vendor', { name: 'Block Me', gst_registered: 'false' });
    await setArchived(db, a, 'vendor', id, true, 'Duplicate');
    await expectAppError(updateRecord(db, a, 'vendor', id, { address: 'x' }), 'conflict', /^Blocked records/);
    await expectAppError(setArchived(db, a, 'vendor', id, true, 'Again'), 'conflict', /already blocked/);
  }));
  it('refuses an impossible year and a site with no disk', org(async (db, who) => {
    const a = await who(FIX.emp.finch);
    await expectAppError(prepareArchive(db, a, '2025-99'), 'validation', 'fy');
    process.env.VERCEL = '1';
    try { await expectAppError(prepareArchive(db, a, '2024-25'), 'conflict', /company computer/); } finally { delete process.env.VERCEL; }
  }));
});
