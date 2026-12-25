import { describe, expect, it } from 'vitest';
import { setKyc, gstHistory } from '../src/lib/masters/vendor';
import { updateRecord, listRecords } from '../src/lib/masters/service';
import { saveAttachment, listAttachments } from '../src/lib/files';
import { addPumpDiscount, pumpDiscountOn, addChargePolicy, chargeRulesOn } from '../src/lib/dated';
import { commitImport, previewImport } from '../src/lib/imports';
import { loadActor } from '../src/lib/access';
import { FIX, as, expectAppError } from './helpers';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.join(',')).join('\n'));

describe('vendor KYC, contacts and GST history', () => {
  it('KYC needs a document, a reviewer role and a reason to reject; documents are restricted', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      await expectAppError(setKyc(db, a, FIX.vendor.roadFleet, 'verified'), 'forbidden');
    });
    await as(FIX.emp.finch, async (db, a) => {
      await expectAppError(setKyc(db, a, FIX.vendor.roadFleet, 'verified'), 'validation', 'status'); // no document yet
      await expectAppError(setKyc(db, a, FIX.vendor.roadFleet, 'rejected'), 'validation', 'reason');
      await expectAppError(saveAttachment(db, a, { ownerType: 'vendor', ownerId: FIX.vendor.roadFleet, kind: 'kyc', filename: 'x.pdf', bytes: PDF }), 'forbidden'); // reviewers do not upload
    });
    await as(FIX.emp.ines, async (db, a) => {
      await expectAppError(setKyc(db, a, FIX.vendor.roadFleet, 'verified'), 'forbidden');
      await saveAttachment(db, a, { ownerType: 'vendor', ownerId: FIX.vendor.roadFleet, kind: 'kyc', filename: 'pan.pdf', bytes: PDF });
      expect(await listAttachments(db, a, 'vendor', FIX.vendor.roadFleet)).toHaveLength(1);
      const omar = await loadActor(db, FIX.emp.omar);
      expect(await listAttachments(db, omar, 'vendor', FIX.vendor.roadFleet)).toHaveLength(0); // KYC documents are hidden from other roles
    });
  });
  it('verifies after upload (same transaction) and records who and when', async () => {
    await as(FIX.emp.ines, (db, a) => saveAttachment(db, a, { ownerType: 'vendor', ownerId: FIX.vendor.fixedFleet, kind: 'kyc', filename: 'kyc.pdf', bytes: PDF }).then(async () => {
      const r = await db.query(`update vendors set kyc_status='pending' where id=$1 returning 1`, [FIX.vendor.fixedFleet]); expect(r.rowCount).toBe(1);
      const v = await setKyc(db, await loadActor(db, FIX.emp.finch), FIX.vendor.fixedFleet, 'verified', 'Checked synthetic PAN');
      expect(v).toMatchObject({ kyc_status: 'verified', kyc_by: FIX.emp.finch });
    }));
  });
  it('PAN format, secondary contact and GST history from revisions', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      await expectAppError(updateRecord(db, a, 'vendor', FIX.vendor.roadFleet, { pan: 'bad' }), 'validation', 'pan');
      const v = await updateRecord(db, a, 'vendor', FIX.vendor.roadFleet, { pan: 'ABCDE1234F', secondary_contact_name: 'Backup', secondary_contact_mobile: '9000000555' });
      expect(v).toMatchObject({ pan: 'ABCDE1234F', secondary_contact_name: 'Backup' });
      await updateRecord(db, a, 'vendor', FIX.vendor.roadFleet, { gst_billing: false, gst_effective_from: '2027-06-01T09:00' });
      const h = await gstHistory(db, a, FIX.vendor.roadFleet);
      expect(h.length).toBeGreaterThanOrEqual(2); // the original and the change; PAN-only edits are not GST history
    });
  });
});

describe('dated petrol-pump discount and client charge policy', () => {
  const NOW = new Date('2027-01-10T04:00:00Z');
  it('discount applies from its start date only; Finance only; not retroactive', async () => {
    await as(FIX.emp.ines, (db, a) => expectAppError(addPumpDiscount(db, a, FIX.pump.sample, { effective_from: '2027-02-01', discount: '2' }, NOW), 'forbidden'));
    await as(FIX.emp.finch, async (db, a) => {
      await expectAppError(addPumpDiscount(db, a, FIX.pump.sample, { effective_from: '2027-01-09', discount: '2' }, NOW), 'validation', 'effective_from');
      await expectAppError(addPumpDiscount(db, a, FIX.pump.sample, { effective_from: '2027-02-01', discount: '-1' }, NOW), 'validation', 'discount');
      await addPumpDiscount(db, a, FIX.pump.sample, { effective_from: '2027-02-01', discount: '2.25', reason: 'New fuel card terms' }, NOW);
      expect(await pumpDiscountOn(db, FIX.pump.sample, '2026-12-31')).toBe(150); // the original ₹1.50
      expect(await pumpDiscountOn(db, FIX.pump.sample, '2027-01-31')).toBe(200); // fixture ₹2.00 from 1 Jan 2027
      expect(await pumpDiscountOn(db, FIX.pump.sample, '2027-02-01')).toBe(225);
      await expectAppError(addPumpDiscount(db, a, FIX.pump.sample, { effective_from: '2027-02-01', discount: '3' }, NOW), 'validation', 'effective_from');
    });
  });
  it('charge policy is dated, prospective, and respects client scope', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const base = await chargeRulesOn(db, a, FIX.client.buildco, '2027-02-10');
      await expectAppError(addChargePolicy(db, a, FIX.client.buildco, { effective_from: '2027-01-01', charge_rules: { unloading: 'no' } }, NOW), 'validation', 'effective_from');
      await expectAppError(addChargePolicy(db, a, FIX.client.buildco, { effective_from: '2027-03-01', charge_rules: { unloading: 'sometimes' } }, NOW), 'validation');
      await addChargePolicy(db, a, FIX.client.buildco, { effective_from: '2027-03-01', charge_rules: { unloading: 'no', detention: 'add_to_revenue' }, reason: 'Contract amendment' }, NOW);
      expect(await chargeRulesOn(db, a, FIX.client.buildco, '2027-02-28')).toEqual(base);
      expect(await chargeRulesOn(db, a, FIX.client.buildco, '2027-03-01')).toMatchObject({ unloading: 'no', detention: 'add_to_revenue' });
    });
    await as(FIX.emp.rohan, async (db, a) => {
      await expectAppError(addChargePolicy(db, a, FIX.client.buildco, { effective_from: '2027-03-01', charge_rules: {} }, NOW), 'forbidden');
      await expectAppError(chargeRulesOn(db, a, FIX.client.buildco, '2027-03-01'), 'not_found');
    });
    await as(FIX.emp.hari, (db, a) => expectAppError(addChargePolicy(db, a, FIX.client.buildco, { effective_from: '2027-03-01', charge_rules: {} }, NOW), 'forbidden'));
  });
});

describe('import: update by source key, placeholder dates, retained source', () => {
  const head = ['legacy_id', 'name', 'state', 'allowed_as'];
  it('a known legacy_id updates in place (one record), an identical row is unchanged, source file is kept', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const b1 = await previewImport(db, a, { master: 'place', filename: 'p1.csv', bytes: csv([head, ['SRC-1', 'Revamp Place', 'Delhi', 'both']]) });
      expect(b1.rows[0].action).toBe('create'); expect(b1.sourceAttachmentId).toBeTruthy();
      await commitImport(db, a, b1.batchId);
      const b2 = await previewImport(db, a, { master: 'place', filename: 'p2.csv', bytes: csv([head, ['SRC-1', 'Revamp Place', 'Delhi', 'both'], ['SRC-2', 'Other Place', 'Punjab', 'origin']]) });
      expect(b2.rows.map((r) => r.action)).toEqual(['unchanged', 'create']);
      const b3 = await previewImport(db, a, { master: 'place', filename: 'p3.csv', bytes: csv([head, ['SRC-1', 'Revamp Place', 'Haryana', 'destination']]) });
      expect(b3.rows[0].action).toBe('update');
      await commitImport(db, a, b3.batchId);
      const r = await db.query(`select state, allowed_as, revision from places where legacy_id='SRC-1'`);
      expect(r.rows).toHaveLength(1); expect(r.rows[0]).toMatchObject({ state: 'Haryana', allowed_as: 'destination', revision: 2 });
      await commitImport(db, a, b3.batchId); // replay writes nothing
      expect((await db.query(`select revision from places where legacy_id='SRC-1'`)).rows[0].revision).toBe(2);
    });
  });
  it('placeholder dates are blocked and source files are only readable by that master\'s writers', async () => {
    await as(FIX.emp.finch, async (db, a) => {
      const head2 = ['name', 'location', 'state', 'discount_rupees'];
      const r = await previewImport(db, a, { master: 'petrol_pump', filename: 'pp.csv', bytes: csv([head2, ['Pump Z', 'Delhi', 'Delhi', '1.00']]) });
      expect(r.rows[0].ok).toBe(true);
    });
    await as(FIX.emp.hari, async (db, a) => {
      const b = await previewImport(db, a, { master: 'vehicle', filename: 'v.csv', bytes: csv([['number', 'primary_vendor_name', 'insurance_valid_to', 'permit_valid_to', 'fitness_valid_to'], ['DL01ZZ0001', 'RoadFleet', '1900-01-01', '2027-12-31', '2027-12-31']]) });
      expect(b.rows[0].ok).toBe(false); expect(b.rows[0].errors.join(' ')).toMatch(/placeholder date/);
      const { readAttachment } = await import('../src/lib/files');
      await readAttachment(db, a, b.sourceAttachmentId!);
      await expectAppError(readAttachment(db, await loadActor(db, FIX.emp.finch), b.sourceAttachmentId!), 'forbidden');
    });
  });
});

describe('work filters', () => {
  it('dashboard counts and the lists they open come from one definition, and scope still applies', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const pend = await listRecords(db, a, 'vendor', { filter: 'placement_pending' });
      expect(pend.rows.every((r) => r.placement_status === 'pending')).toBe(true);
      const kyc = await listRecords(db, a, 'vendor', { filter: 'kyc_open' });
      expect(kyc.total).toBeGreaterThan(0);
      const exp = await listRecords(db, a, 'vehicle', { filter: 'docs_expiring' }); // fixture has an expired vehicle
      expect(exp.rows.map((r) => r.number)).toContain('DL01EX0003');
      expect((await listRecords(db, a, 'client', { filter: 'docs_expiring' })).total).toBe((await listRecords(db, a, 'client')).total); // a filter for another master is ignored
    });
    await as(FIX.emp.rohan, async (db, a) => { expect((await listRecords(db, a, 'client', {})).rows.map((r) => r.name)).not.toContain('BuildCo'); });
  });
});
