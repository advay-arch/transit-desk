import { putObject, getObject } from './objectstore';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import JSZip from 'jszip';
import type { Db } from './db';
import { type Actor, can, clientInScope, requireAbility } from './access';
import { audit } from './audit';
import { forbidden, invalid, notFound } from './errors';
import { sha256, sign, verifySig } from './crypto';
import { masterDef } from './masters/registry';
import { tripVisible } from './trips';
import { canSee, seesPan } from './masters/service';
import { enteredBy } from './masters/vendor';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
// history imports (old trips, opening balances) are gated by one ability; masters by their own write ability
const importAbility = (master: string) => (master === 'daily_trips' ? 'trip.create' as const : ['historic_trips', 'opening_balances'].includes(master) ? 'import.history' as const : masterDef(master).writeAbility);
const OWNERS = ['client', 'vendor', 'vehicle', 'rate_line', 'import_batch', 'trip', 'fixed_reading'] as const;
const KINDS = ['vehicle_document', 'bank_proof', 'contract', 'kyc', 'import_source', 'odometer', 'pod', 'other', 'kyc_pan', 'kyc_gst', 'vehicle_rc', 'vehicle_insurance', 'vehicle_permit', 'vehicle_fitness'] as const;

export function storageRoot(): string { return resolve(process.env.STORAGE_DIR ?? '.storage', 'private'); }

export type Detected = { mime: string; ext: string };
/** Content sniffing — extension and client-declared type are ignored. */
export function sniff(buf: Buffer): Detected | null {
  if (buf.subarray(0, 4).toString('latin1') === '%PDF') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  const head = buf.subarray(0, 4096);
  const text = head.toString('utf8');
  if (head.length && !head.some((b) => b === 0 || (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d)) && !/<\s*(script|html|\?php)/i.test(text)) return { mime: 'text/csv', ext: 'csv' };
  return null;
}

/** Rejects macro-enabled, externally linked or formula-bearing workbooks (zip-level scan). */
export async function scanWorkbookZip(buf: Buffer): Promise<string | null> {
  let zip: JSZip;
  try { zip = await JSZip.loadAsync(buf); } catch { return 'Not a valid workbook'; }
  const names = Object.keys(zip.files);
  if (names.length > 200) return 'Workbook has too many parts';
  if (names.some((n) => /vbaProject|macros\/|\.bin$/i.test(n))) return 'Workbooks with macros are not accepted';
  if (names.some((n) => /externalLinks\//i.test(n))) return 'Workbooks with external links are not accepted';
  if (!names.includes('xl/workbook.xml')) return 'Not a spreadsheet workbook';
  let total = 0;
  for (const n of names) { const f = zip.files[n]; if (f.dir) continue; const sz = (await f.async('nodebuffer')).length; total += sz; if (total > 60 * 1024 * 1024) return 'Workbook expands too large'; }
  return null;
}

export const sanitizeName = (n: string) => (n.split(/[\\/]/).pop() ?? 'file').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 100) || 'file';

async function ownerRow(db: Db, ownerType: string, ownerId: string) {
  if (ownerType === 'import_batch') return (await db.query('select id, master from import_batches where id=$1', [ownerId])).rows[0];
  if (ownerType === 'trip') return (await db.query('select * from trips where id=$1', [ownerId])).rows[0];
  if (ownerType === 'fixed_reading') return (await db.query('select * from fixed_readings where id=$1', [ownerId])).rows[0];
  const def = masterDef(ownerType);
  return (await db.query(`select * from ${def.table} where id=$1`, [ownerId])).rows[0];
}
function ownerClientId(ownerType: string, row: any): string | null {
  if (ownerType === 'client') return row.id;
  if (ownerType === 'rate_line' || ownerType === 'trip') return row.client_id;
  return null;
}

export async function saveAttachment(db: Db, actor: Actor, p: { ownerType: string; ownerId: string; kind: string; filename: string; bytes: Buffer }) {
  if (!OWNERS.includes(p.ownerType as any)) throw invalid({ ownerType: 'Unsupported record type' });
  if (!KINDS.includes(p.kind as any)) throw invalid({ kind: 'Unsupported file kind' });
  const row = await ownerRow(db, p.ownerType, p.ownerId);
  if (!row) throw notFound('Record not found');
  if (p.kind === 'bank_proof') {
    if (p.ownerType !== 'vendor') throw invalid({ ownerType: 'Bank proofs attach to a vendor' });
    // Finance, or whoever entered this vendor, once: replacing it later is Finance's
    if (!enteredBy(actor, row) || (await db.query(`select 1 from attachments where owner_type='vendor' and owner_id=$1 and kind='bank_proof' limit 1`, [p.ownerId])).rowCount) requireAbility(actor, 'vendor.bank.write');
  } else if (p.kind.startsWith('kyc')) {
    if (p.ownerType !== 'vendor') throw invalid({ ownerType: 'KYC documents attach to a vendor' });
    if (!seesPan(actor)) throw forbidden('Operations does not handle vendor PAN cards or GST certificates. Finance or Invoicing attaches them');
    if (!enteredBy(actor, row) || row.kyc_status === 'verified') requireAbility(actor, 'vendor.write');
  } else if (p.ownerType === 'trip') {
    requireAbility(actor, 'trip.evidence');
    if (!['pod', 'other'].includes(p.kind)) throw invalid({ kind: 'Trip evidence is a POD or other document' });
    if (!tripVisible(actor, row, (await db.query('select approval_region, approval_location from routes where id=$1', [row.route_id])).rows[0])) throw notFound('Record not found');
  } else if (p.ownerType === 'fixed_reading') {
    requireAbility(actor, 'reading.record');
    if (p.kind !== 'odometer') throw invalid({ kind: 'Reading proofs are odometer photos' });
  } else if (p.ownerType === 'import_batch') requireAbility(actor, importAbility(row.master));
  else requireAbility(actor, masterDef(p.ownerType).writeAbility);
  const cid = ownerClientId(p.ownerType, row);
  if (cid && !clientInScope(actor, cid)) throw forbidden('This client is outside your assigned scope');
  if (p.bytes.length === 0) throw invalid({ file: 'File is empty' });
  if (p.bytes.length > MAX_UPLOAD_BYTES) throw invalid({ file: 'File exceeds the 10 MB limit' });
  const det = sniff(p.bytes);
  if (!det) { await audit(db, actor, { entityType: 'attachment', entityId: p.ownerId, action: 'rejected', reason: 'unsupported content', detail: { name: sanitizeName(p.filename) } }); throw invalid({ file: 'Unsupported file type. Allowed: PDF, PNG, JPEG, XLSX, CSV' }); }
  if (det.ext === 'xlsx') { const bad = await scanWorkbookZip(p.bytes); if (bad) throw invalid({ file: bad }); }
  const id = randomUUID();
  const stored = `${id}.${det.ext}`;
  await putObject(`private/${actor.orgId}/${stored}`, p.bytes);
  const r = await db.query(
    `insert into attachments (id, org_id, owner_type, owner_id, kind, original_name, stored_name, mime, size_bytes, sha256, uploaded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
    [id, actor.orgId, p.ownerType, p.ownerId, p.kind, sanitizeName(p.filename), stored, det.mime, p.bytes.length, sha256(p.bytes), actor.employeeId]);
  if (p.ownerType === 'vendor' && p.kind !== 'bank_proof' && row.kyc_status === 'rejected') { // a corrected document puts the vendor back in the KYC queue
    await db.query(`update vendors set kyc_status='pending', updated_by=$2, updated_at=now() where id=$1`, [p.ownerId, actor.employeeId]);
    await audit(db, actor, { entityType: 'vendor', entityId: p.ownerId, action: 'kyc', from: 'rejected', to: 'pending', reason: 'New document uploaded' });
  }
  await audit(db, actor, { entityType: 'attachment', entityId: id, action: 'upload', scope: cid ? { clientId: cid } : {}, detail: { ownerType: p.ownerType, ownerId: p.ownerId, kind: p.kind, sha256: r.rows[0].sha256, size: p.bytes.length } });
  return r.rows[0];
}

async function authoriseRead(db: Db, actor: Actor, att: any) {
  requireAbility(actor, 'master.read');
  if (att.kind === 'bank_proof' && !can(actor, 'vendor.bank.reveal')) throw forbidden('Bank proofs are restricted to authorised Finance staff');
  if (att.kind.startsWith('kyc') && !seesPan(actor)) throw forbidden('Operations does not see vendor PAN cards or GST certificates'); // the PAN is inside the GSTIN
  if (att.owner_type === 'import_batch') { // source files can hold any master's data: only that master's writers may read them
    const b = (await db.query('select master, requires_approval, created_by from import_batches where id=$1', [att.owner_id])).rows[0];
    if (!b) throw notFound();
    if (b.master === 'daily_trips' && b.created_by !== actor.employeeId && actor.role !== 'administrator') throw forbidden('A daily trip sheet is visible to the person who uploaded it');
    if (b.master === 'vendor' && !seesPan(actor) && b.created_by !== actor.employeeId) throw forbidden('A vendor file can hold PAN numbers, which Operations does not see');
    if (!(b.requires_approval && can(actor, 'import.approve'))) requireAbility(actor, importAbility(b.master));
    return;
  }
  if (att.owner_type === 'fixed_reading') { requireAbility(actor, 'reading.view'); return; } // private proofs: ops, finance and administrator only
  if (att.owner_type === 'trip' ? !can(actor, 'trip.view') : !canSee(actor, att.owner_type)) throw forbidden('You have not been given access to see this record');
  const row = await ownerRow(db, att.owner_type, att.owner_id);
  if (att.owner_type === 'trip' && row && !tripVisible(actor, row, (await db.query('select approval_region, approval_location from routes where id=$1', [row.route_id])).rows[0])) throw notFound();
  const cid = row ? ownerClientId(att.owner_type, row) : null;
  if (cid && !clientInScope(actor, cid)) throw notFound();
}

export async function listAttachments(db: Db, actor: Actor, ownerType: string, ownerId: string) {
  requireAbility(actor, 'master.read');
  const rows = (await db.query('select id, kind, original_name, mime, size_bytes, sha256, uploaded_by, captured_at from attachments where owner_type=$1 and owner_id=$2 order by captured_at desc', [ownerType, ownerId])).rows;
  const full = (await db.query('select id, kind, owner_type, owner_id from attachments where owner_type=$1 and owner_id=$2', [ownerType, ownerId])).rows;
  const ok: any[] = [];
  for (const r of rows) { try { await authoriseRead(db, actor, full.find((f) => f.id === r.id)); ok.push(r); } catch { /* hidden */ } }
  return ok;
}

export async function readAttachment(db: Db, actor: Actor, id: string, opts: { link?: { exp: number; sig: string } } = {}) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound();
  const att = (await db.query('select * from attachments where id=$1', [id])).rows[0];
  if (!att) throw notFound();
  await authoriseRead(db, actor, att);
  if (opts.link) {
    if (opts.link.exp < Date.now() || !verifySig(`${id}.${actor.employeeId}.${opts.link.exp}`, opts.link.sig)) throw forbidden('Download link expired or invalid');
  }
  const bytes = await getObject(`private/${actor.orgId}/${att.stored_name}`).catch((e) => { throw e?.code === 'ENOENT' ? notFound('The stored file is missing') : e; });
  if (sha256(bytes) !== att.sha256) throw new Error('Stored file failed its checksum');
  await audit(db, actor, { entityType: 'attachment', entityId: id, action: 'download' });
  return { meta: att, bytes };
}

/** Short-lived download link bound to the signed-in employee. Never a public URL. */
export function createDownloadLink(actor: Actor, id: string, ttlSeconds = 300) {
  const exp = Date.now() + ttlSeconds * 1000;
  return { exp, sig: sign(`${id}.${actor.employeeId}.${exp}`), path: `/api/attachments/${id}?exp=${exp}&sig=${sign(`${id}.${actor.employeeId}.${exp}`)}` };
}
