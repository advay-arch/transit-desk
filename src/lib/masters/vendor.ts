import type { Db } from '../db';
import { type Actor, can, requireAbility } from '../access';
import { audit, idempotent } from '../audit';
import { conflict, invalid, notFound } from '../errors';
import { decryptText, encryptText, maskAccount, sha256 } from '../crypto';
import { masterDef, parseInput } from './registry';
import { adminGuard, loadRow, type Row } from './service';

/** Vendor placement is a separate action from vendor edits. */
export async function setPlacement(db: Db, actor: Actor, vendorId: string, status: 'pending' | 'approved' | 'suspended', reason?: string): Promise<Row> {
  requireAbility(actor, 'vendor.placement.set');
  if (!['pending', 'approved', 'suspended'].includes(status)) throw invalid({ status: 'Invalid placement status' });
  const v = await loadRow(db, masterDef('vendor'), vendorId, true);
  if (!v) throw notFound();
  if (v.status === 'archived') throw conflict('This vendor is blocked. Unblock them first');
  if (v.placement_status === status) throw conflict(`Placement is already ${status}`);
  await adminGuard(db, actor, 'vendor', vendorId, ['placement_status']);
  // the order of the two steps, for every role: KYC first, then approval
  if (status === 'approved' && v.kyc_status !== 'verified') throw invalid({ status: 'Verify this vendor\u2019s KYC first. A vendor can be approved only after KYC is verified' }, 'KYC is not verified yet');
  if ((status === 'suspended' || (status === 'pending' && v.placement_status === 'approved')) && !reason?.trim()) throw invalid({ reason: 'A reason is required' });
  const r = await db.query(
    `update vendors set placement_status=$2, placement_reason=$3, placement_by=$4, placement_at=now(), revision=revision+1, updated_by=$4, updated_at=now() where id=$1 returning *`,
    [vendorId, status, reason?.trim() || null, actor.employeeId]);
  await db.query(`insert into master_revisions (org_id, entity_type, entity_id, revision, snapshot, changed_by, reason) values ($1,'vendor',$2,$3,$4,$5,$6)`,
    [actor.orgId, vendorId, r.rows[0].revision, JSON.stringify(r.rows[0]), actor.employeeId, reason ?? null]);
  await audit(db, actor, { entityType: 'vendor', entityId: vendorId, action: 'placement', from: v.placement_status, to: status, reason, revision: r.rows[0].revision });
  return r.rows[0];
}

/** KYC verification is a Finance action (owner decision D-21). */
export async function setKyc(db: Db, actor: Actor, vendorId: string, status: 'pending' | 'verified' | 'rejected', note?: string): Promise<Row> {
  requireAbility(actor, 'vendor.kyc.set');
  if (!['pending', 'verified', 'rejected'].includes(status)) throw invalid({ status: 'Invalid KYC status' });
  const v = await loadRow(db, masterDef('vendor'), vendorId, true);
  if (!v) throw notFound();
  if (v.status === 'archived') throw conflict('This vendor is blocked. Unblock them first');
  if (v.kyc_status === status) throw conflict(`KYC is already ${status}`);
  await adminGuard(db, actor, 'vendor', vendorId, ['kyc_status']);
  if (status === 'verified') {
    const docs = (await db.query(`select count(*)::int n from attachments where owner_type='vendor' and owner_id=$1 and kind <> 'bank_proof'`, [vendorId])).rows[0].n; // a cancelled cheque proves the account, not who they are
    if (!docs) throw invalid({ status: 'No PAN card or GST certificate is attached to this vendor yet. Attach it beside PAN or GST registration number on this page and save, then verify' });
  }
  if (status === 'rejected' && !note?.trim()) throw invalid({ reason: 'A reason is required to reject KYC' });
  const r = await db.query(`update vendors set kyc_status=$2, kyc_note=$3, kyc_by=$4, kyc_at=now(), revision=revision+1, updated_by=$4, updated_at=now() where id=$1 returning *`, [vendorId, status, note?.trim() || null, actor.employeeId]);
  await db.query(`insert into master_revisions (org_id, entity_type, entity_id, revision, snapshot, changed_by, reason) values ($1,'vendor',$2,$3,$4,$5,$6)`,
    [actor.orgId, vendorId, r.rows[0].revision, JSON.stringify(r.rows[0]), actor.employeeId, note ?? null]);
  await audit(db, actor, { entityType: 'vendor', entityId: vendorId, action: 'kyc', from: v.kyc_status, to: status, reason: note, revision: r.rows[0].revision });
  return r.rows[0];
}

/** GST fields over time, taken from the append-only revision snapshots (no second history table to drift). */
export async function gstHistory(db: Db, actor: Actor, vendorId: string) {
  requireAbility(actor, 'vendor.view');
  const rows = (await db.query(`select revision, at, snapshot->>'gst_registered' gst_registered, snapshot->>'gstin' gstin, snapshot->>'gst_billing' gst_billing, snapshot->>'gst_effective_from' gst_effective_from from master_revisions where entity_type='vendor' and entity_id=$1 order by revision`, [vendorId])).rows;
  const out = rows.filter((r, i) => i === 0 || ['gst_registered', 'gstin', 'gst_billing', 'gst_effective_from'].some((k) => r[k] !== rows[i - 1][k]));
  return actor.role.startsWith('operations_') ? out.map((r) => ({ ...r, gstin: null })) : out; // the PAN is inside the GSTIN
}

export interface BankView { id: string; vendor_id: string; account_holder: string; account_number: string; ifsc: string; bank_name: string; account_type: string; revision: number; status: string; masked: boolean }

function view(row: Row, reveal: boolean): BankView {
  const full = reveal ? decryptText(row.account_number_enc) : null;
  return { id: row.id, vendor_id: row.vendor_id, account_holder: row.account_holder, account_number: full ?? maskAccount('x'.repeat(8) + row.account_last4), ifsc: row.ifsc, bank_name: row.bank_name, account_type: row.account_type, revision: row.revision, status: row.status, masked: !full };
}

/** The person who entered a vendor fills its first bank details and papers with it; changing them later needs the Finance permission. */
export const enteredBy = (actor: Actor, vendor: Row) => can(actor, 'vendor.add') && vendor.created_by === actor.employeeId;

/** Finance, or the vendor's creator for the first entry. Account numbers are strings, encrypted at rest, masked everywhere except for authorised Finance staff. */
export async function saveBank(db: Db, actor: Actor, raw: Row, opts: { expectedRevision?: number; requestId?: string } = {}): Promise<BankView> {
  const def = masterDef('vendor_bank');
  if (!can(actor, 'vendor.bank.write')) {
    const v = await loadRow(db, masterDef('vendor'), String(raw.vendor_id ?? ''));
    const has = v && (await db.query('select 1 from vendor_banks where vendor_id=$1', [v.id])).rowCount;
    if (!v || has || !enteredBy(actor, v)) requireAbility(actor, 'vendor.bank.write');
  }
  return idempotent(db, actor, opts.requestId, 'vendor_bank.save', async () => {
    const { values, errors } = parseInput(def, raw, { editing: false });
    if (Object.keys(errors).length) throw invalid(errors);
    const vendor = await loadRow(db, masterDef('vendor'), values.vendor_id);
    if (!vendor) throw invalid({ vendor_id: 'Vendor not found' });
    if (vendor.status === 'archived') throw invalid({ vendor_id: 'This vendor is blocked. Unblock them first' });
    const existing = (await db.query('select * from vendor_banks where vendor_id=$1 for update', [values.vendor_id])).rows[0];
    await adminGuard(db, actor, 'vendor', values.vendor_id, ['bank']);
    const enc = encryptText(values.account_number);
    const last4 = values.account_number.slice(-4);
    let row: Row; let action: string;
    if (!existing) {
      row = (await db.query(
        `insert into vendor_banks (org_id, vendor_id, account_holder, account_number_enc, account_last4, ifsc, bank_name, account_type, created_by, updated_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9) returning *`,
        [actor.orgId, values.vendor_id, values.account_holder, enc, last4, values.ifsc, values.bank_name, values.account_type, actor.employeeId])).rows[0];
      action = 'create';
    } else {
      if (opts.expectedRevision !== undefined && opts.expectedRevision !== existing.revision) throw conflict(`Bank details changed (now revision ${existing.revision}). Reload.`);
      row = (await db.query(
        `update vendor_banks set account_holder=$2, account_number_enc=$3, account_last4=$4, ifsc=$5, bank_name=$6, account_type=$7, status='active', revision=revision+1, updated_by=$8, updated_at=now() where id=$1 returning *`,
        [existing.id, values.account_holder, enc, last4, values.ifsc, values.bank_name, values.account_type, actor.employeeId])).rows[0];
      action = 'update';
    }
    await db.query(`insert into master_revisions (org_id, entity_type, entity_id, revision, snapshot, changed_by) values ($1,'vendor_bank',$2,$3,$4,$5)`,
      [actor.orgId, row.id, row.revision, JSON.stringify(row), actor.employeeId]);
    await audit(db, actor, { entityType: 'vendor_bank', entityId: row.id, action, revision: row.revision, requestId: opts.requestId, detail: { vendorId: row.vendor_id, last4 } });
    return view(row, can(actor, 'vendor.bank.reveal'));
  });
}

export async function getBank(db: Db, actor: Actor, vendorId: string): Promise<BankView | null> {
  requireAbility(actor, 'vendor.view');
  const row = (await db.query('select * from vendor_banks where vendor_id=$1', [vendorId])).rows[0];
  if (!row) return null;
  return view(row, can(actor, 'vendor.bank.reveal'));
}

export async function listBanksMasked(db: Db, actor: Actor): Promise<BankView[]> {
  requireAbility(actor, 'vendor.view');
  return (await db.query('select * from vendor_banks order by created_at desc')).rows.map((r) => view(r, false));
}

/** Verified-snapshot interface for Phase 2 advance sheets: exact values used + revision + content hash. */
export async function getBankSnapshot(db: Db, actor: Actor, vendorId: string) {
  if (!can(actor, 'advance.verify') && !can(actor, 'advance.utr')) requireAbility(actor, 'vendor.bank.reveal'); // checking or paying a sheet compares the details, it never shows them
  const row = (await db.query('select * from vendor_banks where vendor_id=$1 and status=$2', [vendorId, 'active'])).rows[0];
  if (!row) return null;
  const snap = { vendorId, bankRevision: row.revision as number, accountHolder: row.account_holder as string, accountNumber: decryptText(row.account_number_enc), ifsc: row.ifsc as string, bankName: row.bank_name as string, accountType: row.account_type as string };
  await audit(db, actor, { entityType: 'vendor_bank', entityId: row.id, action: 'snapshot', revision: row.revision, detail: { vendorId } });
  return { ...snap, hash: sha256(JSON.stringify(snap)) };
}
