import ExcelJS from 'exceljs';
import type { Db } from './db';
import { type Actor, requireAbility, isSelf } from './access';
import { AppError, conflict, forbidden, invalid, notFound } from './errors';
import { audit } from './audit';
import { sha256 } from './crypto';
import { saveAttachment, scanWorkbookZip, sniff } from './files';
import { CHARGES, IMPORT_ORDER, MANDATORY, NEVER_REQUIRED, MASTERS, masterDef, type Field, type MasterDef } from './masters/registry';
import { createRecord, updateRecord, type Row, canImport } from './masters/service';
import { paiseToRupees } from './money';

export const MAX_ROWS = 5000;
export const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

interface Col { header: string; field?: Field; sub?: string; kind: 'plain' | 'ref' | 'money' | 'group_enum' | 'group_bool' | 'legacy' }

export function columnsFor(def: MasterDef): Col[] {
  const cols: Col[] = [{ header: 'legacy_id', kind: 'legacy' }];
  for (const f of def.fields) {
    if (f.hidden || f.import === false || f.sensitive) continue;
    if (f.type === 'ref') cols.push({ header: f.key.replace(/_id$/, '') + '_name', field: f, kind: 'ref' });
    else if (f.type === 'money') cols.push({ header: f.key.replace(/_paise$/, '') + '_rupees', field: f, kind: 'money' });
    else if (f.type === 'group') for (const s of f.group!) cols.push({ header: `require_${s.key}`, field: f, sub: s.key, kind: 'group_bool' });
    else cols.push({ header: f.key, field: f, kind: 'plain' });
  }
  return cols;
}

/** Plain-language column title shown in the Excel template. Files may use either the title or the column key. */
function titleOf(c: Col): string {
  if (c.kind === 'legacy') return 'Your reference ID';
  const f = c.field!;
  if (c.sub) return `${f.label}: ${f.group!.find((g) => g.key === c.sub)!.label}`;
  return c.kind === 'money' ? `${f.label} (rupees)` : f.label;
}
const norm = (h: string) => h.toLowerCase().replace(/\*/g, '').replace(/\s+/g, ' ').trim();
/** Rewrites friendly titles to column keys; anything unrecognised is left as typed so it is reported by name. */
export function canonicalHeaders(headers: string[], cols: { header: string; title: string }[]): string[] {
  const m = new Map<string, string>();
  for (const c of cols) { m.set(norm(c.title), c.header); m.set(norm(c.header), c.header); }
  return headers.map((h) => m.get(norm(h)) ?? m.get(norm(h).replace('truck type', 'vehicle type')) ?? h); // templates downloaded before the rename
}
export const titledColumns = (def: MasterDef) => columnsFor(def).map((c) => ({ header: c.header, title: titleOf(c), required: !!c.field?.required }));

/** Header row, required columns highlighted, drop-downs for fixed choices. */
export function styleSheet(ws: ExcelJS.Worksheet, cols: { title: string; required?: boolean; choices?: string[] }[]) {
  ws.addRow(cols.map((c) => (c.required ? `${c.title} *` : c.title))).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  cols.forEach((c, i) => {
    const col = ws.getColumn(i + 1); col.numFmt = '@'; col.width = Math.max(18, c.title.length + 4); // text format keeps leading zeros
    if (c.required) ws.getCell(1, i + 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE8A3' } };
    if (c.choices?.length) { const l = ws.getColumn(i + 1).letter; (ws as any).dataValidations.add(`${l}2:${l}1000`, { type: 'list', allowBlank: true, formulae: [`"${c.choices.join(',')}"`] }); }
  });
}

export async function buildTemplate(entity: string, format: 'xlsx' | 'csv'): Promise<{ bytes: Buffer; filename: string; mime: string }> {
  const def = masterDef(entity);
  if (!def.importable) throw invalid({ master: 'This master cannot be imported' });
  const cols = columnsFor(def);
  if (format === 'csv') return { bytes: Buffer.from(cols.map((c) => c.header).join(',') + '\n'), filename: `${entity}_template.csv`, mime: 'text/csv' };
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('data');
  styleSheet(ws, cols.map((c) => ({ title: titleOf(c), required: !!c.field?.required,
    choices: c.field?.options?.map((o) => o.label) ?? (c.kind === 'group_enum' ? ['no', 'record_only', 'add_to_revenue'] : c.kind === 'group_bool' ? ['yes', 'no'] : undefined) })));
  const notes = wb.addWorksheet('notes');
  notes.addRow(['column', 'meaning', 'allowed values']);
  for (const c of cols) {
    const f = c.field;
    notes.addRow([titleOf(c), f ? `${f.label}${f.required ? ' (required)' : ''}${c.kind === 'ref' ? ' — enter the exact name of an existing, active record' : ''}${c.kind === 'money' ? ' — rupees' : ''}${f.type === 'datetime' ? ' — IST, YYYY-MM-DDTHH:mm' : ''}${f.type === 'date' ? ' — YYYY-MM-DD' : ''}` : 'Optional source-system key',
      f?.options ? f.options.map((o) => o.value).join(' | ') : c.kind === 'group_enum' ? 'no | record_only | add_to_revenue' : c.kind === 'group_bool' ? 'yes | no' : '']);
  }
  const out = Buffer.from(await wb.xlsx.writeBuffer());
  return { bytes: out, filename: `${entity}_template.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

/** Minimal RFC 4180 parser (quotes, embedded commas/newlines). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cur = ''; let q = false;
  const t = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cur); cur = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && t[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((c) => c !== '')) rows.push(row); row = []; }
    else cur += ch;
  }
  row.push(cur); if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

type Cell = string | number | boolean | null;
export async function readTable(bytes: Buffer): Promise<{ headers: string[]; rows: Cell[][]; fileErrors: string[] }> {
  if (bytes.length > MAX_IMPORT_BYTES) throw invalid({ file: 'File exceeds the 5 MB import limit' });
  const kind = sniff(bytes);
  if (!kind || !['xlsx', 'csv'].includes(kind.ext)) throw invalid({ file: 'Upload an .xlsx or .csv file' });
  if (kind.ext === 'csv') {
    const all = parseCsv(bytes.toString('utf8'));
    if (!all.length) throw invalid({ file: 'The file is empty' });
    if (all.length - 1 > MAX_ROWS) throw invalid({ file: `More than ${MAX_ROWS} rows` });
    return { headers: all[0].map((h) => h.trim()), rows: all.slice(1), fileErrors: [] };
  }
  const bad = await scanWorkbookZip(bytes);
  if (bad) throw invalid({ file: bad });
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes as any);
  const ws = wb.worksheets[0];
  if (!ws) throw invalid({ file: 'The workbook has no sheets' });
  if (ws.rowCount - 1 > MAX_ROWS) throw invalid({ file: `More than ${MAX_ROWS} rows` });
  const headers: string[] = []; ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { headers[i - 1] = String(c.value ?? '').trim(); });
  const rows: Cell[][] = []; const fileErrors: string[] = [];
  ws.eachRow({ includeEmpty: false }, (r, n) => {
    if (n === 1) return;
    const out: Cell[] = [];
    for (let i = 1; i <= headers.length; i++) {
      const v: any = r.getCell(i).value;
      if (v && typeof v === 'object' && !(v instanceof Date) && ('formula' in v || 'sharedFormula' in v)) { fileErrors.push(`Row ${n}, column ${headers[i - 1]}: formulas are not allowed`); out.push(null); }
      else if (v instanceof Date) out.push(v.toISOString().slice(0, 10));
      else if (v && typeof v === 'object' && 'richText' in v) out.push(v.richText.map((t: any) => t.text).join(''));
      else if (v && typeof v === 'object' && 'text' in v) out.push(String(v.text));
      else out.push(v === undefined ? null : (v as Cell));
    }
    rows.push(out);
  });
  return { headers, rows, fileErrors };
}

export const DANGEROUS = /^[=+\-@\t\r]/;
export async function findUnique(db: Db, entity: string, name: string): Promise<{ row?: Row; problem?: string }> {
  const def = masterDef(entity);
  // A place that exists in two states is written "Aurangabad, Bihar".
  const [n, st] = entity === 'place' && name.includes(',') ? [name.slice(0, name.lastIndexOf(',')).trim(), name.slice(name.lastIndexOf(',') + 1).trim()] : [name, ''];
  const r = await db.query(`select * from ${def.table} where lower(${def.nameField}::text) = lower($1) ${st ? 'and lower(state) = lower($2)' : 'and $2 = $2'} limit 2`, [n, st]);
  if (r.rows.length === 0) return { problem: `${def.label} "${name}" not found` };
  if (r.rows.length > 1) return { problem: `${def.label} "${name}" is ambiguous${entity === 'place' ? ' (add the state, like "Aurangabad, Bihar")' : ''}` };
  if (r.rows[0].status === 'archived') return { problem: `${def.label} "${name}" is blocked` };
  return { row: r.rows[0] };
}

/** A rate on file that would tie with this new one, stopping trips on the lane until someone picks: same lane, terms and start. */
export async function sameRate(db: Db, id: string): Promise<string | null> {
  const r = await db.query(
    `select r.line_ref from rate_lines r join rate_lines n on n.id = $1
      where r.id <> n.id and r.status = 'active' and r.approval_status <> 'rejected' and r.client_id = n.client_id
        and lower(r.business_type) is not distinct from lower(n.business_type) and lower(r.business_sub_type) is not distinct from lower(n.business_sub_type)
        and lower(r.vehicle_type) is not distinct from lower(n.vehicle_type) and r.origin_place_id is not distinct from n.origin_place_id and r.destination_place_id is not distinct from n.destination_place_id
        and r.vehicle_id is not distinct from n.vehicle_id and r.vendor_id is not distinct from n.vendor_id
        and r.applicable_from = n.applicable_from and r.activation_at = n.activation_at limit 1`, [id]);
  return r.rows[0] ? `This route is already on file as ${r.rows[0].line_ref} with the same terms and start date. Edit that rate instead.` : null;
}

async function toRaw(db: Db, def: MasterDef, cols: Col[], headers: string[], cells: Cell[]): Promise<{ raw: Row; errors: string[] }> {
  const raw: Row = {}; const errors: string[] = [];
  for (const c of cols) {
    const idx = headers.indexOf(c.header);
    if (idx < 0) continue;
    let v = cells[idx];
    if (v === null || v === '' || v === undefined) continue;
    if (typeof v === 'string') {
      v = v.trim();
      if (DANGEROUS.test(v) && !/^\+91\d{10}$/.test(v)) { errors.push(`${c.header}: values starting with = + - @ are not accepted`); continue; }
    }
    if (c.kind === 'legacy') raw.legacy_id = String(v);
    else if (c.kind === 'ref') {
      const r = await findUnique(db, c.field!.refEntity!, String(v));
      if (r.problem) errors.push(`${c.header}: ${r.problem}`); else raw[c.field!.key] = r.row!.id;
    } else if (c.kind === 'group_enum' || c.kind === 'group_bool') { (raw[c.field!.key] ??= {})[c.sub!] = v; }
    else if (c.kind === 'plain' && c.field!.type === 'datetime' && typeof v === 'number') errors.push(`${c.header}: enter IST text YYYY-MM-DDTHH:mm`);
    else if (c.field!.type === 'enum') raw[c.field!.key] = c.field!.options!.find((o) => o.label.toLowerCase() === String(v).toLowerCase())?.value ?? v;
    else {
      raw[c.field!.key] = c.kind === 'plain' && ['text', 'longtext'].includes(c.field!.type) ? v : typeof v === 'number' ? String(v) : v;
      const yr = c.kind === 'plain' && ['date', 'datetime'].includes(c.field!.type) && typeof v === 'string' ? Number(v.slice(0, 4)) : NaN;
      if (yr < 2000 || yr > 2100) errors.push(`${c.header}: ${v} looks like a placeholder date; enter the real date or leave it blank`);
    }
  }
  return { raw, errors };
}

export interface BatchResult { batchId: string; master: string; status: string; replayed: boolean; total: number; valid: number; errors: number; rows: { rowNo: number; ok: boolean; errors: string[]; action: string | null }[]; sourceAttachmentId: string | null; requiresApproval: boolean }

/** The stored preview of this exact file. One with problem rows is checked afresh: what it complained about (a missing client, a duplicate) may have been fixed since, and replaying the old errors left the file stuck. */
export async function priorPreview(db: Db, master: string, hash: string): Promise<Row | undefined> {
  const prior = (await db.query('select * from import_batches where master=$1 and source_hash=$2 for update', [master, hash])).rows[0];
  // a refused file was never imported, so sending it again is a new request and not a replay
  if (prior?.status === 'rejected') { await db.query(`update import_batches set source_hash=source_hash || ':' || id where id=$1`, [prior.id]); return undefined; }
  if (prior?.status !== 'previewed' || !prior.error_rows) return prior;
  await db.query(`update import_batches set status='rejected', reject_reason=$2, source_hash=source_hash || ':' || id where id=$1`, [prior.id, RECHECKED]);
  return undefined;
}
export const RECHECKED = 'the same file was uploaded again and checked afresh';
export async function previewImport(db: Db, actor: Actor, p: { master: string; filename: string; bytes: Buffer }): Promise<BatchResult> {
  const def = masterDef(p.master);
  if (!def.importable) throw invalid({ master: 'This master cannot be imported' });
  if (!canImport(actor, p.master)) requireAbility(actor, def.writeAbility); // each row is then checked for Add or Edit on its own
  const hash = sha256(p.bytes);
  const prior = await priorPreview(db, p.master, hash);
  if (prior) return summarise(db, prior, true);
  const cols = columnsFor(def);
  const t = await readTable(p.bytes);
  t.headers = canonicalHeaders(t.headers, titledColumns(def));
  const known = new Set(cols.map((c) => c.header));
  const unknown = t.headers.filter((h) => h && !known.has(h));
  if (unknown.length) throw invalid({ file: `Unknown or not-importable columns: ${unknown.join(', ')}` });
  const missing = cols.filter((c) => c.field?.required && !t.headers.includes(c.header)).map((c) => c.header);
  if (missing.length) throw invalid({ file: `Missing required columns: ${missing.join(', ')}` });

  const seen = new Map<string, number>(); const lanes = new Map<string, number>();
  const results: { n: number; raw: Row; ok: boolean; errors: string[]; action: 'create' | 'update' | 'unchanged' | null; legacy: string | null }[] = [];
  let fe = 0;
  for (let i = 0; i < t.rows.length; i++) {
    const n = i + 2;
    const errs: string[] = t.fileErrors.filter((e) => e.startsWith(`Row ${n},`));
    const { raw, errors } = await toRaw(db, def, cols, t.headers, t.rows[i]);
    errs.push(...errors);
    const key = String(raw[def.nameField] ? `${raw.business_type_id ?? ''}|${raw[def.nameField]}` : '').toLowerCase(); // a sub type name repeats across types
    if (key) { if (seen.has(key)) errs.push(`Duplicate of row ${seen.get(key)} in this file`); else seen.set(key, n); }
    const legacy = raw.legacy_id ? String(raw.legacy_id) : null;
    // A known source key means this row refers to a record we already hold: it is an update (or unchanged), never a second record.
    const known = legacy ? (await db.query(`select id, revision from ${def.table} where legacy_id=$1 limit 1`, [legacy])).rows[0] : undefined;
    let action: 'create' | 'update' | 'unchanged' | null = null;
    // A new client with no "require_" column filled starts with every trip field required, the same as the form.
    if (!known && p.master === 'client') raw.mandatory_fields ??= Object.fromEntries(MANDATORY.filter((m) => !['container_number', 'seal_number', 'gate_in', 'gate_out', ...NEVER_REQUIRED].includes(m.key)).map((m) => [m.key, true]));
    if (!errs.length && !known && p.master === 'rate_line') {
      const lane = JSON.stringify(['client_id', 'business_type', 'business_sub_type', 'vehicle_type', 'origin_place_id', 'destination_place_id', 'vehicle_id', 'vendor_id', 'applicable_from'].map((k) => String(raw[k] ?? '').toLowerCase()));
      if (lanes.has(lane)) errs.push(`Same origin, destination and terms as row ${lanes.get(lane)}`); else lanes.set(lane, n);
    }
    if (!errs.length) {
      await db.query('savepoint dry');
      try {
        if (known) { const after = await updateRecord(db, actor, p.master, known.id, { ...raw, legacy_id: undefined }); action = after.revision === known.revision ? 'unchanged' : 'update'; }
        else {
          const made = await createRecord(db, actor, p.master, raw); action = 'create';
          const clash = p.master === 'rate_line' ? await sameRate(db, made.id) : null;
          if (clash) errs.push(clash);
        }
      }
      catch (e) {
        if (e instanceof AppError) errs.push(...(Object.keys(e.fields).length ? Object.entries(e.fields).map(([k, m]) => `${k}: ${m}`) : [e.message]));
        else throw e;
      } finally { await db.query('rollback to savepoint dry'); }
    }
    fe += errs.length ? 1 : 0;
    results.push({ n, raw, ok: errs.length === 0, errors: errs, action: errs.length ? null : action, legacy });
  }
  const b = (await db.query(
    `insert into import_batches (org_id, master, filename, source_hash, total_rows, valid_rows, error_rows, created_by, requires_approval) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning *`,
    [actor.orgId, p.master, p.filename.slice(0, 200), hash, results.length, results.length - fe, fe, actor.employeeId, actor.role === 'invoicing'])).rows[0];
  for (const r of results) await db.query('insert into import_rows (org_id, batch_id, row_no, raw, ok, errors, action, legacy_id) values ($1,$2,$3,$4,$5,$6,$7,$8)', [actor.orgId, b.id, r.n, JSON.stringify(r.raw), r.ok, JSON.stringify(r.errors), r.action, r.legacy]);
  await saveAttachment(db, actor, { ownerType: 'import_batch', ownerId: b.id, kind: 'import_source', filename: p.filename, bytes: p.bytes }); // keep the exact source file with the batch
  await audit(db, actor, { entityType: 'import_batch', entityId: b.id, action: 'preview', detail: { master: p.master, hash, total: results.length, errors: fe } });
  return summarise(db, b, false);
}

export async function summarise(db: Db, b: Row, replayed: boolean): Promise<BatchResult> {
  const rows = (await db.query('select row_no, ok, errors, action from import_rows where batch_id=$1 order by row_no', [b.id])).rows;
  const src = (await db.query(`select id from attachments where owner_type='import_batch' and owner_id=$1 and kind='import_source' limit 1`, [b.id])).rows[0];
  return { batchId: b.id, master: b.master, status: b.status, replayed, total: b.total_rows, valid: b.valid_rows, errors: b.error_rows, rows: rows.map((r) => ({ rowNo: r.row_no, ok: r.ok, errors: r.errors, action: r.action })), sourceAttachmentId: src?.id ?? null, requiresApproval: !!b.requires_approval };
}

/** Idempotent: committing a committed batch (or replaying the same file) returns the stored result and writes nothing. */
export async function commitImport(db: Db, actor: Actor, batchId: string, opts: { skipBad?: boolean } = {}): Promise<BatchResult> {
  const b = (await db.query('select * from import_batches where id=$1 for update', [batchId])).rows[0];
  if (!b) throw notFound('Batch not found');
  const def = masterDef(b.master);
  if (b.requires_approval) { // owner decision: a batch uploaded by Invoicing is applied only after a different Finance Head approves it
    requireAbility(actor, 'import.approve');
    if (isSelf(actor, b.created_by)) throw forbidden('The uploader cannot approve their own import');
  } else if (!canImport(actor, def.entity)) requireAbility(actor, def.writeAbility);
  if (b.status === 'committed') return summarise(db, b, true);
  if (b.status === 'rejected') throw conflict(`This upload was rejected: ${b.reject_reason}. Correct the file and upload it again.`);
  if (opts.skipBad && !b.valid_rows) throw conflict('Every row has a problem; there is nothing to import.');
  if (b.error_rows > 0 && !opts.skipBad) throw conflict(`${b.error_rows} problem row(s). Fix the file and upload a corrected version; nothing was imported.`);
  const rows = (await db.query('select * from import_rows where batch_id=$1 and ok order by row_no', [batchId])).rows;
  for (const r of rows) {
    const rid = `import:${batchId}:${r.row_no}`;
    if (r.action === 'unchanged') continue;
    if (r.action === 'update') {
      const known = (await db.query(`select id from ${def.table} where legacy_id=$1 limit 1`, [r.legacy_id])).rows[0];
      if (!known) throw conflict(`Row ${r.row_no}: the record to update no longer exists. Upload the file again.`);
      await updateRecord(db, actor, b.master, known.id, { ...r.raw, legacy_id: undefined }, { requestId: rid, reason: `Import ${b.filename}`, approvedImport: !!b.requires_approval });
      await db.query('update import_rows set entity_id=$2 where id=$1', [r.id, known.id]);
      continue;
    }
    const created = await createRecord(db, actor, b.master, r.raw, { requestId: rid, approvedImport: !!b.requires_approval });
    const clash = b.master === 'rate_line' ? await sameRate(db, created.id) : null; // added since the preview, by another file or the form
    if (clash) throw conflict(`Row ${r.row_no}: ${clash} Nothing was imported.`);
    await db.query('update import_rows set entity_id=$2 where id=$1', [r.id, created.id]);
  }
  await db.query(`update import_batches set status='committed', committed_by=$2::uuid, committed_at=now(), approved_by = case when requires_approval then $2::uuid end, approved_at = case when requires_approval then now() end where id=$1`, [batchId, actor.employeeId]);
  await audit(db, actor, { entityType: 'import_batch', entityId: batchId, action: 'commit', from: 'previewed', to: 'committed', detail: { master: b.master, created: rows.filter((r) => r.action === 'create').length, updated: rows.filter((r) => r.action === 'update').length } });
  return summarise(db, { ...b, status: 'committed' }, false);
}

/** The approver's "no": the same people who may approve, never the uploader (the Administrator aside). */
export async function rejectImport(db: Db, actor: Actor, batchId: string, reason: string): Promise<void> {
  requireAbility(actor, 'import.approve');
  const b = (await db.query('select * from import_batches where id=$1 for update', [batchId])).rows[0];
  if (!b) throw notFound('Batch not found');
  if (!b.requires_approval || b.status !== 'previewed') throw conflict('This upload is not waiting for approval');
  if (isSelf(actor, b.created_by)) throw forbidden('The uploader cannot reject their own import');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  await db.query(`update import_batches set status='rejected', reject_reason=$2 where id=$1`, [batchId, reason.trim()]);
  await audit(db, actor, { entityType: 'import_batch', entityId: batchId, action: 'reject', from: 'previewed', to: 'rejected', reason: reason.trim() });
}

export async function listBatches(db: Db, actor: Actor) {
  requireAbility(actor, 'master.read');
  return (await db.query(`select * from import_batches where master <> 'daily_trips' or created_by = $1 or $2 order by created_at desc`, [actor.employeeId, actor.role === 'administrator'])).rows;
}

export { IMPORT_ORDER, MASTERS, CHARGES, MANDATORY, paiseToRupees };
