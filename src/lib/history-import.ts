// CSV/Excel import of pre-go-live history: old trips (read-only records) and opening balances (one ledger entry per party).
// Same batch model as the master import: preview writes nothing but the batch, commit is all-or-nothing and replay-safe.
import ExcelJS from 'exceljs';
import type { Db } from './db';
import { type Actor, clientInScope, requireAbility, notOwner, can } from './access';
import { conflict, invalid, notFound } from './errors';
import { audit } from './audit';
import { sha256 } from './crypto';
import { saveAttachment } from './files';
import { commitImport, previewImport, priorPreview, readTable, summarise, findUnique, DANGEROUS, type BatchResult, canonicalHeaders, titledColumns, styleSheet } from './imports';
import { postLedger } from './ledger';
import { rupeesToPaise } from './money';
import { isValidDate, istDate } from './time';
import { CHARGES, IMPORT_ORDER, MASTERS, addAbility } from './masters/registry';
import { cleanTripInput, saveRequisition, type TripInput } from './trips';
import { holdMessage, holdsFor, podRevenueHold } from './podhold';
import { effectiveBillingVendorId } from './eligibility';

const EXTRA_COLS = ['consignor_address', 'consignor_gstin', 'consignee_address', 'consignee_gstin', 'shipment_ref', 'goods_invoice_number', 'goods_invoice_date', 'eway_bill', 'eway_valid_date', 'container_number', 'seal_number', 'gate_in', 'gate_out'];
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
  daily_trips: {
    label: 'Daily trips (creates requisition drafts)',
    cols: [
      { h: 'hard_lr_ref', req: true, note: 'Hard-copy LR reference; must be new' }, { h: 'trip_date', req: true, note: 'YYYY-MM-DD' },
      { h: 'client_name', req: true, note: 'Exact name of an active client in your scope' }, { h: 'vehicle_no', req: true, note: 'Exact vehicle number from the Vehicle Master' },
      { h: 'from_place', req: true, note: 'Exact place name of the origin' }, { h: 'to_place', req: true, note: 'Exact place name of the destination' }, { h: 'consignee', req: true, note: 'Consignee name' }, { h: 'tonnes', req: true, note: 'Above 0, up to 3 decimals' },
      { h: 'category', note: 'cement or non_cement' }, { h: 'transit_days', note: 'Delivery days (TAT); needed before the requisition can be submitted' }, { h: 'driver_name', note: 'Exact driver name from the Driver Master' },
      { h: 'goods_description', note: 'One goods line' }, { h: 'goods_packages', note: 'Packages' }, { h: 'goods_gross_kg', note: 'Gross kg' }, { h: 'goods_net_kg', note: 'Net kg, not above gross' },
      ...EXTRA_COLS.map((k) => ({ h: k, note: 'Optional trip detail' })),
      ...CHARGES.map((c) => ({ h: `charge_${c.key}`, note: `${c.label} charge, rupees (a cost)` })),
      ...CHARGES.map((c) => ({ h: `claim_${c.key}`, note: `${c.label} billable to the client, rupees; leave empty if not billable` })),
    ] as Col[],
    example: ['LR-12345', '2026-12-24', 'Sample Client', 'DL01AB1234', 'Delhi', 'Jaipur', 'Sample Consignee', '25.5', 'cement', '2', '', 'Cement bags', '500', '25500', '25400',
      ...EXTRA_COLS.map(() => ''), ...CHARGES.map(() => ''), ...CHARGES.map(() => '')],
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
/** Daily trips are entered by the executive who will submit them; the other kinds are Finance / Administrator work. */
export const kindAbility = (k: string) => (k === 'daily_trips' ? 'trip.create' as const : 'import.history' as const);
export const isHistoryKind = (k: string): k is HistoryKind => k in HISTORY;

const titled = (kind: HistoryKind) => HISTORY[kind].cols.map((c) => ({ header: c.h, title: c.h.replace(/_rupees$/, ' (rupees)').replace(/_/g, ' ').replace(/^lr\b/, 'LR').replace(/^./, (x) => x.toUpperCase()), required: !!c.req }));

/** Works out what a file holds from its column headings: every heading known, every required one present, most matches wins. */
export async function detectKind(actor: Actor, bytes: Buffer): Promise<string> {
  const t = await readTable(bytes);
  const candidates = [
    ...IMPORT_ORDER.filter((e) => can(actor, MASTERS[e].writeAbility) || can(actor, addAbility(MASTERS[e]))).map((e) => ({ key: e, cols: titledColumns(MASTERS[e]) })),
    ...(Object.keys(HISTORY) as HistoryKind[]).filter((k) => can(actor, kindAbility(k))).map((k) => ({ key: k as string, cols: titled(k) })),
  ];
  let best: { key: string; score: number } | undefined, tie = false;
  for (const c of candidates) {
    const got = canonicalHeaders(t.headers, c.cols).filter(Boolean); const known = new Set(c.cols.map((x) => x.header));
    if (got.some((x) => !known.has(x)) || c.cols.some((x) => x.required && !got.includes(x.header))) continue;
    const score = got.length / c.cols.length;
    if (!best || score > best.score) { best = { key: c.key, score }; tie = false; } else if (score === best.score) tie = true;
  }
  if (!best || tie) throw invalid({ file: 'Could not tell what this file holds from its column headings. Choose the type above, or start from its template.' });
  return best.key;
}

export async function historyTemplate(kind: HistoryKind, format: 'xlsx' | 'csv') {
  const d = HISTORY[kind]; const head = d.cols.map((c) => c.h);
  if (format === 'csv') return { bytes: Buffer.from(head.join(',') + '\n'), filename: `${kind}_template.csv`, mime: 'text/csv' };
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('data'); styleSheet(ws, titled(kind));
  const n = wb.addWorksheet('notes'); n.addRow(['column', 'meaning', 'example']);
  d.cols.forEach((c, i) => n.addRow([c.h, `${c.note}${c.req ? ' (required)' : ''}`, d.example[i]]));
  return { bytes: Buffer.from(await wb.xlsx.writeBuffer()), filename: `${kind}_template.xlsx`, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

const txt = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

export async function previewAny(db: Db, actor: Actor, p: { master: string; filename: string; bytes: Buffer }, now = new Date()): Promise<BatchResult> {
  if (p.master === 'auto') p = { ...p, master: await detectKind(actor, p.bytes) };
  if (!isHistoryKind(p.master)) return previewImport(db, actor, p);
  const kind = p.master; const def = HISTORY[kind];
  requireAbility(actor, kindAbility(kind));
  const hash = sha256(p.bytes);
  const prior = await priorPreview(db, kind, hash);
  if (prior) return summarise(db, prior, true);
  const t = await readTable(p.bytes);
  t.headers = canonicalHeaders(t.headers, titled(kind));
  const known = new Set(def.cols.map((c) => c.h));
  const unknown = t.headers.filter((h) => h && !known.has(h) && h !== 'portal_lr_ref'); // an old template may still carry the removed load number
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
    if (kind === 'daily_trips') await dailyRow(db, actor, raw, errors, seen, n);
    else if (kind === 'historic_trips') {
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
export async function commitAny(db: Db, actor: Actor, batchId: string, opts: { skipBad?: boolean } = {}): Promise<BatchResult> {
  const b = (await db.query('select * from import_batches where id=$1 for update', [batchId])).rows[0];
  if (!b) throw notFound('Batch not found');
  if (!isHistoryKind(b.master)) return commitImport(db, actor, batchId, opts);
  requireAbility(actor, kindAbility(b.master));
  if (b.master === 'daily_trips' && notOwner(actor, b.created_by)) throw conflict('Only the person who uploaded this file can create its requisitions');
  if (b.master === 'opening_balances') requireAbility(actor, 'import.approve'); // posting money: Finance Head only
  if (b.status === 'committed') return summarise(db, b, true);
  const skip = opts.skipBad && b.master === 'daily_trips' && b.valid_rows > 0; // money and history files stay all-or-nothing
  if (b.error_rows > 0 && !skip) throw conflict(`${b.error_rows} problem row(s). Fix the file and upload a corrected version; nothing was imported.`);
  const rows = (await db.query('select * from import_rows where batch_id=$1 and ok order by row_no', [batchId])).rows;
  for (const r of rows) {
    const v = r.raw;
    if (b.master === 'daily_trips') {
      // the same service as the manual form: hard-copy LR uniqueness, client scope, pump-rate gate. Drafts only: submit, review and LR issue follow the normal approvals.
      const t = await saveRequisition(db, actor, v.trip as TripInput);
      await db.query('update import_rows set entity_id=$2 where id=$1', [r.id, t.id]);
    } else if (b.master === 'historic_trips') {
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

/** Resolves names to ids, builds the exact input the manual form sends, and runs the same format checks. Writes nothing. */
async function dailyRow(db: Db, actor: Actor, raw: Record<string, any>, errors: string[], seen: Map<string, number>, n: number) {
  const ref = async (entity: string, col: string, val?: string) => { if (!val) return null; const r = await findUnique(db, entity, val); if (r.problem) { errors.push(`${col}: ${r.problem}`); return null; } return r.row!; };
  const client = await ref('client', 'client_name', raw.client_name); const vehicle = await ref('vehicle', 'vehicle_no', raw.vehicle_no);
  const from = await ref('place', 'from_place', raw.from_place); const to = await ref('place', 'to_place', raw.to_place); const driver = await ref('driver', 'driver_name', raw.driver_name);
  if (client && !clientInScope(actor, client.id)) errors.push('client_name: this client is outside your assigned scope');
  // the same POD hold as the manual form, shown on the row; saving checks it again, so a batch that crosses the limit later creates nothing
  if (client && vehicle) for (const h of holdsFor(await podRevenueHold(db, actor.orgId), client.id, effectiveBillingVendorId(vehicle as any))) errors.push(holdMessage(h, actor));
  if (raw.trip_date && isValidDate(raw.trip_date) && raw.trip_date < '2000-01-01') errors.push('trip_date: enter the real trip date');
  const input: TripInput = {
    hard_lr_ref: raw.hard_lr_ref, trip_date: raw.trip_date, client_id: client?.id, vehicle_id: vehicle?.id, driver_id: driver?.id,
    origin_place_id: from?.id, destination_place_id: to?.id, consignee: raw.consignee, tonnes: raw.tonnes, category: raw.category, transit_days: raw.transit_days,
    goods: raw.goods_description || raw.goods_packages || raw.goods_gross_kg || raw.goods_net_kg ? [{ description: raw.goods_description, packages: raw.goods_packages, gross_kg: raw.goods_gross_kg, net_kg: raw.goods_net_kg }] : [],
    extra: Object.fromEntries(EXTRA_COLS.filter((k) => raw[k]).map((k) => [k, raw[k]])),
    charges: Object.fromEntries(CHARGES.flatMap((c) => [[c.key, raw[`charge_${c.key}`]], [`claim.${c.key}`, raw[`claim_${c.key}`]]]).filter(([, v]) => v)),
  };
  if (Object.keys(input.charges as object).length && !can(actor, 'trip.cost.view')) errors.push('charges: the Operations Manager enters these when approving. Leave the charge and claim columns empty');
  const { e } = cleanTripInput(input);
  for (const [k, m] of Object.entries(e)) if (!(k.endsWith('_id') && !input[k]) ) errors.push(`${k.replace(/^charges\.claim\./, 'claim_').replace(/^charges\./, 'charge_').replace(/^extra\./, '').replace(/^goods\.0\./, 'goods_')}: ${m}`);
  if (raw.hard_lr_ref) {
    const k = raw.hard_lr_ref.toLowerCase();
    if (seen.has(k)) errors.push(`hard_lr_ref: duplicate of row ${seen.get(k)} in this file`); else seen.set(k, n);
    if ((await db.query(`select 1 from trips where lower(hard_lr_ref)=$1 or lower(coalesce(lr_no,''))=$1 union all select 1 from historic_trips where lower(lr_no)=$1`, [k])).rowCount) errors.push(`hard_lr_ref: ${raw.hard_lr_ref} already exists on another trip`);
  }
  const route = from && to ? (await db.query(`select id from routes where origin_place_id=$1 and destination_place_id=$2 and status='active' limit 1`, [from.id, to.id])).rows[0] : undefined; // no lane yet means no earlier trip on it
  if (vehicle && route && isValidDate(raw.trip_date ?? "") && raw.consignee) { // the same sheet re-uploaded with an edited LR reference
    const k = `${vehicle.id}|${raw.trip_date}|${route.id}|${raw.consignee.toLowerCase()}`;
    if (seen.has(k)) errors.push(`vehicle_no: same vehicle, date, route and consignee as row ${seen.get(k)}`); else seen.set(k, n);
    const dup = (await db.query(`select hard_lr_ref from trips where vehicle_id=$1 and trip_date=$2 and route_id=$3 and lower(consignee)=lower($4) and status <> 'cancelled' limit 1`, [vehicle.id, raw.trip_date, route.id, raw.consignee])).rows[0];
    if (dup) errors.push(`vehicle_no: a trip with this vehicle, date, route and consignee already exists (hard-copy LR ${dup.hard_lr_ref})`);
  }
  raw.legacy_id = raw.hard_lr_ref; raw.trip = input;
}
