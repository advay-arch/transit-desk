// Phase 4C: HDFC payment batch with maker/checker. SYNTHETIC TEMPLATE: the file layout is a labelled placeholder until Finance supplies the redacted HDFC template.
// prepare (Finance maker, freezes the lines) -> approve (a different Finance user, revalidated) -> release (file written, revalidated) -> download.
// None of these records a payment or calls a bank: Finance still records each payment with its UTR (settlement payments, advance sheet payments).
import { createHash } from 'node:crypto';
import type { Db } from './db';
import { type Actor, requireAbility, isSelf, notOwner } from './access';
import { audit } from './audit';
import { conflict, forbidden, invalid, notFound } from './errors';
import { decryptText } from './crypto';
import { putObject, getObject } from './objectstore';
import { paiseToRupees } from './money';
import { istDate } from './time';

export const HDFC_TEMPLATE_LABEL = 'SYNTHETIC HDFC TEMPLATE v0 - NOT FOR BANK UPLOAD - replace with the redacted HDFC template from Finance';
const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/; const ACCT = /^\d{9,18}$/;
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const csv = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export interface PreviewLine {
  key: string; kind: 'settlement' | 'advance'; settlement_id: string | null; advance_batch_id: string | null; ref: string; leg: 'base' | 'gst' | 'advance';
  beneficiary_id: string | null; beneficiary: string; amount_paise: string; diesel_paise: string; ifsc: string; account_last4: string; account_holder: string; account_number_enc: string; snapshot_hash: string;
  lrs: { trip_id: string; lr_no: string | null; advance_id: string | null; amount_paise: string }[]; problems: string[]; ok: boolean; in_batch?: string;
}

/** Approved, unpaid, not-on-hold payable lines with their validation: settlement legs and verified advance-sheet bank allocations. Diesel is never part of an amount. Read-only. */
export async function previewBankBatch(db: Db, actor: Actor, opts: { ignoreBatchId?: string } = {}) {
  requireAbility(actor, 'bank.view');
  const live = new Map((await db.query(`select coalesce(l.settlement_id::text, l.advance_batch_id::text || ':' || l.beneficiary_id::text) k, l.leg, b.batch_no, b.id from bank_batch_lines l join bank_batches b on b.id=l.batch_id where l.active`)).rows.map((r) => [`${r.k}:${r.leg}`, r]));
  const bankOf = async (vendorId: string | null) => (await db.query(`select account_holder, account_number_enc, ifsc, account_last4, status from vendor_banks where vendor_id=$1`, [vendorId])).rows[0];
  const check = (bk: any, ben: any, problems: string[]) => {
    let acct = '';
    if (!bk) problems.push('Beneficiary has no bank record'); else {
      if (bk.status !== 'active') problems.push('Bank record is blocked');
      if (!IFSC.test(String(bk.ifsc).toUpperCase())) problems.push('IFSC is not in the standard 11-character form');
      try { acct = decryptText(bk.account_number_enc); } catch { problems.push('Account number could not be read'); }
      if (acct && !ACCT.test(acct)) problems.push('Account number must be 9 to 18 digits');
    }
    if (ben.status !== 'active') problems.push('Beneficiary is blocked'); if (ben.placement_status !== 'approved') problems.push('Vendor is not approved: approve them on their page under Vendors');
    return sha([bk?.ifsc, acct, bk?.account_holder, ben.id].join('|'));
  };
  const lines: PreviewLine[] = [];
  const stl = (await db.query(`select s.id, s.settlement_no, s.base_payable_paise::text base, s.gst_paise::text gst, s.beneficiary_id, ben.id ben_id, ben.name ben_name, ben.status, ben.placement_status,
      exists(select 1 from settlement_gst_verifications g where g.settlement_id=s.id) gst_ok,
      exists(select 1 from settlement_payments p where p.settlement_id=s.id and p.leg='base' and p.status='recorded') base_paid, exists(select 1 from settlement_payments p where p.settlement_id=s.id and p.leg='gst' and p.status='recorded') gst_paid
    from vendor_settlements s join vendors ben on ben.id=s.beneficiary_id where s.status='approved' and s.hold_reason is null order by s.settlement_no`)).rows;
  for (const r of stl) {
    const bk = await bankOf(r.beneficiary_id);
    const lrs = (await db.query(`select sl.trip_id, t.lr_no, sl.vendor_cost_paise::text amt from settlement_lrs sl join trips t on t.id=sl.trip_id where sl.settlement_id=$1 and sl.active order by t.lr_no`, [r.id])).rows.map((x) => ({ trip_id: x.trip_id, lr_no: x.lr_no, advance_id: null, amount_paise: x.amt }));
    for (const leg of ['base', 'gst'] as const) {
      const amt = BigInt(leg === 'base' ? r.base : r.gst); if (amt <= 0n || (leg === 'base' ? r.base_paid : r.gst_paid) || (leg === 'gst' && !r.gst_ok)) continue;
      const problems: string[] = []; const hash = check(bk, { id: r.ben_id, status: r.status, placement_status: r.placement_status }, problems);
      const inb = live.get(`${r.id}:${leg}`); const mine = inb && opts.ignoreBatchId === inb.id;
      lines.push({ key: `${r.id}:${leg}`, kind: 'settlement', settlement_id: r.id, advance_batch_id: null, ref: r.settlement_no, leg, beneficiary_id: r.beneficiary_id, beneficiary: r.ben_name, amount_paise: amt.toString(), diesel_paise: '0',
        ifsc: bk?.ifsc ?? '', account_last4: bk?.account_last4 ?? '', account_holder: bk?.account_holder ?? '', account_number_enc: bk?.account_number_enc ?? '', snapshot_hash: hash, lrs, problems: inb && !mine ? [...problems, `Already in batch ${inb.batch_no}`] : problems, ok: (!inb || !!mine) && !problems.length, in_batch: inb && !mine ? inb.batch_no : undefined });
    }
  }
  // advance sheets: a verified sheet's bank allocation per vendor that has no recorded payment yet; its LRs are on no approved settlement
  const adv = (await db.query(`select br.batch_id, br.vendor_id, b.batch_no, sum(br.bank_paise)::text bank, sum(br.diesel_paise)::text diesel, ven.id ven_id, ven.name, ven.status, ven.placement_status,
      bool_or(a.status in ('returned','rejected','cancelled')) bad_adv
    from advance_batch_rows br join advance_batches b on b.id=br.batch_id join advances a on a.id=br.advance_id join vendors ven on ven.id=br.vendor_id
    where b.status='verified' and not exists (select 1 from advance_payments p where p.batch_id=br.batch_id and p.vendor_id=br.vendor_id and p.status='recorded')
    group by br.batch_id, br.vendor_id, b.batch_no, ven.id, ven.name, ven.status, ven.placement_status order by b.batch_no, ven.name`)).rows;
  for (const r of adv) {
    if (BigInt(r.bank) <= 0n) continue; // diesel-only: nothing for the bank
    const bk = await bankOf(r.vendor_id); const problems: string[] = []; const hash = check(bk, { id: r.ven_id, status: r.status, placement_status: r.placement_status }, problems);
    const lrs = (await db.query(`select a.trip_id, t.lr_no, br.advance_id, br.bank_paise::text amt from advance_batch_rows br join advances a on a.id=br.advance_id join trips t on t.id=a.trip_id where br.batch_id=$1 and br.vendor_id=$2 order by t.lr_no`, [r.batch_id, r.vendor_id])).rows.map((x) => ({ trip_id: x.trip_id, lr_no: x.lr_no, advance_id: x.advance_id, amount_paise: x.amt }));
    if (r.bad_adv) problems.push('An advance on this sheet was returned or cancelled');
    const settled = (await db.query(`select s.settlement_no from settlement_lrs sl join vendor_settlements s on s.id=sl.settlement_id where sl.active and s.status='approved' and sl.advance_bank_paise = 0 and sl.trip_id = any($1)`, [lrs.map((x) => x.trip_id)])).rows[0];
    if (settled) problems.push(`An LR is already on approved settlement ${settled.settlement_no}; settle it there instead`);
    const inb = live.get(`${r.batch_id}:${r.vendor_id}:advance`); const mine = inb && opts.ignoreBatchId === inb.id;
    lines.push({ key: `adv:${r.batch_id}:${r.vendor_id}`, kind: 'advance', settlement_id: null, advance_batch_id: r.batch_id, ref: r.batch_no, leg: 'advance', beneficiary_id: r.vendor_id, beneficiary: r.name, amount_paise: r.bank, diesel_paise: r.diesel,
      ifsc: bk?.ifsc ?? '', account_last4: bk?.account_last4 ?? '', account_holder: bk?.account_holder ?? '', account_number_enc: bk?.account_number_enc ?? '', snapshot_hash: hash, lrs, problems: inb && !mine ? [...problems, `Already in batch ${inb.batch_no}`] : problems, ok: (!inb || !!mine) && !problems.length, in_batch: inb && !mine ? inb.batch_no : undefined });
  }
  const okLines = lines.filter((l) => l.ok); const total = okLines.reduce((x, l) => x + BigInt(l.amount_paise), 0n);
  return { template_label: HDFC_TEMPLATE_LABEL, lines, ok_total_paise: total.toString(), ok_count: okLines.length, blocked_count: lines.length - okLines.length };
}

const canon = (lines: { key: string; amount_paise: string; beneficiary_id: string | null; snapshot_hash: string; lrs: { trip_id: string; amount_paise: string }[] }[]) =>
  sha(JSON.stringify([...lines].sort((a, b) => a.key.localeCompare(b.key)).map((l) => [l.key, String(l.amount_paise), l.beneficiary_id, l.snapshot_hash, l.lrs.map((x) => [x.trip_id, String(x.amount_paise)]).sort()])));

/** Maker step. Freezes the source amounts, LR detail, beneficiary bank snapshot and totals. Nothing is paid or released. */
export async function prepareBankBatch(db: Db, actor: Actor, keys: string[], now = new Date()) {
  requireAbility(actor, 'bank.prepare');
  if (!keys.length) throw invalid({ lines: 'Select at least one payable line' });
  if (new Set(keys).size !== keys.length) throw invalid({ lines: 'A line was selected twice' });
  await db.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`bank:${actor.orgId}`]);
  const pv = await previewBankBatch(db, actor); const by = new Map(pv.lines.map((l) => [l.key, l])); const chosen: PreviewLine[] = [];
  for (const k of keys) { const l = by.get(k); if (!l) throw invalid({ lines: `Line ${k} is not payable now` }); if (!l.ok) throw invalid({ lines: `${l.ref} ${l.leg}: ${l.problems.join('; ')}` }); chosen.push(l); }
  const total = chosen.reduce((x, l) => x + BigInt(l.amount_paise), 0n); const lrSum = chosen.filter((l) => l.kind === 'advance').every((l) => l.lrs.reduce((x, r) => x + BigInt(r.amount_paise), 0n) === BigInt(l.amount_paise));
  if (!lrSum) throw conflict('An advance line does not equal the sum of its LR allocations; nothing was prepared');
  const date = istDate(now); const n = Number((await db.query(`select count(*)::int n from bank_batches where org_id=$1 and batch_no like $2`, [actor.orgId, `HDFC-${date.replace(/-/g, '')}-%`])).rows[0].n) + 1;
  const batchNo = `HDFC-${date.replace(/-/g, '')}-${String(n).padStart(2, '0')}`;
  const b = (await db.query(`insert into bank_batches (org_id, batch_no, template_label, line_count, total_paise, frozen_hash, prepared_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`, [actor.orgId, batchNo, HDFC_TEMPLATE_LABEL, chosen.length, total, canon(chosen), actor.employeeId])).rows[0];
  for (const [i, l] of chosen.entries()) {
    const line = (await db.query(`insert into bank_batch_lines (org_id, batch_id, settlement_id, advance_batch_id, leg, beneficiary_id, amount_paise, account_last4, ifsc, narration, bank_ref, account_holder, account_number_enc, snapshot_hash, diesel_paise)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) returning id`,
      [actor.orgId, b.id, l.settlement_id, l.advance_batch_id, l.leg, l.beneficiary_id, l.amount_paise, l.account_last4, l.ifsc.toUpperCase(), `${l.ref} ${l.leg === 'gst' ? 'GST' : l.leg === 'advance' ? 'ADVANCE' : 'FREIGHT'}`, `${batchNo}-${String(i + 1).padStart(3, '0')}`, l.account_holder, l.account_number_enc, l.snapshot_hash, l.diesel_paise])).rows[0];
    for (const r of l.lrs) await db.query(`insert into bank_batch_line_lrs (org_id, line_id, trip_id, lr_no, advance_id, amount_paise) values ($1,$2,$3,$4,$5,$6)`, [actor.orgId, line.id, r.trip_id, r.lr_no, r.advance_id, r.amount_paise]);
  }
  await audit(db, actor, { entityType: 'bank_batch', entityId: b.id, action: 'prepare', detail: { batch_no: batchNo, lines: chosen.length, total: total.toString(), frozen_hash: b.frozen_hash, template: 'synthetic' } });
  return b;
}

async function frozenLines(db: Db, id: string) {
  const ls = (await db.query(`select l.*, s.settlement_no, ab.batch_no adv_no from bank_batch_lines l left join vendor_settlements s on s.id=l.settlement_id left join advance_batches ab on ab.id=l.advance_batch_id where l.batch_id=$1 order by l.bank_ref`, [id])).rows;
  for (const l of ls) l.lrs = (await db.query(`select trip_id, lr_no, advance_id, amount_paise::text amount_paise from bank_batch_line_lrs where line_id=$1 order by lr_no`, [l.id])).rows;
  return ls;
}
const keyOf = (l: any) => l.leg === 'advance' ? `adv:${l.advance_batch_id}:${l.beneficiary_id}` : `${l.settlement_id}:${l.leg}`;

/** Re-checks the frozen batch against today's facts: its own frozen content, and every source (hold, cancellation, payment, beneficiary bank change). Returns the problems. */
async function revalidate(db: Db, actor: Actor, b: any) {
  const ls = await frozenLines(db, b.id); const problems: string[] = [];
  const asFrozen = ls.map((l) => ({ key: keyOf(l), amount_paise: String(l.amount_paise), beneficiary_id: l.beneficiary_id, snapshot_hash: l.snapshot_hash, lrs: l.lrs }));
  if (canon(asFrozen) !== b.frozen_hash) problems.push('The frozen batch content no longer matches its recorded hash');
  if (ls.reduce((x, l) => x + BigInt(l.amount_paise), 0n) !== BigInt(b.total_paise)) problems.push('The batch total no longer equals the sum of its lines');
  const pv = await previewBankBatch(db, actor, { ignoreBatchId: b.id }); const by = new Map(pv.lines.map((l) => [l.key, l]));
  for (const l of ls) {
    const cur = by.get(keyOf(l)); const name = l.settlement_no ?? l.adv_no;
    if (!cur) { problems.push(`${name} ${l.leg}: no longer payable (held, cancelled, paid or returned)`); continue; }
    if (!cur.ok) problems.push(`${name} ${l.leg}: ${cur.problems.join('; ')}`);
    if (BigInt(cur.amount_paise) !== BigInt(l.amount_paise)) problems.push(`${name} ${l.leg}: the approved amount changed`);
    if (cur.snapshot_hash !== l.snapshot_hash) problems.push(`${name} ${l.leg}: the beneficiary's bank details changed after the batch was prepared`);
  }
  return problems;
}

/** Checker step: a different Finance user. Revalidates; any problem leaves the batch prepared and names it. */
export async function approveBankBatch(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'bank.approve');
  const b = (await db.query('select * from bank_batches where id=$1 for update', [id])).rows[0]; if (!b) throw notFound('Batch not found');
  if (b.status !== 'prepared') throw conflict(`This batch is ${b.status}, not awaiting approval`);
  if (isSelf(actor, b.prepared_by)) throw forbidden('A different Finance user must approve a batch you prepared');
  const problems = await revalidate(db, actor, b); if (problems.length) throw conflict(`Not approved: ${problems.slice(0, 3).join('; ')}${problems.length > 3 ? ` (+${problems.length - 3} more)` : ''}`);
  await db.query(`update bank_batches set status='approved', approved_by=$2, approved_at=now() where id=$1`, [id, actor.employeeId]);
  await audit(db, actor, { entityType: 'bank_batch', entityId: id, action: 'approve', detail: { batch_no: b.batch_no, frozen_hash: b.frozen_hash } });
}

/** First download of an approved batch: revalidates again, then writes the file from the FROZEN snapshot. Later downloads re-verify the checksum only. Audited. Finance only. */
export async function downloadBankBatch(db: Db, actor: Actor, id: string, now = new Date()) {
  requireAbility(actor, 'bank.download');
  const b = (await db.query('select * from bank_batches where id=$1 for update', [id])).rows[0]; if (!b) throw notFound('Batch not found');
  if (b.status === 'cancelled') throw conflict('This batch was cancelled'); if (b.status === 'prepared') throw conflict('This batch has not been approved by a second Finance user');
  if (b.status === 'approved') {
    const problems = await revalidate(db, actor, b); if (problems.length) throw conflict(`Not released: ${problems.slice(0, 3).join('; ')}`);
    const ls = await frozenLines(db, id);
    const out: string[] = [`# ${HDFC_TEMPLATE_LABEL}`, '# Generating this file recorded no payment. Record each payment with its UTR.', 'Payment Ref,Beneficiary Name,Account No,IFSC,Amount (INR),Narration'];
    for (const l of ls) out.push([l.bank_ref, l.account_holder, decryptText(l.account_number_enc), l.ifsc, paiseToRupees(l.amount_paise), l.narration].map(csv).join(','));
    out.push(`# TOTAL,${ls.length} line(s),${paiseToRupees(b.total_paise)}`);
    const body = out.join('\n') + '\n'; const file = `bank/${actor.orgId}/${b.batch_no}.csv`; await putObject(file, Buffer.from(body));
    await db.query(`update bank_batches set status='released', file_name=$2, file_path=$3, file_sha256=$4, released_by=$5, released_at=$6 where id=$1`, [id, `${b.batch_no}.csv`, file, sha(body), actor.employeeId, now]);
    await audit(db, actor, { entityType: 'bank_batch', entityId: id, action: 'release', detail: { batch_no: b.batch_no, sha256: sha(body) } });
    b.file_path = file; b.file_name = `${b.batch_no}.csv`; b.file_sha256 = sha(body);
  }
  const body = await getObject(b.file_path); if (sha(body) !== b.file_sha256) throw conflict('The stored batch file no longer matches its checksum');
  await audit(db, actor, { entityType: 'bank_batch', entityId: id, action: 'download', detail: { batch_no: b.batch_no, sha256: b.file_sha256 } });
  return { name: b.file_name as string, body };
}

/** Per-line state against the recorded payments, plus a warning for anything held or cancelled after release. */
export async function reconcileBatch(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'bank.view');
  const b = (await db.query('select * from bank_batches where id=$1', [id])).rows[0]; if (!b) throw notFound('Batch not found');
  const ls = await frozenLines(db, id);
  const rows = [] as { settlement_id: string | null; advance_batch_id: string | null; beneficiary_id: string; ref: string; source: string; leg: string; beneficiary: string; amount_paise: string; diesel_paise: string; utr: string | null; state: string; warning: string | null; lrs: any[] }[];
  for (const l of ls) {
    let paid: any; let warning: string | null = null;
    if (l.settlement_id) {
      paid = (await db.query('select amount_paise, beneficiary_id, utr from settlement_payments where settlement_id=$1 and leg=$2 and status=\'recorded\'', [l.settlement_id, l.leg])).rows[0];
      const s = (await db.query('select status, hold_reason from vendor_settlements where id=$1', [l.settlement_id])).rows[0]; if (!paid && (s?.hold_reason || s?.status !== 'approved')) warning = s?.hold_reason ? `On hold after release: ${s.hold_reason}` : 'Settlement is no longer approved';
    } else {
      paid = (await db.query(`select amount_paise + short_paise amount_paise, vendor_id beneficiary_id, utr from advance_payments where batch_id=$1 and vendor_id=$2 and status='recorded' and kind='bank'`, [l.advance_batch_id, l.beneficiary_id])).rows[0];
    }
    if (!paid && !warning && !l.active && b.status !== 'cancelled') warning = 'The bank returned this payment: put it on a new batch, or record the new payment';
    const ben = (await db.query('select name from vendors where id=$1', [l.beneficiary_id])).rows[0].name;
    rows.push({ settlement_id: l.settlement_id ?? null, advance_batch_id: l.advance_batch_id ?? null, beneficiary_id: l.beneficiary_id, ref: l.bank_ref, source: l.settlement_no ?? l.adv_no, leg: l.leg, beneficiary: ben, amount_paise: String(l.amount_paise), diesel_paise: String(l.diesel_paise), utr: paid?.utr ?? null, warning, lrs: l.lrs,
      state: !paid ? 'awaiting_payment' : (BigInt(paid.amount_paise) === BigInt(l.amount_paise) && paid.beneficiary_id === l.beneficiary_id ? 'paid' : 'mismatch') });
  }
  const sum = (s: string) => rows.filter((r) => r.state === s).reduce((x, r) => x + BigInt(r.amount_paise), 0n); const lineTotal = rows.reduce((x, r) => x + BigInt(r.amount_paise), 0n);
  return { batch: b, rows, line_total_paise: lineTotal.toString(), total_matches: lineTotal === BigInt(b.total_paise), paid_paise: sum('paid').toString(), awaiting_paise: sum('awaiting_payment').toString(), mismatches: rows.filter((r) => r.state === 'mismatch').length, warnings: rows.filter((r) => r.warning).length };
}

export async function listBankBatches(db: Db, actor: Actor) { requireAbility(actor, 'bank.view'); return (await db.query(`select id, batch_no, status, line_count, total_paise::text total_paise, template_label, prepared_at, file_sha256 from bank_batches order by prepared_at desc`)).rows; }
export async function bankAudit(db: Db, actor: Actor, id: string) { requireAbility(actor, 'bank.view'); return (await db.query(`select a.id, a.action, a.at, e.full_name actor, a.reason, a.detail from audit_events a left join employees e on e.id=a.actor_employee_id where a.entity_type='bank_batch' and a.entity_id=$1 order by a.at, a.id`, [id])).rows; }

/** Cancels a batch that has no recorded payment, freeing its lines. A released file cannot be recalled: the cancellation is recorded and Finance must not upload it. */
export async function cancelBankBatch(db: Db, actor: Actor, id: string, reason: string) {
  requireAbility(actor, 'bank.prepare');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  const b = (await db.query('select * from bank_batches where id=$1 for update', [id])).rows[0]; if (!b) throw notFound('Batch not found');
  if (b.status === 'cancelled') throw conflict('This batch is already cancelled');
  if (b.status !== 'prepared') requireAbility(actor, 'bank.approve'); // undoing an approved file is the approver's call
  if ((await reconcileBatch(db, actor, id)).rows.some((r) => r.state !== 'awaiting_payment')) throw conflict('A payment is already recorded against a line of this batch; it cannot be cancelled');
  await db.query(`update bank_batches set status='cancelled', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 where id=$1`, [id, actor.employeeId, reason.trim()]);
  await db.query('update bank_batch_lines set active=false where batch_id=$1', [id]);
  await audit(db, actor, { entityType: 'bank_batch', entityId: id, action: 'cancel', from: b.status, reason: reason.trim(), detail: { batch_no: b.batch_no, was_released: b.status === 'released' } });
}

/** What a batch can carry today. The tests hold the unsupported ones to account. */
export const BANK_PAYMENT_TYPES = [
  { type: 'Vendor settlement, freight (net of TDS and recoveries)', supported: true, note: 'Approved settlement with no hold and an unpaid base amount.' },
  { type: 'Vendor settlement, GST leg', supported: true, note: 'Only after the vendor invoice is verified in GSTR-2B.' },
  { type: 'Advance sheet, bank part', supported: true, note: 'A verified sheet whose LRs are on no approved settlement. The diesel part is not a bank payment and is left out of the total.' },
  { type: 'Single trip advance outside a verified sheet', supported: false, note: 'Excluded for now: put it on an advance sheet and verify the sheet.' },
  { type: 'Client refunds, payroll, other payees', supported: false, note: 'Not supported.' },
] as const;

export interface BankAttentionItem { kind: 'hold' | 'invalid' | 'awaiting' | 'mismatch' | 'gst_wait' | 'approval'; ref: string; who: string; reason: string; amount_paise: string | null; href: string | null; fix: string }
/** One list of everything Finance must look at on the Bank page, each with the reason and the record that resolves it. Links are given only when the viewer can open the target. */
export async function bankAttention(db: Db, actor: Actor, can: (ability: string) => boolean): Promise<BankAttentionItem[]> {
  requireAbility(actor, 'bank.view');
  const out: BankAttentionItem[] = []; const stl = (id: string) => can('settlement.view') ? `/settlements/${id}` : null;
  const held = (await db.query(`select s.id, s.settlement_no, s.hold_reason, (s.base_payable_paise + s.gst_paise)::text amt, v.name from vendor_settlements s join vendors v on v.id=s.beneficiary_id where s.status='approved' and s.hold_reason is not null order by s.settlement_no`)).rows;
  for (const h of held) out.push({ kind: 'hold', ref: h.settlement_no, who: h.name, reason: h.hold_reason, amount_paise: h.amt, href: stl(h.id), fix: 'Open settlement' });
  const gst = (await db.query(`select s.id, s.settlement_no, s.gst_paise::text amt, v.name from vendor_settlements s join vendors v on v.id=s.beneficiary_id where s.status='approved' and s.hold_reason is null and s.gst_paise > 0
      and not exists (select 1 from settlement_gst_verifications g where g.settlement_id=s.id) and not exists (select 1 from settlement_payments p where p.settlement_id=s.id and p.leg='gst' and p.status='recorded') order by s.settlement_no`)).rows;
  for (const g of gst) out.push({ kind: 'gst_wait', ref: g.settlement_no, who: g.name, reason: 'GST leg cannot be batched until the vendor invoice is verified in GSTR-2B', amount_paise: g.amt, href: stl(g.id), fix: 'Verify GST' });
  const pv = await previewBankBatch(db, actor);
  for (const l of pv.lines) {
    const own = l.problems.filter((p) => !p.startsWith('Already in batch'));
    if (own.length) out.push({ kind: 'invalid', ref: `${l.ref} · ${l.leg === 'gst' ? 'GST' : l.leg === 'advance' ? 'Advance' : 'Freight'}`, who: l.beneficiary, reason: own.join('; '), amount_paise: l.amount_paise, href: l.beneficiary_id ? `/masters/vendor/${l.beneficiary_id}` : null, fix: 'Open beneficiary' });
  }
  const batches = (await db.query(`select id, batch_no, status, prepared_by from bank_batches where status in ('prepared','approved','released') order by prepared_at`)).rows;
  for (const b of batches) {
    if (b.status === 'prepared' && can('bank.approve') && notOwner(actor, b.prepared_by)) out.push({ kind: 'approval', ref: b.batch_no, who: 'Batch', reason: 'Prepared by another Finance user; waiting for your approval', amount_paise: null, href: `/bank/${b.id}`, fix: 'Review and approve' });
    if (b.status !== 'released') continue;
    for (const r of (await reconcileBatch(db, actor, b.id)).rows) {
      if (r.state === 'paid') continue;
      const href = r.settlement_id ? stl(r.settlement_id) : r.advance_batch_id && can('advance.view') ? `/advances/${r.advance_batch_id}` : null;
      out.push({ kind: r.state === 'mismatch' ? 'mismatch' : 'awaiting', ref: `${r.source} · ${b.batch_no}`, who: r.beneficiary, reason: r.state === 'mismatch' ? `Recorded payment differs from the batch line (UTR ${r.utr ?? 'none'})` : r.warning ?? 'File generated; no payment recorded yet', amount_paise: r.amount_paise, href, fix: r.state === 'mismatch' ? 'Check payment' : 'Record payment with UTR' });
    }
  }
  return out;
}

export const BATCH_LABEL: Record<string, string> = { prepared: 'Prepared · awaiting a second Finance user', approved: 'Approved · file not yet generated', released: 'File generated · payments recorded separately', cancelled: 'Cancelled', generated: 'File generated' };
