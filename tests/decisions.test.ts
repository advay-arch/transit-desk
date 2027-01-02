import { describe, expect, it } from 'vitest';
import { approveRate } from '../src/lib/rates';
import { setKyc, getBank } from '../src/lib/masters/vendor';
import { saveAttachment } from '../src/lib/files';
import { commitImport, previewImport } from '../src/lib/imports';
import { createRecord, listRecords } from '../src/lib/masters/service';
import { requestEdit, decideEdit, consumeEditAuthorisation } from '../src/lib/work';
import { loadActor } from '../src/lib/access';
import { FIX, as, inOrg, expectAppError } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));
const RATE = { business_type: 'Cement', vehicle_type: 'Truck 20ft', line_ref: 'D-1', client_id: FIX.client.buildco, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.chandigarh, vendor_id: FIX.vendor.roadFleet, business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: '2027-03-01', activation_at: '2027-03-01T09:00', revenue_paise: '5000', vendor_payable_paise: '4000' };

describe('owner decisions', () => {
  it('D-04: Invoicing keys a rate, Finance or Administrator approves, never the maker; edits reset approval', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const ines = await loadActor(db, FIX.emp.ines), finch = await loadActor(db, FIX.emp.finch), asha = await loadActor(db, FIX.emp.asha), hari = await loadActor(db, FIX.emp.hari);
      const r = await createRecord(db, ines, 'rate_line', { ...RATE, vendor_payable_paise: '' });
      expect(r.approval_status).toBe('pending');
      await expectAppError(approveRate(db, ines, r.id, 'approved'), 'forbidden'); // not Finance, and the maker
      await expectAppError(approveRate(db, hari, r.id, 'approved'), 'forbidden');
      await expectAppError(approveRate(db, finch, r.id, 'rejected'), 'validation', 'reason');
      expect((await approveRate(db, asha, r.id, 'approved')).approval_status).toBe('approved');
      await expectAppError(approveRate(db, finch, r.id, 'approved'), 'validation'); // already decided
      const { updateRecord } = await import('../src/lib/masters/service');
      const u = await updateRecord(db, ines, 'rate_line', r.id, { revenue_paise: '5500' });
      expect(u.approval_status).toBe('pending'); // a change needs a fresh approval
    });
  });
  it('D-04: a finance user who keyed a line cannot approve it either (maker/checker)', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const ines = await loadActor(db, FIX.emp.ines);
      const r = await createRecord(db, ines, 'rate_line', { ...RATE, line_ref: 'D-2', vendor_payable_paise: '' });
      await db.query('update rate_lines set created_by=$2, updated_by=$2 where id=$1', [r.id, FIX.emp.finch]);
      await expectAppError(approveRate(db, await loadActor(db, FIX.emp.finch), r.id, 'approved'), 'forbidden');
    });
  });
  it('D-21: only Finance verifies KYC; D-03: Administrator sees bank numbers', async () => {
    await as(FIX.emp.ines, (db, a) => saveAttachment(db, a, { ownerType: 'vendor', ownerId: FIX.vendor.fixedFleet, kind: 'kyc', filename: 'k.pdf', bytes: PDF }).then(async () => {
      await expectAppError(setKyc(db, await loadActor(db, FIX.emp.hari), FIX.vendor.fixedFleet, 'verified'), 'forbidden');
      expect((await setKyc(db, await loadActor(db, FIX.emp.finch), FIX.vendor.fixedFleet, 'verified')).kyc_status).toBe('verified');
    }));
    await as(FIX.emp.asha, async (db, a) => { const b = await getBank(db, a, FIX.vendor.roadFleet); expect(b?.masked).toBe(false); expect(b?.account_number).toBe('000011110001'); });
    await as(FIX.emp.hari, async (db, a) => { expect((await getBank(db, a, FIX.vendor.roadFleet))?.masked).toBe(true); });
  });
  it('D-23: an Invoicing upload writes nothing until a different Finance Head approves it', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const ines = await loadActor(db, FIX.emp.ines), finch = await loadActor(db, FIX.emp.finch), hari = await loadActor(db, FIX.emp.hari);
      const b = await previewImport(db, ines, { master: 'vendor', filename: 'v.csv', bytes: csv([['legacy_id', 'name', 'supplier_code', 'gst_registered'], ['VX-1', 'Approval Fleet', '0042', 'no']]) });
      expect(b.requiresApproval).toBe(true);
      await expectAppError(commitImport(db, ines, b.batchId), 'forbidden'); // uploader cannot approve
      await expectAppError(commitImport(db, hari, b.batchId), 'forbidden'); // not Finance
      expect((await db.query(`select count(*)::int n from vendors where name='Approval Fleet'`)).rows[0].n).toBe(0);
      await commitImport(db, finch, b.batchId); // Finance has no vendor.write of its own: the approval is the authority
      const v = (await db.query(`select supplier_code, created_by from vendors where name='Approval Fleet'`)).rows[0];
      expect(v.supplier_code).toBe('0042');
      const ev = (await db.query(`select actor_employee_id from audit_events where entity_type='import_batch' and entity_id=$1 and action='commit'`, [b.batchId])).rows[0];
      expect(ev.actor_employee_id).toBe(FIX.emp.finch);
    });
  });
  it('D-23: a batch from another role (Operations Head) is not forced through approval', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const b = await previewImport(db, a, { master: 'place', filename: 'p.csv', bytes: csv([['name', 'state', 'allowed_as'], ['Direct Place', 'Delhi', 'both']]) });
      expect(b.requiresApproval).toBe(false);
      await commitImport(db, a, b.batchId);
      expect((await listRecords(db, a, 'place', { q: 'Direct Place' })).total).toBe(1);
    });
  });
  it('D-02: an approved edit authorisation lapses when the IST date changes (end of day), and is single use', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const omar = await loadActor(db, FIX.emp.omar), hari = await loadActor(db, FIX.emp.hari);
      const er = await requestEdit(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.v1, reason: 'Correct reading' });
      const d = await decideEdit(db, hari, er.id, 'approved');
      const midnightIst = (await db.query(`select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata') t`)).rows[0].t;
      expect(new Date(d.expires_at).getTime()).toBe(new Date(midnightIst).getTime());
      expect(await consumeEditAuthorisation(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.v1 })).toBe(true);
      expect(await consumeEditAuthorisation(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.v1 })).toBe(false);
    });
  });
});
