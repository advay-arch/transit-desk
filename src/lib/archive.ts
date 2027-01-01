// Phase 4B: local archive workflow for an outgoing financial year. Finance (or Admin) packages it; Finance verifies the company-local archive and backup;
// the Administrator explicitly approves removal. Cleanup here is a DRY RUN only: nothing is deleted and real removal is disabled in this phase.
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createHash, createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import type { Db } from './db';
import { type Actor, can, requireAbility, isLimited } from './access';
import { audit } from './audit';
import { conflict, forbidden, invalid, notFound } from './errors';
import { getObject } from './objectstore';
import { fyOf, istDate } from './time';
import { fyRange } from './retention';
import { invoiceBalance } from './invoices';
import { tripVisible, redactTrip } from './trips';

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export const archiveRoot = () => resolve(process.env.STORAGE_DIR ?? '.storage', 'archive');
const FY = /^\d{4}-\d{2}$/;
/** Archive data files and proofs are encrypted at rest (AES-256-GCM). ARCHIVE_ENC_KEY (64 hex) if set, otherwise a key derived from BANK_ENC_KEY for this purpose only. manifest.json stays readable: it holds names, hashes and counts. */
function archiveKey(): Buffer {
  const k = process.env.ARCHIVE_ENC_KEY; if (k) { if (!/^[0-9a-f]{64}$/i.test(k)) throw new Error('ARCHIVE_ENC_KEY must be 64 hex chars'); return Buffer.from(k, 'hex'); }
  const b = process.env.BANK_ENC_KEY; if (!b) throw new Error('ARCHIVE_ENC_KEY (or BANK_ENC_KEY) is required to write or read an archive');
  return createHmac('sha256', Buffer.from(b, 'hex')).update('transit-desk-archive-v1').digest();
}
const sealBytes = (plain: Buffer) => { const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', archiveKey(), iv); const ct = Buffer.concat([c.update(plain), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]); };
const openBytes = (blob: Buffer) => { try { const d = createDecipheriv('aes-256-gcm', archiveKey(), blob.subarray(0, 12)); d.setAuthTag(blob.subarray(12, 28)); return Buffer.concat([d.update(blob.subarray(28)), d.final()]); } catch { throw conflict('An archive file could not be decrypted (wrong key or damaged file)'); } };

/** The FYs Finance and Admin should archive now: the FY ending on 31 March (from 1 March), and any earlier FY not yet fully through the workflow. */
export async function archivePrompt(db: Db, actor: Actor, asOf: string) {
  if (!can(actor, 'archive.prepare')) return [];
  const cur = fyOf(asOf); const start = Number(cur.slice(0, 4)); const prev = `${start - 1}-${String(start).slice(2)}`;
  const cands: string[] = [];
  if (asOf.slice(5, 7) === '03') cands.push(cur);
  const r = fyRange(prev);
  if (asOf >= `${start}-04-01` && (await db.query('select 1 from trips where trip_date between $1 and $2 limit 1', [r.from, r.to])).rowCount) cands.push(prev);
  const out = [];
  for (const fy of cands) {
    const a = (await db.query('select status from archive_runs where fy=$1', [fy])).rows[0];
    if (a?.status === 'removal_approved') continue;
    const status = a?.status ?? 'not_started'; const deadline = `${Number(fy.slice(0, 4)) + 1}-04-01`;
    out.push({ fy, status, deadline, days_left: Math.round((Date.parse(deadline) - Date.parse(asOf)) / 86400000),
      next: status === 'not_started' ? 'Finance or Admin: package the outgoing year' : status === 'incomplete' ? 'Finance or Admin: fix the missing items and package again' : status === 'prepared' ? 'Finance: verify the company-local archive and backup' : 'Administrator: approve removal' });
  }
  return out;
}


/** Re-reads every packaged file against the manifest. Used for the archive, the backup copy, retrieval and the cleanup dry run. */
export async function checkPackage(dir: string, a: { manifest: any; manifest_hash: string }): Promise<string[]> {
  const bad: string[] = [];
  try { if (sha(await readFile(join(dir, 'manifest.json'))) !== a.manifest_hash) bad.push('manifest.json was altered'); } catch { bad.push('manifest.json is missing or unreadable'); }
  for (const f of a.manifest.files as { name: string; sha256: string; bytes: number }[]) {
    try { const b = await readFile(join(dir, f.name)); if (sha(b) !== f.sha256 || b.length !== f.bytes) bad.push(`${f.name} was altered`); } catch { bad.push(`${f.name} is missing`); }
  }
  return bad;
}
const dirOf = (a: { package_dir: string; backup_dir: string | null }, which: 'archive' | 'backup') => (which === 'backup' ? a.backup_dir : a.package_dir);

/** Packages the FY's transactions, ledger entries, PODs and supporting proofs into a company-local folder with a manifest. */
export async function prepareArchive(db: Db, actor: Actor, fy: string, now = new Date()) {
  requireAbility(actor, 'archive.prepare');
  if (!FY.test(fy) || Number(fy.slice(5)) !== (Number(fy.slice(0, 4)) + 1) % 100) throw invalid({ fy: 'Use a financial year such as 2026-27' });
  const { from, to } = fyRange(fy);
  if (istDate(now) < `${to.slice(0, 4)}-03-01`) throw conflict(`Archiving ${fy} opens on 1 March ${to.slice(0, 4)}, before the 1 April rollover`);
  const ex = (await db.query('select * from archive_runs where fy=$1 for update', [fy])).rows[0];
  if (ex && !['prepared', 'incomplete'].includes(ex.status)) throw conflict(`This archive is already ${ex.status.replace('_', ' ')} and cannot be repackaged`);
  const dir = join(archiveRoot(), actor.orgId, fy); 
  // the hosted site has no lasting disk: a package written there would be lost, so it is refused and not half-made
  const NO_DISK = 'The year archive is written to a folder on the company computer, and this hosted site has none. Run TripPe on that computer to package the year';
  if (process.env.VERCEL) throw conflict(NO_DISK);
  try { await mkdir(join(dir, 'proofs'), { recursive: true }); }
  catch (e) { if (['EROFS', 'EACCES', 'EPERM', 'ENOENT'].includes((e as { code?: string }).code ?? '')) throw conflict(NO_DISK); throw e; }
  const rows = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows.map((r) => r.j as Record<string, unknown>);
  const trips = await rows(`select to_jsonb(t) j from trips t where trip_date between $1 and $2 order by lr_no nulls last, id`, [from, to]); const tid = trips.map((t) => t.id as string);
  const inv = await rows(`select to_jsonb(i) j from invoices i where invoice_date between $1 and $2 order by id`, [from, to]); const iid = inv.map((i) => i.id as string);
  const rec = await rows(`select to_jsonb(r) j from receipts r where received_date between $1 and $2 order by id`, [from, to]); const rid = rec.map((r) => r.id as string);
  const stl = await rows(`select to_jsonb(s) j from vendor_settlements s where month between $1 and $2 order by id`, [from.slice(0, 7), to.slice(0, 7)]); const sid = stl.map((s) => s.id as string);
  const tx = {
    trips, advances: await rows('select to_jsonb(x) j from advances x where trip_id = any($1)', [tid]), advance_payments: await rows('select to_jsonb(p) j from advance_payments p where id in (select payment_id from payment_allocations pa join advances a on a.id=pa.advance_id where a.trip_id = any($1))', [tid]),
    adjustments: await rows('select to_jsonb(x) j from adjustments x where trip_id = any($1)', [tid]), deliveries: await rows('select to_jsonb(x) j from deliveries x where trip_id = any($1)', [tid]),
    invoices: inv, invoice_lrs: await rows('select to_jsonb(x) j from invoice_lrs x where invoice_id = any($1)', [iid]), receipts: rec, receipt_allocations: await rows('select to_jsonb(x) j from receipt_allocations x where receipt_id = any($1)', [rid]),
    notes: await rows('select to_jsonb(n) j from notes n where invoice_id = any($1) or (note_date between $2 and $3)', [iid, from, to]),
    vendor_settlements: stl, settlement_lrs: await rows('select to_jsonb(x) j from settlement_lrs x where settlement_id = any($1)', [sid]), settlement_payments: await rows('select to_jsonb(x) j from settlement_payments x where settlement_id = any($1)', [sid]),
    settlement_gst_verifications: await rows('select to_jsonb(x) j from settlement_gst_verifications x where settlement_id = any($1)', [sid]),
  };
  const ledger = await rows(`select to_jsonb(l) j from ledger_entries l where (posted_at at time zone 'Asia/Kolkata')::date between $1 and $2 order by posted_at, id`, [from, to]);
  const pods = await rows('select to_jsonb(p) j from pod_records p where trip_id = any($1)', [tid]);
  const problems: string[] = []; const files: { name: string; sha256: string; bytes: number; rows: number }[] = [];
  const put = async (name: string, data: unknown, n: number) => { const body = sealBytes(Buffer.from(JSON.stringify(data, null, 1))); await writeFile(join(dir, name), body); files.push({ name, sha256: sha(body), bytes: body.length, rows: n }); };
  await put('transactions.json', tx, Object.values(tx).reduce((x, a) => x + a.length, 0)); await put('ledger.json', ledger, ledger.length); await put('pods.json', pods, pods.length);
  const proofs = (await db.query(`select * from attachments where owner_type='trip' and owner_id = any($1) order by id`, [tid])).rows;
  await put('attachments.json', proofs, proofs.length);
  for (const a of proofs) {
    try {
      const bytes = await getObject(`private/${actor.orgId}/${a.stored_name}`);
      if (sha(bytes) !== a.sha256) { problems.push(`Proof ${a.original_name} failed its checksum`); continue; }
      const sealed = sealBytes(bytes); await writeFile(join(dir, 'proofs', a.stored_name), sealed); files.push({ name: `proofs/${a.stored_name}`, sha256: sha(sealed), bytes: sealed.length, rows: 1 });
    } catch { problems.push(`Proof file missing: ${a.original_name} (${a.id})`); }
  }
  // balances that stay online with their original FY
  const carried: { item_type: 'invoice' | 'settlement'; item_id: string; original_fy: string; outstanding_paise: string }[] = [];
  for (const i of inv) { if (i.status === 'rejected') continue; const o = i.status === 'approved' ? (await invoiceBalance(db, i.id as string)).outstanding : BigInt(i.gross_paise as number); if (o > 0n) carried.push({ item_type: 'invoice', item_id: i.id as string, original_fy: fy, outstanding_paise: o.toString() }); }
  for (const s of stl) { if (s.status === 'cancelled') continue; const paid = BigInt((await db.query(`select coalesce(sum(amount_paise),0)::text v from settlement_payments where settlement_id=$1 and status='recorded'`, [s.id])).rows[0].v); const o = BigInt(s.base_payable_paise as number) + BigInt(s.gst_paise as number) - paid; if (o > 0n) carried.push({ item_type: 'settlement', item_id: s.id as string, original_fy: fy, outstanding_paise: o.toString() }); }
  const counts = { ...Object.fromEntries(Object.entries(tx).map(([k, v]) => [k, v.length])), ledger_entries: ledger.length, pod_records: pods.length, proofs: proofs.length };
  const manifest = { fy, org_id: actor.orgId, generated_at: now.toISOString(), counts, files, carried_forward: carried, problems, complete: problems.length === 0 };
  const mtext = JSON.stringify(manifest, null, 1); await writeFile(join(dir, 'manifest.json'), mtext);
  const status = problems.length ? 'incomplete' : 'prepared';
  const run = ex
    ? (await db.query(`update archive_runs set status=$2, package_dir=$3, manifest=$4, manifest_hash=$5, prepared_by=$6, prepared_at=now() where id=$1 returning *`, [ex.id, status, dir, mtext, sha(mtext), actor.employeeId])).rows[0]
    : (await db.query(`insert into archive_runs (org_id, fy, status, package_dir, manifest, manifest_hash, prepared_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`, [actor.orgId, fy, status, dir, mtext, sha(mtext), actor.employeeId])).rows[0];
  for (const c of carried) await db.query(`insert into archive_carry_forward (org_id, archive_id, item_type, item_id, original_fy, outstanding_paise) values ($1,$2,$3,$4,$5,$6) on conflict (archive_id, item_type, item_id) do update set outstanding_paise = excluded.outstanding_paise`, [actor.orgId, run.id, c.item_type, c.item_id, c.original_fy, c.outstanding_paise]);
  await audit(db, actor, { entityType: 'archive', entityId: run.id, action: 'prepare', to: status, detail: { fy, counts, problems } });
  return run;
}

/** Finance re-reads the package from disk against the manifest and confirms the company-local backup. An incomplete or altered package cannot be verified. */
export async function verifyArchive(db: Db, actor: Actor, id: string, i: { backup_ref?: string; backup_dir?: string; backup_confirmed?: boolean; note?: string }) {
  requireAbility(actor, 'archive.verify');
  const a = (await db.query('select * from archive_runs where id=$1 for update', [id])).rows[0]; if (!a) throw notFound('Archive not found');
  if (a.status === 'incomplete') throw conflict(`The package is incomplete: ${(a.manifest.problems as string[]).join('; ')}. Package it again after fixing`);
  if (a.status !== 'prepared') throw conflict(`This archive is already ${a.status.replace('_', ' ')}`);
  const e: Record<string, string> = {};
  if (!(i.backup_ref ?? '').trim()) e.backup_ref = 'Enter the reference of the company-local backup (location or backup id)';
  if (!(i.backup_dir ?? '').trim()) e.backup_dir = 'Enter the folder that holds the backup copy of the package';
  if (i.backup_confirmed !== true) e.backup_confirmed = 'Confirm that the company-local archive and backup were checked';
  if (Object.keys(e).length) throw invalid(e);
  const bad = await checkPackage(a.package_dir, a);
  if (bad.length) throw conflict(`The archive failed verification: ${bad.slice(0, 5).join('; ')}`);
  const bbad = await checkPackage(i.backup_dir!.trim(), a);
  if (bbad.length) throw conflict(`The backup copy cannot be read or does not match the archive: ${bbad.slice(0, 5).join('; ')}`);
  const r = (await db.query(`update archive_runs set status='verified', backup_ref=$2, verify_note=$3, verified_by=$4, verified_at=now(), backup_dir=$5 where id=$1 returning *`, [id, i.backup_ref!.trim(), (i.note ?? '').trim() || null, actor.employeeId, i.backup_dir!.trim()])).rows[0];
  await audit(db, actor, { entityType: 'archive', entityId: id, action: 'verify', from: 'prepared', to: 'verified', detail: { backup_ref: i.backup_ref } });
  return r;
}

/** The Administrator explicitly approves removal after Finance has verified the archive and backup. */
export async function approveRemoval(db: Db, actor: Actor, id: string, i: { note?: string; confirm?: string }) {
  requireAbility(actor, 'archive.approve_removal');
  const a = (await db.query('select * from archive_runs where id=$1 for update', [id])).rows[0]; if (!a) throw notFound('Archive not found');
  if (a.status !== 'verified') throw conflict(a.status === 'removal_approved' ? 'Removal is already approved' : 'Finance must verify the archive and backup before removal can be approved');
  const e: Record<string, string> = {};
  if ((i.confirm ?? '').trim() !== `REMOVE ${a.fy}`) e.confirm = `Type REMOVE ${a.fy} to confirm`;
  if (!(i.note ?? '').trim()) e.note = 'Give the reason or reference for approving removal';
  if (Object.keys(e).length) throw invalid(e);
  const r = (await db.query(`update archive_runs set status='removal_approved', removal_note=$2, removal_approved_by=$3, removal_approved_at=now() where id=$1 returning *`, [id, i.note!.trim(), actor.employeeId])).rows[0];
  await audit(db, actor, { entityType: 'archive', entityId: id, action: 'approve_removal', from: 'verified', to: 'removal_approved', reason: i.note });
  return r;
}

/** Plans what removal would delete and what stays. Nothing is deleted; real removal is disabled in this phase. */
export async function cleanupDryRun(db: Db, actor: Actor, id: string, o: { dryRun?: boolean } = {}) {
  requireAbility(actor, 'archive.prepare');
  if (o.dryRun === false) throw forbidden('Real removal is disabled in this phase; only the dry run can be run');
  const a = (await db.query('select * from archive_runs where id=$1 for update', [id])).rows[0]; if (!a) throw notFound('Archive not found');
  if (a.status !== 'removal_approved') throw conflict(`Cleanup cannot run: the archive is "${a.status.replace('_', ' ')}". It must be complete, verified by Finance with the backup, and removal approved by the Administrator`);
  const broken = [...(await checkPackage(a.package_dir, a)).map((x) => `archive: ${x}`), ...(a.backup_dir ? (await checkPackage(a.backup_dir, a)).map((x) => `backup: ${x}`) : ['backup: no backup folder was recorded'])];
  if (broken.length) throw conflict(`Cleanup cannot run: ${broken.slice(0, 5).join('; ')}`);
  const { from, to } = fyRange(a.fy);
  const tables = ['trips', 'invoices', 'receipts', 'notes', 'vendor_settlements', 'ledger_entries', 'pod_records', 'attachments'];
  const count = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, Number((await db.query(`select count(*)::int n from ${t}`)).rows[0].n)])));
  const before = await count();
  const invs = (await db.query('select id, status, invoice_no from invoices where invoice_date between $1 and $2', [from, to])).rows;
  const rmInv = new Set<string>(); const keepInv: Record<string, any>[] = [];
  for (const i of invs) { const resolved = i.status === 'rejected' || (i.status === 'approved' && (await invoiceBalance(db, i.id)).outstanding <= 0n); if (resolved) rmInv.add(i.id); else keepInv.push(i); }
  const stls = (await db.query(`select s.id, s.status, s.settlement_no, s.base_payable_paise, s.gst_paise, (select coalesce(sum(amount_paise),0) from settlement_payments p where p.settlement_id=s.id and p.status='recorded')::bigint paid from vendor_settlements s where month between $1 and $2`, [from.slice(0, 7), to.slice(0, 7)])).rows;
  const rmStl = new Set<string>(); const keepStl: Record<string, any>[] = [];
  for (const s of stls) { if (s.status === 'cancelled' || (s.status === 'approved' && BigInt(s.paid) >= BigInt(s.base_payable_paise) + BigInt(s.gst_paise))) rmStl.add(s.id); else keepStl.push(s); }
  const trips = (await db.query('select id from trips where trip_date between $1 and $2', [from, to])).rows.map((r) => r.id as string);
  const onInv = new Map((await db.query('select trip_id, invoice_id from invoice_lrs where active and trip_id = any($1)', [trips])).rows.map((r) => [r.trip_id, r.invoice_id]));
  const onStl = new Map((await db.query('select trip_id, settlement_id from settlement_lrs where active and trip_id = any($1)', [trips])).rows.map((r) => [r.trip_id, r.settlement_id]));
  const rmTrips = new Set(trips.filter((t) => rmInv.has(onInv.get(t)) && rmStl.has(onStl.get(t))));
  const receipts = (await db.query(`select r.id, array_agg(a.invoice_id) inv from receipts r join receipt_allocations a on a.receipt_id=r.id where r.received_date between $1 and $2 group by r.id`, [from, to])).rows;
  const rmRec = receipts.filter((r) => (r.inv as string[]).every((x) => rmInv.has(x))).length;
  const notes = (await db.query('select id, invoice_id from notes where invoice_id = any($1)', [[...rmInv]])).rows.length;
  const led = (await db.query(`select id, party_type, party_id, amount_paise, invoice_id, settlement_id, trip_id, note_id from ledger_entries where (posted_at at time zone 'Asia/Kolkata')::date between $1 and $2`, [from, to])).rows;
  const noteIds = new Set((await db.query('select id from notes where invoice_id = any($1)', [[...rmInv]])).rows.map((r) => r.id));
  const ledRm = led.filter((l) => (l.invoice_id && rmInv.has(l.invoice_id)) || (l.settlement_id && rmStl.has(l.settlement_id)) || (l.trip_id && rmTrips.has(l.trip_id)) || (l.note_id && noteIds.has(l.note_id)));
  const net = new Map<string, bigint>(); for (const l of ledRm) net.set(`${l.party_type}:${l.party_id}`, (net.get(`${l.party_type}:${l.party_id}`) ?? 0n) + BigInt(l.amount_paise));
  // reconcile every party's balance before and after the simulated removal; a non-zero removed net becomes a proposed opening-balance carry-forward
  const balances = new Map((await db.query('select party_type, party_id, sum(amount_paise)::text v from ledger_entries group by party_type, party_id')).rows.map((r) => [`${r.party_type}:${r.party_id}`, BigInt(r.v)]));
  // cross-check: the same entries read back from the archive package must net to the same figure as the live ledger rows that would be removed
  const arch = new Map<string, bigint>(); const rmIds = new Set(ledRm.map((l) => l.id)); for (const e of (JSON.parse(openBytes(await readFile(join(a.package_dir, 'ledger.json'))).toString('utf8')) as any[]).filter((e) => rmIds.has(e.id))) arch.set(`${e.party_type}:${e.party_id}`, (arch.get(`${e.party_type}:${e.party_id}`) ?? 0n) + BigInt(e.amount_paise));
  const parties = [...new Set([...net.keys()])].map((k) => {
    const before = balances.get(k) ?? 0n; const removed = net.get(k) ?? 0n; const carry = removed; const retained = before - removed; const afterBal = retained + carry;
    return { party: k, balance_before_paise: before.toString(), removed_net_paise: removed.toString(), retained_paise: retained.toString(), opening_carry_paise: carry.toString(), balance_after_paise: afterBal.toString(), archive_net_paise: (arch.get(k) ?? 0n).toString(), reconciled: afterBal === before && (arch.get(k) ?? 0n) === removed };
  });
  const proposals = parties.filter((x) => BigInt(x.removed_net_paise) !== 0n).map((x) => { const [party_type, party_id] = x.party.split(':'); return { party_type, party_id, original_fy: a.fy, amount_paise: x.opening_carry_paise, archive_ref: `${a.fy}#${a.manifest_hash.slice(0, 12)}`, status: 'proposed' }; });
  for (const q of proposals) await db.query(`insert into archive_opening_balances (org_id, archive_id, party_type, party_id, original_fy, amount_paise) values ($1,$2,$3,$4,$5,$6) on conflict (archive_id, party_type, party_id) do update set amount_paise = excluded.amount_paise`, [actor.orgId, id, q.party_type, q.party_id, q.original_fy, q.amount_paise]);
  await db.query(`update archive_opening_balances set amount_paise = 0 where archive_id=$1 and not (party_type || ':' || party_id::text = any($2))`, [id, proposals.map((q) => `${q.party_type}:${q.party_id}`)]);
  const carry = (await db.query('select * from archive_carry_forward where archive_id=$1', [id])).rows;
  const survivors = [];
  for (const c of carry) {
    const t = c.item_type === 'invoice' ? 'invoices' : 'vendor_settlements'; const row = (await db.query(`select ${c.item_type === 'invoice' ? 'invoice_date::text d' : 'month d'} from ${t} where id=$1`, [c.item_id])).rows[0];
    const still = c.item_type === 'invoice' ? !rmInv.has(c.item_id) : !rmStl.has(c.item_id);
    survivors.push({ item_type: c.item_type, item_id: c.item_id, original_fy: c.original_fy, outstanding_paise: String(c.outstanding_paise), archive_ref: `${a.fy}#${a.manifest_hash.slice(0, 12)}`, online: !!row && still });
  }
  const after = await count();
  const report = {
    fy: a.fy, archive_id: id, manifest_hash: a.manifest_hash, dry_run: true,
    would_remove: { invoices: rmInv.size, settlements: rmStl.size, trips: rmTrips.size, receipts: rmRec, notes, ledger_entries: ledRm.length },
    retained: { invoices: keepInv.length, settlements: keepStl.length, trips: trips.length - rmTrips.size, ledger_entries: led.length - ledRm.length },
    carried_forward: survivors,
    ledger_net_removed_by_party: Object.fromEntries([...net].filter(([, v]) => v !== 0n).map(([k, v]) => [k, v.toString()])),
    opening_balance_proposals: proposals, reconciliation: { parties, all_reconciled: parties.every((x) => x.reconciled) },
    checks: { carried_forward_all_online: survivors.every((s) => s.online), original_fy_kept: survivors.every((s) => s.original_fy === a.fy), archive_refs_present: survivors.every((s) => !!s.archive_ref), nothing_deleted: JSON.stringify(before) === JSON.stringify(after), balances_reconciled: parties.every((x) => x.reconciled), package_and_backup_intact: true },
  };
  await db.query('update archive_runs set dry_run_report=$2, dry_run_at=now() where id=$1', [id, JSON.stringify(report)]);
  await audit(db, actor, { entityType: 'archive', entityId: id, action: 'cleanup_dry_run', detail: report.checks });
  return report;
}

export async function listArchives(db: Db, actor: Actor) {
  requireAbility(actor, 'archive.prepare');
  return (await db.query(`select id, fy, status, manifest_hash, prepared_at, verified_at, backup_ref, removal_approved_at, dry_run_at, manifest->'counts' counts, manifest->'problems' problems from archive_runs order by fy desc`)).rows;
}

// ---------- retrieval: read-only, from a verified company-local archive or its backup copy ----------
async function openArchive(db: Db, id: string, which: 'archive' | 'backup') {
  const a = (await db.query('select * from archive_runs where id=$1', [id])).rows[0]; if (!a) throw notFound('Archive not found');
  if (!['verified', 'removal_approved'].includes(a.status)) throw conflict('Records can be retrieved only from an archive that Finance has verified');
  const dir = dirOf(a, which); if (!dir) throw conflict('No backup folder was recorded for this archive');
  const bad = await checkPackage(dir, a); if (bad.length) throw conflict(`The ${which} cannot be read: ${bad.slice(0, 3).join('; ')}`);
  return { a, dir, json: async (name: string) => JSON.parse(openBytes(await readFile(join(dir, name))).toString('utf8')) };
}

/** Recovers one LR with its delivery, POD and supporting proofs from the archive (or its backup copy). Nothing is written back; the trip's normal scope rules apply. */
export async function retrieveLr(db: Db, actor: Actor, archiveId: string, lrNo: string, which: 'archive' | 'backup' = 'archive') {
  requireAbility(actor, 'master.read'); requireAbility(actor, 'archive.prepare');
  const { a, dir, json } = await openArchive(db, archiveId, which);
  const tx = await json('transactions.json'); const trip = (tx.trips as any[]).find((t) => t.lr_no === lrNo || t.hard_lr_ref === lrNo);
  const route = trip ? (await db.query('select * from routes where id=$1', [trip.route_id])).rows[0] : null;
  if (!trip || !tripVisible(actor, trip, route)) throw notFound('That LR is not in this archive or is outside your scope');
  const money = can(actor, 'report.vendor_payments');
  const pod = (await json('pods.json') as any[]).find((p) => p.trip_id === trip.id) ?? null;
  const proofs = [];
  for (const m of (await json('attachments.json') as any[]).filter((x) => x.owner_id === trip.id)) {
    const bytes = openBytes(await readFile(join(dir, 'proofs', m.stored_name))); if (sha(bytes) !== m.sha256) throw conflict(`Proof ${m.original_name} failed its checksum`);
    proofs.push({ id: m.id, name: m.original_name, kind: m.kind, mime: m.mime, size_bytes: bytes.length, sha256: m.sha256, bytes });
  }
  await audit(db, actor, { entityType: 'archive', entityId: archiveId, action: 'retrieve_lr', detail: { lr_no: trip.lr_no, source: which } });
  return { archive: { id: a.id, fy: a.fy, source: which }, trip: redactTrip(actor, trip), delivery: (tx.deliveries as any[]).find((d) => d.trip_id === trip.id) ?? null, pod, proofs,
    advances: money ? (tx.advances as any[]).filter((x) => x.trip_id === trip.id) : undefined, adjustments: money ? (tx.adjustments as any[]).filter((x) => x.trip_id === trip.id) : undefined };
}

/** Recovers one client or vendor ledger for the archived year with its payments and adjustments. Same abilities and scope as the live ledger view. */
export async function retrieveLedger(db: Db, actor: Actor, archiveId: string, party: 'client' | 'vendor', partyId: string, which: 'archive' | 'backup' = 'archive') {
  requireAbility(actor, 'archive.prepare');
  if (party === 'client') { requireAbility(actor, 'report.money'); if (actor.assignedClientIds.length && !actor.assignedClientIds.includes(partyId)) throw forbidden('This client is outside your assigned scope'); }
  else { requireAbility(actor, 'report.vendor_payments'); if (isLimited(actor)) throw forbidden('Vendor ledgers cover all clients; they are not available to a scoped role'); }
  const { a, json } = await openArchive(db, archiveId, which); const tx = await json('transactions.json');
  const entries = (await json('ledger.json') as any[]).filter((e) => e.party_type === party && e.party_id === partyId);
  let payments: any[]; let adjustments: any[];
  if (party === 'vendor') {
    const stl = new Set((tx.vendor_settlements as any[]).filter((s) => s.vendor_id === partyId).map((s) => s.id));
    payments = (tx.settlement_payments as any[]).filter((p) => stl.has(p.settlement_id));
    const trips = new Set((tx.trips as any[]).filter((t) => t.billing_vendor_id === partyId).map((t) => t.id));
    adjustments = (tx.adjustments as any[]).filter((x) => trips.has(x.trip_id));
  } else {
    payments = (tx.receipts as any[]).filter((r) => r.client_id === partyId);
    adjustments = [...(tx.notes as any[]).filter((n) => n.client_id === partyId), ...entries.filter((e) => e.entry_type === 'balance_adjustment')];
  }
  await audit(db, actor, { entityType: 'archive', entityId: archiveId, action: 'retrieve_ledger', detail: { party, partyId, source: which } });
  return { archive: { id: a.id, fy: a.fy, source: which }, party_type: party, party_id: partyId, entries, payments, adjustments, balance_paise: entries.reduce((x, e) => x + BigInt(e.amount_paise), 0n).toString() };
}
