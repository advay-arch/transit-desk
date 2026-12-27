import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { buildTemplate, previewImport, commitImport, columnsFor, titledColumns } from '../src/lib/imports';
import { previewAny } from '../src/lib/history-import';
import { MASTERS } from '../src/lib/masters/registry';
import { createRecord, updateRecord, setArchived, deleteRecord, listRecords } from '../src/lib/masters/service';
import { createEmployee, deleteEmployee } from '../src/lib/employees';
import { approveRate } from '../src/lib/rates';
import { loadActor } from '../src/lib/access';
import { FIX, as, expectAppError } from './helpers';

const client = { name: 'Admin Co', credit_days: '30', credit_start: 'invoice_date', pod_mode: 'soft', vendor_cost_mode: 'contract_rate' };

describe('Administrator has full control', () => {
  it('creates, edits, blocks and deletes a client; only the Administrator can delete', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const c = await createRecord(db, a, 'client', client);
      await setArchived(db, a, 'client', c.id, true);
      await setArchived(db, a, 'client', c.id, false);
      await expectAppError(deleteRecord(db, await loadActor(db, FIX.emp.ines), 'client', c.id), 'forbidden');
      await deleteRecord(db, a, 'client', c.id);
      expect((await listRecords(db, a, 'client', { q: 'Admin Co', status: 'all' })).total).toBe(0);
    });
  });
  it('refuses to delete a record other records use', async () => {
    await as(FIX.emp.asha, async (db, a) => { await expectAppError(deleteRecord(db, a, 'client', FIX.client.buildco), 'conflict', /Block it instead/); });
  });
  it('an Administrator edit cannot be changed by another role; untouched fields still can', async () => {
    await as(FIX.emp.ines, async (db, ines) => {
      const c = await createRecord(db, ines, 'client', client);
      const admin = await loadActor(db, FIX.emp.asha);
      await updateRecord(db, admin, 'client', c.id, { ...client, credit_days: '45' });
      await expectAppError(updateRecord(db, ines, 'client', c.id, { ...client, credit_days: '10' }), 'validation', 'credit_days');
      expect((await updateRecord(db, ines, 'client', c.id, { ...client, credit_days: '45', address: 'New road' })).address).toBe('New road');
      await setArchived(db, admin, 'client', c.id, true);
      await expectAppError(setArchived(db, ines, 'client', c.id, false, 'undo'), 'validation', 'status');
    });
  });
  it('can approve a rate the Administrator keyed, and creates rates already approved', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const r = (await db.query("select * from rate_lines where approval_status='approved' limit 1")).rows[0];
      await db.query("update rate_lines set approval_status='pending', created_by=$2, updated_by=$2 where id=$1", [r.id, a.employeeId]);
      expect((await approveRate(db, a, r.id, 'approved')).approval_status).toBe('approved');
    });
  });
  it('deletes a person with no history', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const e = await createEmployee(db, a, { work_email: 'temp@example.test', full_name: 'Temp', role: 'invoicing' });
      await deleteEmployee(db, a, e.id);
      expect((await db.query('select 1 from employees where id=$1', [e.id])).rowCount).toBe(0);
      await expectAppError(deleteEmployee(db, a, a.employeeId), 'conflict');
    });
  });
});

describe('simpler import', () => {
  it('a filled-in Excel template with friendly titles and drop-down labels imports, and the type is detected', async () => {
    const t = await buildTemplate('client', 'xlsx');
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(t.bytes as any);
    const ws = wb.worksheets[0]; const cols = titledColumns(MASTERS.client);
    expect(String(ws.getCell(1, 2).value)).toBe('Client name *');
    const value: Record<string, string> = { name: 'Friendly Co', credit_days: '30', credit_start: 'Invoice date', pod_mode: 'Hard copy required', vendor_cost_mode: 'Contract rate' };
    cols.forEach((c, i) => { if (value[c.header]) ws.getCell(2, i + 1).value = value[c.header]; });
    const bytes = Buffer.from(await wb.xlsx.writeBuffer());
    await as(FIX.emp.asha, async (db, a) => {
      const p = await previewAny(db, a, { master: 'auto', filename: 'x.xlsx', bytes });
      expect(p).toMatchObject({ master: 'client', total: 1, errors: 0, requiresApproval: false });
      await commitImport(db, a, p.batchId);
      expect((await listRecords(db, a, 'client', { q: 'Friendly Co' })).rows[0].pod_mode).toBe('hard');
    });
  });
  it('can skip problem rows and import the good ones, only when asked', async () => {
    const h = columnsFor(MASTERS.client).map((c) => c.header);
    const row = (o: Record<string, string>) => h.map((k) => o[k] ?? '').join(',');
    const bytes = Buffer.from([h.join(','), row(client), row({ name: 'Broken' })].join('\n'));
    await as(FIX.emp.asha, async (db, a) => {
      const p = await previewImport(db, a, { master: 'client', filename: 'c.csv', bytes });
      expect(p).toMatchObject({ valid: 1, errors: 1 });
      await expectAppError(commitImport(db, a, p.batchId), 'conflict');
      await commitImport(db, a, p.batchId, { skipBad: true });
      expect((await listRecords(db, a, 'client', { q: 'Admin Co' })).total).toBe(1);
    });
  });
});
