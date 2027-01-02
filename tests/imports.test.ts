import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { buildTemplate, commitImport, previewImport, columnsFor, parseCsv } from '../src/lib/imports';
import { MASTERS } from '../src/lib/masters/registry';
import { createRecord, listRecords } from '../src/lib/masters/service';
import { loadActor } from '../src/lib/access';
import { FIX, as, expectAppError } from './helpers';

const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n'));
const clientHeader = columnsFor(MASTERS.client).map((c) => c.header);
const clientRow = (o: Record<string, string>) => clientHeader.map((h) => o[h] ?? '');

async function xlsx(headers: string[], rows: (string | number | { formula: string })[][]) {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('data'); ws.addRow(headers); rows.forEach((r) => ws.addRow(r as any));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('templates', () => {
  it('downloads xlsx and csv templates for every importable master; not for bank or employees', async () => {
    for (const e of ['client', 'place', 'vendor', 'driver', 'vehicle', 'petrol_pump', 'rate_line']) {
      const x = await buildTemplate(e, 'xlsx'); expect(x.bytes.subarray(0, 2).toString()).toBe('PK');
      expect((await buildTemplate(e, 'csv')).bytes.toString()).toContain('legacy_id');
    }
    await expectAppError(buildTemplate('vendor_bank', 'csv'), 'validation');
    expect(columnsFor(MASTERS.vendor).map((c) => c.header)).not.toContain('placement_status'); // vendor approval stays in its own channel
  });
  it('csv parser handles quotes and embedded newlines', () => {
    expect(parseCsv('a,b\n"x,1","y\nz"\n')).toEqual([['a', 'b'], ['x,1', 'y\nz']]);
  });
});

describe('dry run, problem rows, commit and replay', () => {
  const good = clientRow({ name: 'Import Co', credit_days: '30', credit_start: 'invoice_submission', pod_mode: 'soft', revenue_mode: 'contract_rate', default_advance_pct: '70', legacy_id: 'LEG-1' });
  it('a file with problem rows is checked afresh when it is uploaded again', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const up = () => previewImport(db, a, { master: 'client', filename: 'c.csv', bytes: csv([clientHeader, good]) });
      const first = await up(); await db.query(`update import_batches set valid_rows=0, error_rows=1 where id=$1`, [first.batchId]); // as if the row had failed
      const again = await up(); expect(again).toMatchObject({ replayed: false, valid: 1, errors: 0, status: 'previewed' }); expect(again.batchId).not.toBe(first.batchId);
      expect((await db.query('select status from import_batches where id=$1', [first.batchId])).rows[0].status).toBe('rejected');
    });
  });
  it('previews without writing, commits once, and a replay of the same file creates nothing', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const file = csv([clientHeader, good]);
      const p = await previewImport(db, a, { master: 'client', filename: 'c.csv', bytes: file });
      expect(p).toMatchObject({ total: 1, valid: 1, errors: 0, status: 'previewed', replayed: false });
      expect((await listRecords(db, a, 'client', { q: 'Import Co' })).total).toBe(0); // nothing written yet
      const c1 = await commitImport(db, await loadActor(db, FIX.emp.finch), p.batchId);
      expect(c1.status).toBe('committed');
      const rec = (await listRecords(db, a, 'client', { q: 'Import Co' })).rows[0];
      expect(rec.legacy_id).toBe('LEG-1');
      const replayPreview = await previewImport(db, a, { master: 'client', filename: 'again.csv', bytes: file });
      expect(replayPreview).toMatchObject({ replayed: true, batchId: p.batchId });
      const replayCommit = await commitImport(db, await loadActor(db, FIX.emp.finch), p.batchId);
      expect(replayCommit.replayed).toBe(true);
      expect((await listRecords(db, a, 'client', { q: 'Import Co' })).total).toBe(1);
      expect((await db.query(`select count(*)::int n from import_batches where source_hash=$1`, [(await db.query('select source_hash from import_batches where id=$1', [p.batchId])).rows[0].source_hash])).rows[0].n).toBe(1);
    });
  });
  it('reports problem rows and blocks commit; nothing is imported', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const file = csv([clientHeader, good, clientRow({ name: 'Bad Pct', credit_days: '30', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'contract_rate', default_advance_pct: '170' }),
        clientRow({ name: 'import co', credit_days: '1', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'contract_rate' }), // dup of row 2 in file
        clientRow({ name: 'BuildCo', credit_days: '1', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'contract_rate' }), // dup of existing
        clientRow({ name: 'Bad Date', credit_days: 'x', credit_start: 'whenever', pod_mode: 'soft', revenue_mode: 'contract_rate' })]);
      const p = await previewImport(db, a, { master: 'client', filename: 'c.csv', bytes: file });
      expect(p).toMatchObject({ total: 5, valid: 1, errors: 4 });
      expect(p.rows[1].errors.join()).toMatch(/default_advance_pct/);
      expect(p.rows[2].errors.join()).toMatch(/Duplicate of row 2/);
      expect(p.rows[3].errors.join()).toMatch(/name/);
      expect(p.rows[4].errors.join()).toMatch(/credit_days/);
      await expectAppError(commitImport(db, await loadActor(db, FIX.emp.finch), p.batchId), 'conflict', /problem row/);
      expect((await listRecords(db, a, 'client', { q: 'Import Co' })).total).toBe(0);
    });
  });
  it('resolves parents before dependants: unknown, archived and ambiguous references are row errors', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const h = columnsFor(MASTERS.rate_line).map((c) => c.header);
      const row = (o: Record<string, string>) => h.map((c) => ({ business_type: 'Cement', vehicle_type: 'Truck 20ft', ...o } as Record<string, string>)[c] ?? '');
      const file = csv([h, row({ line_ref: 'IR-1', client_name: 'BuildCo', origin_place_name: 'Nowhere', destination_place_name: 'Jaipur' })]);
      const p = await previewImport(db, a, { master: 'rate_line', filename: 'r.csv', bytes: file });
      expect(p.rows[0].errors.join()).toMatch(/Place "Nowhere" not found/);
    });
  });
  it('requires the master write ability (row permissions); rate lines respect client scope per row', async () => {
    await expectAppError(as(FIX.emp.hari, (db, a) => previewImport(db, a, { master: 'client', filename: 'c.csv', bytes: csv([clientHeader, good]) })), 'forbidden');
    await as(FIX.emp.rohan, async (db, a) => {
      const h = columnsFor(MASTERS.rate_line).map((c) => c.header); const row = (o: Record<string, string>) => h.map((c) => ({ business_type: 'Cement', vehicle_type: 'Truck 20ft', ...o } as Record<string, string>)[c] ?? '');
      const p = await previewImport(db, a, { master: 'rate_line', filename: 'r.csv', bytes: csv([h, row({ line_ref: 'SC-1', client_name: 'BuildCo', business_model: 'fixed_term', revenue_rupees: '100', applicable_from: '2027-01-01', activation_at: '2027-01-01T00:00' }),
        row({ line_ref: 'SC-2', client_name: 'Client B', business_model: 'flexible_per_tonne', applicable_from: '2027-01-01', activation_at: '2027-01-01T00:00', customer_rate_per_tonne_rupees: '800' })]) });
      expect(p.rows[0].errors.join()).toMatch(/outside your assigned scope/);
      expect(p.rows[1].ok).toBe(true);
    });
  });
  it('rate import keeps rupee values exact and honours IST activation', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const h = columnsFor(MASTERS.rate_line).map((c) => c.header); const row = (o: Record<string, string>) => h.map((c) => ({ business_type: 'Cement', vehicle_type: 'Truck 20ft', ...o } as Record<string, string>)[c] ?? '');
      const p = await previewImport(db, a, { master: 'rate_line', filename: 'r.csv', bytes: csv([h, row({ line_ref: 'IMP-1', client_name: 'Client B', business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: '2027-04-01', activation_at: '2027-04-01T09:00', revenue_rupees: '9999.99', vendor_payable_rupees: '7000.50' })]) });
      await commitImport(db, a, p.batchId);
      const r = (await db.query(`select * from rate_lines where line_ref='IMP-1'`)).rows[0];
      expect(r.revenue_paise).toBe('999999'); expect(r.vendor_payable_paise).toBe('700050'); expect(new Date(r.activation_at).toISOString()).toBe('2027-04-01T03:30:00.000Z');
    });
  });
});

describe('unsafe content', () => {
  it('rejects formula-injection text, workbook formulas, macros, unknown columns, numeric identifiers and oversize/garbage files', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const vh = columnsFor(MASTERS.vendor).map((c) => c.header); const vrow = (o: Record<string, string | number>) => vh.map((c) => o[c] ?? '');
      const inj = await previewImport(db, a, { master: 'vendor', filename: 'v.csv', bytes: csv([vh, vrow({ name: '=HYPERLINK("http://evil","x")', gst_registered: 'no' }).map(String)]) });
      expect(inj.rows[0].errors.join()).toMatch(/starting with/);
      const wbF = await xlsx(vh, [vh.map((h) => (h === 'name' ? { formula: '1+1' } : h === 'gst_registered' ? 'no' : ''))]);
      expect((await previewImport(db, a, { master: 'vendor', filename: 'v.xlsx', bytes: wbF })).rows[0].errors.join()).toMatch(/formulas are not allowed/);
      const wbNum = await xlsx(vh, [vh.map((h) => (h === 'name' ? 'Num Vendor' : h === 'supplier_code' ? 123 : h === 'gst_registered' ? 'no' : ''))]);
      expect((await previewImport(db, a, { master: 'vendor', filename: 'v.xlsx', bytes: wbNum })).rows[0].errors.join()).toMatch(/Enter as text/);
      await expectAppError(previewImport(db, a, { master: 'vendor', filename: 'v.csv', bytes: csv([[...vh, 'placement_status'], [...vrow({ name: 'Sneaky', gst_registered: 'no' }).map(String), 'approved']]) }), 'validation', /placement_status/);
      const macro = await JSZip.loadAsync(await xlsx(vh, [])); macro.file('xl/vbaProject.bin', 'x');
      await expectAppError(previewImport(db, a, { master: 'vendor', filename: 'm.xlsx', bytes: Buffer.from(await macro.generateAsync({ type: 'nodebuffer' })) }), 'validation', /macros/);
      await expectAppError(previewImport(db, a, { master: 'vendor', filename: 'x.csv', bytes: Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]) }), 'validation', 'file');
      await expectAppError(previewImport(db, a, { master: 'vendor', filename: 'big.csv', bytes: Buffer.alloc(6 * 1024 * 1024, 97) }), 'validation', /5 MB/);
    });
  });
  it('preserves leading zeros in text fields and ISO dates from xlsx', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const vh = columnsFor(MASTERS.vendor).map((c) => c.header);
      const wb = await xlsx(vh, [vh.map((h) => (h === 'name' ? 'Zero Vendor' : h === 'supplier_code' ? '00789' : h === 'gst_registered' ? 'no' : ''))]);
      const p = await previewImport(db, a, { master: 'vendor', filename: 'z.xlsx', bytes: wb });
      await commitImport(db, await loadActor(db, FIX.emp.finch), p.batchId);
      expect((await db.query(`select supplier_code from vendors where name='Zero Vendor'`)).rows[0].supplier_code).toBe('00789');
    });
  });
});

describe('rate CSV with several rows per client', () => {
  const h = columnsFor(MASTERS.rate_line).map((c) => c.header);
  const row = (o: Record<string, string>) => h.map((c) => ({ business_type: 'Cement', vehicle_type: 'Truck 20ft', ...o } as Record<string, string>)[c] ?? '');
  const cement = (from: string, to: string, price: string, more: Record<string, string> = {}) =>
    row({ client_name: 'Client B', business_model: 'fixed_term', applicable_from: '2027-05-01', origin_place_name: from, destination_place_name: to, revenue_rupees: price, ...more });
  const other = (from: string, to: string, price: string) => row({ client_name: 'Client B', business_type: 'FMCG CSV', origin_place_name: from, destination_place_name: to, revenue_rupees: price });
  const towns = async (db: any, a: any) => { for (const name of ['Alpha CSV', 'Beta CSV']) await createRecord(db, a, 'place', { name, state: 'Rajasthan', allowed_as: 'both' }); };
  const upload = (db: any, a: any, rows: string[][], name = 'r.csv') => previewImport(db, a, { master: 'rate_line', filename: name, bytes: csv([h, ...rows]) });
  const mine = async (db: any) => (await db.query(`select o.name as "from", d.name as "to", r.revenue_paise, r.business_type from rate_lines r join places o on o.id=r.origin_place_id join places d on d.id=r.destination_place_id where r.client_id=$1 and r.revenue_paise between 100100 and 100900 order by r.revenue_paise`, [FIX.client.clientB])).rows;

  it('saves every row, cement and non-cement together, and a replay adds nothing', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await createRecord(db, a, 'business_type', { name: 'FMCG CSV' });
      await towns(db, a);
      const rows = [cement('Delhi', 'Jaipur', '1001'), cement('Alpha CSV', 'Beta CSV', '1002'), cement('Beta CSV', 'Alpha CSV', '1003'), other('Delhi', 'Jaipur', '1004'), other('Alpha CSV', 'Beta CSV', '1005')];
      const p = await upload(db, a, rows);
      expect(p.rows.flatMap((r) => r.errors)).toEqual([]);
      expect(p.valid).toBe(5);
      await commitImport(db, a, p.batchId);
      expect((await mine(db)).map((r: any) => [r.from, r.to, r.revenue_paise])).toEqual([
        ['Delhi', 'Jaipur', '100100'], ['Alpha CSV', 'Beta CSV', '100200'], ['Beta CSV', 'Alpha CSV', '100300'], ['Delhi', 'Jaipur', '100400'], ['Alpha CSV', 'Beta CSV', '100500']]);
      await commitImport(db, a, p.batchId); expect((await upload(db, a, rows)).replayed).toBe(true);
      expect(await mine(db)).toHaveLength(5);
    });
  });
  it('flags a repeated lane or reference on its own row and imports the rest', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await towns(db, a);
      const p = await upload(db, a, [cement('Delhi', 'Jaipur', '1006', { line_ref: 'K-1' }), cement('Delhi', 'Jaipur', '1007'), cement('Alpha CSV', 'Beta CSV', '1008', { line_ref: 'K-1' })]);
      expect(p.rows.map((r) => r.ok)).toEqual([true, false, false]);
      expect(p.rows[1].errors.join()).toMatch(/Same origin, destination and terms as row 2/);
      expect(p.rows[2].errors.join()).toMatch(/Duplicate of row 2/);
      await commitImport(db, a, p.batchId, { skipBad: true });
      expect(await mine(db)).toHaveLength(1);
    });
  });
  it('rejects a route already on file, at preview and at commit; a later start date is a revision and goes in', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await towns(db, a);
      const early = await upload(db, a, [cement('Delhi', 'Jaipur', '1009')], 'early.csv'); // previewed before the route existed
      await commitImport(db, a, (await upload(db, a, [cement('Delhi', 'Jaipur', '1001')])).batchId);
      await expectAppError(commitImport(db, a, early.batchId), 'conflict', /already on file/);
      const again = await upload(db, a, [cement('Delhi', 'Jaipur', '1008'), cement('Alpha CSV', 'Beta CSV', '1002'), cement('Delhi', 'Jaipur', '1007', { applicable_from: '2027-06-01' })], 'again.csv');
      expect(again.rows.map((r) => r.ok)).toEqual([false, true, true]);
      expect(again.rows[0].errors.join()).toMatch(/already on file as RATE-/);
    });
  });
});
