// CSV/Excel import of pre-go-live history: old trips (read-only records) and opening balances (one ledger entry per party).
// Same batch model as the master import: preview writes nothing but the batch, commit is all-or-nothing and replay-safe.
import ExcelJS from 'exceljs';
import type { Db } from './db';
import { type Actor, requireAbility } from './access';
import { conflict, invalid, notFound } from './errors';
import { audit } from './audit';
import { sha256 } from './crypto';
import { saveAttachment } from './files';
import { commitImport, previewImport, readTable, summarise, findUnique, DANGEROUS, type BatchResult } from './imports';
import { postLedger } from './ledger';
import { rupeesToPaise } from './money';
import { isValidDate, istDate } from './time';

interface Col { h: string; req?: boolean; note: string }
export const HISTORY = {
  historic_trips: {
    label: 'Old trips (history)',
    cols: [
      { h: 'lr_no', req: true, note: 'LR number from the old system; must be new' }, { h: 'trip_date', req: true, note: 'YYYY-MM-DD' },
      { h: 'client_name', req: true, note: 'Client name as text' }, { h: 'vendor_name', note: 'Vendor name as text' }, { h: 'vehicle_no', note: 'Vehicle number' },
      { h: 'from_place', note: 'Origin' }, { h: 'to_place', note: 'Destination' }, { h: 'tonnes', note: 'Number above 0' },
      { h: 'freight_rupees', note: 'Billed freight, rupees' }, { h: 'vendor_cost_rupees', note: 'Vendor cost, rupees' }, { h: 'advance_rupees', note: 'Advance paid, rupees' },
      { h: 'status', note: 'Free text, e.g. delivered, billed, paid' }, { h: 'legacy_id', note: 'Key in the old system' },
    ] as Col[],
    example: ['OLD-0001', '2026-03-14', 'Sample Client', 'Sample Vendor', 'DL01AB1234', 'Delhi', 'Jaipur', '25.5', '48000.00', '41000.00', '15000.00', 'delivered', 'A-1'],
  },
  opening_balances: {
    label: 'Opening balances (clients and vendors)',
    cols: [
      { h: 'party_type', req: true, note: 'client or vendor' }, { h: 'party_name', req: true, note: 'Exact name of an existing, active client or vendor' },
      { h: 'as_on_date', req: true, note: 'YYYY-MM-DD, balance date' }, { h: 'amount_rupees', req: true, note: 'Outstanding rupees: a client owes us / we owe the vendor is positive; a credit is negative' },
      { h: 'note', note: 'Free text' },
    ] as Col[],
    example: ['client', 'Existing Client Name', '2026-12-31', '125000.00', 'Closing balance from old books'],
  },
};
export type HistoryKind = keyof typeof HISTORY;
export const isHistoryKind = (k: string): k is HistoryKind => k in HISTORY;

export async function historyTemplate(kind: HistoryKind, format: 'xlsx' | 'csv') {
  const d = HISTORY[kind]; const head = d.cols.map((c) => c.h);
  if (format === 'csv') return { bytes: Buffer.from(head.join(',') + '\n'), filename: `${kind}_template.csv`, mime: 'text/csv' };
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('data'); ws.addRow(head).font = { bold: true };
  head.forEach((_h, i) => { ws.getColumn(i + 1).numFmt = '@'; ws.getColumn(i + 1).width = 22; });
  const n = wb.addWorksheet('notes'); n.addRow(['column', 'meaning', 'example']);
  d.cols.forEach((c, i) => n.addRow([c.h, `${c.note}${c.req ? ' (required)' : ''}`, d.example[i]]));
  return { bytes: Buffer.from(await wb.xlsx.writeBuffer()), filename: `${kind}_template.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

const txt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

export async function previewAny(db: Db, actor: Actor, p: { master: string; filename: string; bytes: Buffer }, now = new Date()): Promise<BatchResult> {
  if (!isHistoryKind(p.master)) return previewImport(db, actor, p);
  const kind = p.master; const def = HISTORY[kind];
  requireAbility(actor, 'import.history');
  const hash = sha256(p.bytes);
  const prior = (await db.query('select * from import_batches where master=$1 and source_hash=$2', [kind, hash])).rows[0];
  if (prior) return summarise(db, prior, true);
  const t = await readTable(p.bytes);
  const known = new Set(def.cols.map((c) => c.h));
  const unknown = t.headers.filter((h) => h && !known.has(h));
  if (unknown.length) throw invalid({ file: `Unknown columns: ${unknown.join(', ')}` });
  const missing = def.cols.filter((c) => c.req && !t.headers.includes(c.h)).map((c) => c.h);
  if (missing.length) throw invalid({ file: `Missing required columns: ${missing.join(', ')}` });
  const today = istDate(now);
  const seen = new Map<string, number>();
  const out: { n: number; raw: Record<string, any>; errors: string[] }[] = [];
  for (let i = 0; i < t.rows.length; i++) {
    const n = i + 2; const errors: string[] = t.fileErrors.filter((e) => e.startsWith(`Row ${n},`));
    const raw: Record<string, any> = {};
    for (const c of def.cols) {
      const idx = t.headers.indexOf(c.h); const v = idx < 0 ? '' : txt(t.rows[i][idx]);
      if (v && DANGEROUS.test(v) && !(c.h === 'amount_rupees' && /^-\d+(\.\d+)?$/.test(v))) { errors.push(`${c.h}: values starting with = + - @ are not accepted`); continue; }
      if (c.req && !v) errors.push(`${c.h}: required`);
      if (v) raw[c.h] = v;
    }
    const date = (k: string) => { if (raw[k] && (!isValidDate(raw[k]) || raw[k] > today || raw[k] < '2000-01-01')) errors.push(`${k}: enter a real date YYYY-MM-DD, not in the future`); };
    const money = (k: string, signed = false) => {
      if (!raw[k]) return; const neg = signed && raw[k].startsWith('-'); const p = rupeesToPaise(neg ? raw[k].slice(1) : raw[k]);
      if (p === null) errors.push(`${k}: enter rupees like 1234.50`); else raw[k.replace('_rupees', '_paise')] = String(neg ? -p : p);
    };
    if (kind === 'historic_trips') {
      date('trip_date'); ['freight_rupees', 'vendor_cost_rupees', 'advance_rupees'].forEach((k) => money(k));
      if (raw.tonnes && !(/^\d{1,7}(\.\d{1,3})?$/.test(raw.tonnes) && Number(raw.tonnes) > 0)) errors.push('tonnes: enter a number above 0 (up to 3 decimals)');
      if (raw.lr_no) {
        const k = raw.lr_no.toLowerCase();
        if (seen.has(k)) errors.push(`lr_no: duplicate of row ${seen.get(k)} in this file`); else seen.set(k, n);
        if ((await db.query(`select 1 from historic_trips where lower(lr_no)=$1 union all select 1 from trips where lower(lr_no)=$1 or lower(hard_lr_ref)=$1`, [k])).rowCount) errors.push(`lr_no: ${raw.lr_no} already exists`);
      }
    } else {
      date('as_on_date'); money('amount_rupees', true);
      if (raw.party_type && !['client', 'vendor'].includes(raw.party_type)) errors.push('party_type: use client or vendor');
      if (raw.amount_paise !== undefined && BigInt(raw.amount_paise) === 0n) errors.push('amount_rupees: a zero balance needs no entry');
      if (['client', 'vendor'].includes(raw.party_type) && raw.party_name) {
        const r = await findUnique(db, raw.party_type, raw.party_name);
        if (r.problem) errors.push(`party_name: ${r.problem}`);
        else {
          raw.party_id = r.row!.id;
          const k = `${raw.party_type}:${raw.party_id}`;
          if (seen.has(k)) errors.push(`party_name: duplicate of row ${seen.get(k)} in this file`); else seen.set(k, n);
          if ((await db.query('select 1 from ledger_entries where source_key=$1', [`opening:${k}`])).rowCount) errors.push('party_name: an opening balance was already posted for this party');
        }
      }
    }
    out.push({ n, raw, errors });
  }
  const bad = out.filter((r) => r.errors.length).length;
  const b = (await db.query(`insert into import_batches (org_id, master, filename, source_hash, total_rows, valid_rows, error_rows, created_by, requires_approval) values ($1,$2,$3,$4,$5,$6,$7,$8,false) returning *`,
    [actor.orgId, kind, p.filename.slice(0, 200), hash, out.length, out.length - bad, bad, actor.employeeId])).rows[0];
  for (const r of out) await db.query('insert into import_rows (org_id, batch_id, row_no, raw, ok, errors, action, legacy_id) values ($1,$2,$3,$4,$5,$6,$7,$8)',
    [actor.orgId, b.id, r.n, JSON.stringify(r.raw), !r.errors.length, JSON.stringify(r.errors), r.errors.length ? null : 'create', r.raw.legacy_id ?? null]);
  await saveAttachment(db, actor, { ownerType: 'import_batch', ownerId: b.id, kind: 'import_source', filename: p.filename, bytes: p.bytes });
  await audit(db, actor, { entityType: 'import_batch', entityId: b.id, action: 'preview', detail: { master: kind, hash, total: out.length, errors: bad } });
  return summarise(db, b, false);
}

/** Idempotent like commitImport. A batch with any problem row writes nothing. */
export async function commitAny(db: Db, actor: Actor, batchId: string): Promise<BatchResult> {
  const b = (await db.query('select * from import_batches where id=$1 for update', [batchId])).rows[0];
  if (!b) throw notFound('Batch not found');
  if (!isHistoryKind(b.master)) return commitImport(db, actor, batchId);
  requireAbility(actor, 'import.history');
  if (b.master === 'opening_balances') requireAbility(actor, 'import.approve'); // posting money: Finance Head only
  if (b.status === 'committed') return summarise(db, b, true);
  if (b.error_rows > 0) throw conflict(`${b.error_rows} problem row(s). Fix the file and upload a corrected version; nothing was imported.`);
  const rows = (await db.query('select * from import_rows where batch_id=$1 and ok order by row_no', [batchId])).rows;
  for (const r of rows) {
    const v = r.raw;
    if (b.master === 'historic_trips') {
      const x = await db.query(`insert into historic_trips (org_id, lr_no, trip_date, client_name, vendor_name, vehicle_no, from_place, to_place, tonnes, freight_paise, vendor_cost_paise, advance_paise, status, legacy_id, batch_id, created_by)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
        [actor.orgId, v.lr_no, v.trip_date, v.client_name, v.vendor_name ?? null, v.vehicle_no ?? null, v.from_place ?? null, v.to_place ?? null, v.tonnes ?? null, v.freight_paise ?? null, v.vendor_cost_paise ?? null, v.advance_paise ?? null, v.status ?? null, v.legacy_id ?? null, batchId, actor.employeeId]);
      await db.query('update import_rows set entity_id=$2 where id=$1', [r.id, x.rows[0].id]);
    } else {
      const posted = await postLedger(db, actor, { party: v.party_type, partyId: v.party_id, type: 'balance_adjustment', amount: BigInt(v.amount_paise), key: `opening:${v.party_type}:${v.party_id}` });
      if (!posted) throw conflict(`Row ${r.row_no}: an opening balance was already posted for this party. Upload the file again.`);
      await db.query('update import_rows set entity_id=$2 where id=$1', [r.id, v.party_id]);
      await audit(db, actor, { entityType: v.party_type, entityId: v.party_id, action: 'opening_balance', detail: { as_on: v.as_on_date, batch: batchId, row: r.row_no } });
    }
  }
  await db.query(`update import_batches set status='committed', committed_by=$2, committed_at=now() where id=$1`, [batchId, actor.employeeId]);
  await audit(db, actor, { entityType: 'import_batch', entityId: batchId, action: 'commit', from: 'previewed', to: 'committed', detail: { master: b.master, created: rows.length } });
  return summarise(db, { ...b, status: 'committed' }, false);
}

export async function listHistoricTrips(db: Db, actor: Actor, q: string) {
  requireAbility(actor, 'import.history');
  const like = `%${q.trim().replace(/[%_\\]/g, '\\$&')}%`;
  return (await db.query(`select lr_no, trip_date::text, client_name, vendor_name, vehicle_no, from_place, to_place, tonnes::text, freight_paise::text, vendor_cost_paise::text, advance_paise::text, status
    from historic_trips where lr_no ilike $1 or client_name ilike $1 or vendor_name ilike $1 or vehicle_no ilike $1 order by trip_date desc, lr_no limit 500`, [like])).rows;
}
