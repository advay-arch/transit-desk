import { describe, it, expect } from 'vitest';
import { saveAttachment } from '@/lib/files';
import { loadActor } from '@/lib/access';
import { setKyc, setPlacement } from '@/lib/masters/vendor';
import { createRecord } from '@/lib/masters/service';
import { inOrg, expectAppError, FIX } from './helpers';

describe('documents beside their fields', () => {
  it('a PAN card attached to a vendor is what KYC verification needs', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const ines = await loadActor(db, FIX.emp.ines), finch = await loadActor(db, FIX.emp.finch);
      const { id } = await createRecord(db, ines, 'vendor', { name: 'Doc Vendor', gst_registered: 'false' });
      await expectAppError(setKyc(db, finch, id, 'verified'), 'validation', 'status');
      await expectAppError(setPlacement(db, finch, id, 'approved'), 'validation', 'status'); // KYC first, then approval
      await saveAttachment(db, ines, { ownerType: 'vendor', ownerId: id, kind: 'kyc_pan', filename: 'pan.pdf', bytes: Buffer.from('%PDF-1.4\n%%EOF') });
      expect((await setKyc(db, finch, id, 'verified')).kyc_status).toBe('verified');
      expect((await setPlacement(db, finch, id, 'approved')).placement_status).toBe('approved');
    });
  });
});
