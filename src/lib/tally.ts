// Phase 4C: Tally voucher export from posted ledger entries. SYNTHETIC MAPPING AND FORMAT: placeholders until Finance supplies the Tally import format and ledger mapping.
// A ledger entry can be exported once (unique while its export is live); cancelling an export frees its entries. Nothing is sent to Tally.
import { createHash } from 'node:crypto';
import type { Db } from './db';
import { type Actor, requireAbility, can, isSelf } from './access';
import { audit } from './audit';
import { conflict, forbidden, invalid, notFound } from './errors';
import { paiseToRupees } from './money';
import { putObject, getObject } from './objectstore';
import { istDate, isValidDate } from './time';

export const TALLY_MAPPING_LABEL = 'SYNTHETIC TALLY MAPPING v0 - NOT FOR IMPORT - replace with Finance\'s ledger mapping and Tally import format';
type Map1 = { voucher: string; counter: string };
/** Counter-ledger and voucher type per entry type. The party ledger is the client or vendor; a positive client amount debits the client, a positive vendor amount credits the vendor. */
export const SYNTHETIC_MAP: Record<string, Map1> = {
  debit_note: { voucher: 'Debit Note', counter: 'SYN Sales - Debit Notes' }, credit_note: { voucher: 'Credit Note', counter: 'SYN Sales Returns' },
  balance_adjustment: { voucher: 'Journal', counter: 'SYN Adjustments and Write-offs' },
  invoice: { voucher: 'Sales', counter: 'SYN Sales - Freight' }, receipt: { voucher: 'Receipt', counter: 'SYN Bank Receipts' },
  vendor_settlement: { voucher: 'Journal', counter: 'SYN Freight Expense' }, vendor_gst: { voucher: 'Journal', counter: 'SYN Input GST' },
  vendor_payment: { voucher: 'Payment', counter: 'SYN HDFC Bank' }, vendor_advance_applied: { voucher: 'Journal', counter: 'SYN Vendor Advances' },
  vendor_tds: { voucher: 'Journal', counter: 'SYN TDS Payable' }, vendor_charge: { voucher: 'Journal', counter: 'SYN Other Vendor Charges' },
  vendor_recovery: { voucher: 'Journal', counter: 'SYN Vendor Recoveries' }, extra_payment: { voucher: 'Journal', counter: 'SYN Extra Vendor Payments' },
  vendor_refund: { voucher: 'Receipt', counter: 'SYN HDFC Bank' }, vendor_onboarding_recovery: { voucher: 'Journal', counter: 'SYN Onboarding Recovery' },
};
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const csv = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export interface TallyBlocker { source_key: string; entry_type: string; party: string | null; amount_paise: string; reason: string; settlement_id: string | null; invoice_id: string | null; party_type: string; party_id: string }
export interface Voucher { entry_id: string; source_key: string; date: string; voucher_type: string; debit: string; credit: string; amount_paise: string; narration: string }

/** Entries posted in the period (IST), the vouchers they map to, those already exported, and blocking problems. Read-only. */
export async function previewTally(db: Db, actor: Actor, from: string, to: string) {
  requireAbility(actor, 'tally.view');
  if (!isValidDate(from) || !isValidDate(to) || from > to) throw invalid({ period: 'Enter a valid period (from on or before to)' });
  const rows = (await db.query(`select l.id, l.party_type, l.party_id, l.entry_type, l.amount_paise::text amt, l.source_key, l.settlement_id, l.invoice_id, (l.posted_at at time zone 'Asia/Kolkata')::date::text d,
      coalesce(c.name, v.name) party, s.status stl_status, s.settlement_no, i.invoice_no, x.export_no
    from ledger_entries l left join clients c on l.party_type='client' and c.id=l.party_id left join vendors v on l.party_type='vendor' and v.id=l.party_id
    left join vendor_settlements s on s.id=l.settlement_id left join invoices i on i.id=l.invoice_id
    left join (select e.ledger_entry_id, t.export_no from tally_export_entries e join tally_exports t on t.id=e.export_id where e.active) x on x.ledger_entry_id=l.id
    where (l.posted_at at time zone 'Asia/Kolkata')::date between $1 and $2 order by l.posted_at, l.id`, [from, to])).rows;
  const vouchers: Voucher[] = []; const exported: { source_key: string; export_no: string }[] = []; const problems: string[] = []; let zero = 0;
  const blockers: TallyBlocker[] = []; const block = (r: any, reason: string) => { problems.push(`${r.source_key}: ${reason}`); blockers.push({ source_key: r.source_key, entry_type: r.entry_type, party: r.party ?? null, amount_paise: r.amt, reason, settlement_id: r.settlement_id, invoice_id: r.invoice_id, party_type: r.party_type, party_id: r.party_id }); };
  for (const r of rows) {
    if (r.export_no) { exported.push({ source_key: r.source_key, export_no: r.export_no }); continue; }
    const amt = BigInt(r.amt); if (amt === 0n) { zero++; continue; }
    const m = SYNTHETIC_MAP[r.entry_type]; if (!m) { block(r, `no ledger mapping for entry type ${r.entry_type}`); continue; }
    if (!r.party) { block(r, 'party not found'); continue; }
    if (r.stl_status === 'cancelled') { block(r, `its settlement ${r.settlement_no} is cancelled`); continue; }
    const abs = (amt < 0n ? -amt : amt).toString();
    // client: + debits the party; vendor: + credits the party; a negative amount flips both
    const partyDebit = r.party_type === 'client' ? amt > 0n : amt < 0n;
    vouchers.push({ entry_id: r.id, source_key: r.source_key, date: r.d, voucher_type: m.voucher, debit: partyDebit ? r.party : m.counter, credit: partyDebit ? m.counter : r.party, amount_paise: abs,
      narration: `${r.entry_type.replace(/_/g, ' ')} ${r.settlement_no ?? r.invoice_no ?? ''}`.trim() });
  }
  const total = vouchers.reduce((x, v) => x + BigInt(v.amount_paise), 0n);
  return { mapping_label: TALLY_MAPPING_LABEL, from, to, vouchers, total_paise: total.toString(), debit_total_paise: total.toString(), credit_total_paise: total.toString(), exported, problems, blockers, skipped_zero: zero, entries_in_period: rows.length };
}

/** Writes the voucher file for the period. Refuses while any entry in the period is unmapped or invalid; entries already exported are left out, so nothing is exported twice. */
export async function generateTally(db: Db, actor: Actor, from: string, to: string, now = new Date()) {
  requireAbility(actor, 'tally.export');
  await db.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`tally:${actor.orgId}`]);
  const pv = await previewTally(db, actor, from, to);
  if (pv.problems.length) throw invalid({ period: `Fix before exporting: ${pv.problems.slice(0, 3).join('; ')}${pv.problems.length > 3 ? ` (+${pv.problems.length - 3} more)` : ''}` });
  if (!pv.vouchers.length) throw conflict(pv.exported.length ? 'Every entry in this period is already exported' : 'There are no ledger entries to export in this period');
  const date = istDate(now); const n = Number((await db.query(`select count(*)::int n from tally_exports where org_id=$1 and export_no like $2`, [actor.orgId, `TLY-${date.replace(/-/g, '')}-%`])).rows[0].n) + 1;
  const no = `TLY-${date.replace(/-/g, '')}-${String(n).padStart(2, '0')}`;
  const debit = pv.vouchers.reduce((x, v) => x + BigInt(v.amount_paise), 0n); const credit = debit; // each voucher is one balanced Dr/Cr pair
  const out = [`# ${TALLY_MAPPING_LABEL}`, 'Voucher No,Date,Voucher Type,Debit Ledger,Credit Ledger,Amount (INR),Narration,Source'];
  const vn = pv.vouchers.map((v, i) => ({ v, no: `${no}-${String(i + 1).padStart(4, '0')}` }));
  for (const { v, no: vno } of vn) out.push([vno, v.date, v.voucher_type, v.debit, v.credit, paiseToRupees(v.amount_paise), v.narration, v.source_key].map(csv).join(','));
  out.push(`# TOTAL,${vn.length} voucher(s),Dr ${paiseToRupees(debit)},Cr ${paiseToRupees(credit)}`);
  const body = out.join('\n') + '\n'; const file = `tally/${actor.orgId}/${no}.csv`; await putObject(file, Buffer.from(body));
  const e = (await db.query(`insert into tally_exports (org_id, export_no, mapping_label, period_from, period_to, voucher_count, total_paise, file_name, file_path, file_sha256, generated_by, approved_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) returning *`,
    [actor.orgId, no, TALLY_MAPPING_LABEL, from, to, vn.length, debit, `${no}.csv`, file, sha(body), actor.employeeId, can(actor, 'tally.approve') ? actor.employeeId : null])).rows[0];
  for (const { v, no: vno } of vn) await db.query(`insert into tally_export_entries (org_id, export_id, ledger_entry_id, voucher_no, voucher_type, debit_ledger, credit_ledger, amount_paise) values ($1,$2,$3,$4,$5,$6,$7,$8)`, [actor.orgId, e.id, v.entry_id, vno, v.voucher_type, v.debit, v.credit, v.amount_paise]);
  await audit(db, actor, { entityType: 'tally_export', entityId: e.id, action: 'generate', detail: { export_no: no, from, to, vouchers: vn.length, total: debit.toString(), sha256: e.file_sha256, mapping: 'synthetic' } });
  return e;
}

export async function listTallyExports(db: Db, actor: Actor) {
  requireAbility(actor, 'tally.view');
  return (await db.query(`select t.id, t.export_no, t.status, t.approved_by, t.generated_by, t.period_from::text period_from, t.period_to::text period_to, t.voucher_count, t.total_paise::text total_paise, t.mapping_label, t.generated_at, t.file_sha256, t.cancelled_at, t.cancel_reason, ce.full_name cancelled_by_name, t.import_company,
      (select count(*)::int from audit_events a where a.entity_type='tally_export' and a.entity_id=t.id::text and a.action='download') downloads,
      (select count(*)::int from tally_export_entries e where e.export_id=t.id and e.outcome='accepted') accepted, (select count(*)::int from tally_export_entries e where e.export_id=t.id and e.outcome='rejected') rejected
    from tally_exports t left join employees ce on ce.id=t.cancelled_by order by t.generated_at desc`)).rows;
}
/** An export made without approval rights is released here; "Cancel export" is the way to refuse it. */
export async function approveTally(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'tally.approve');
  const t = (await db.query('select * from tally_exports where id=$1 for update', [id])).rows[0]; if (!t) throw notFound('Export not found');
  if (t.status !== 'generated' || t.approved_by) throw conflict('This export is not waiting for approval');
  if (isSelf(actor, t.generated_by)) throw forbidden('A different person must approve an export you generated');
  await db.query('update tally_exports set approved_by=$2 where id=$1', [id, actor.employeeId]);
  await audit(db, actor, { entityType: 'tally_export', entityId: id, action: 'approve', detail: { export_no: t.export_no } });
}
/** The status TripPe can actually verify. A downloaded file is "exported"; only a recorded test-company result says anything about Tally accepting it. */
export function tallyStatusLabel(e: { status: string; approved_by?: string | null; downloads: number; accepted: number; rejected: number; voucher_count: number }): { label: string; tone: 'good' | 'warn' | 'bad' | 'due' } {
  if (e.status === 'cancelled') return { label: 'Cancelled', tone: 'bad' };
  if (e.approved_by === null) return { label: 'Waiting for Finance Head approval', tone: 'due' };
  if (e.accepted || e.rejected) return { label: `Tally result recorded: ${e.accepted} accepted, ${e.rejected} rejected`, tone: e.rejected ? 'warn' : 'good' };
  if (e.downloads > 0) return { label: 'Exported · Tally acceptance unverified', tone: 'warn' };
  return { label: 'File generated · not downloaded', tone: 'due' };
}
export async function tallyAudit(db: Db, actor: Actor, id: string) { requireAbility(actor, 'tally.view'); return (await db.query(`select a.id, a.action, a.at, e.full_name actor, a.reason, a.detail from audit_events a left join employees e on e.id=a.actor_employee_id where a.entity_type='tally_export' and a.entity_id=$1 order by a.at, a.id`, [id])).rows; }

export async function downloadTally(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'tally.export');
  const t = (await db.query('select * from tally_exports where id=$1', [id])).rows[0]; if (!t) throw notFound('Export not found');
  if (t.status === 'cancelled') throw conflict('This export was cancelled');
  if (!t.approved_by) throw conflict('The Finance Head has not approved this export yet');
  const body = await getObject(t.file_path); if (sha(body) !== t.file_sha256) throw conflict('The stored export file no longer matches its checksum');
  await audit(db, actor, { entityType: 'tally_export', entityId: id, action: 'download', detail: { export_no: t.export_no, sha256: t.file_sha256 } });
  return { name: t.file_name as string, body };
}

export interface TallyResult { voucher_no: string; outcome: 'accepted' | 'rejected'; tally_ref?: string; reason?: string }
/** Finance records what the test-company import did with each voucher. Accepted vouchers keep their Tally identifier and are never exported again; rejected ones are freed
 *  for a corrected export. Replaying the same result is a no-op; a different identifier for an accepted voucher, or flipping an accepted voucher, is refused. */
export async function recordTallyOutcome(db: Db, actor: Actor, id: string, i: { company?: string; evidence_ref?: string; results?: TallyResult[] }, now = new Date()) {
  requireAbility(actor, 'tally.export');
  const e: Record<string, string> = {}; if (!(i.company ?? '').trim()) e.company = 'Name the Tally test company the file was imported into'; if (!(i.evidence_ref ?? '').trim()) e.evidence_ref = 'Give the import log or screenshot reference';
  if (!i.results?.length) e.results = 'Record at least one voucher result'; if (Object.keys(e).length) throw invalid(e);
  const t = (await db.query('select * from tally_exports where id=$1 for update', [id])).rows[0]; if (!t) throw notFound('Export not found'); if (t.status === 'cancelled') throw conflict('This export was cancelled');
  if (!t.approved_by) throw conflict('The Finance Head has not approved this export yet');
  const rows = new Map((await db.query('select * from tally_export_entries where export_id=$1 for update', [id])).rows.map((r) => [r.voucher_no as string, r]));
  let changed = 0;
  for (const r of i.results!) {
    const row = rows.get(r.voucher_no); if (!row) throw invalid({ results: `${r.voucher_no} is not in this export` });
    const ref = (r.tally_ref ?? '').trim(); const why = (r.reason ?? '').trim();
    if (r.outcome === 'accepted') {
      if (!ref) throw invalid({ results: `${r.voucher_no}: enter the identifier Tally gave the accepted voucher` });
      if (row.outcome === 'accepted') { if (row.tally_ref !== ref) throw conflict(`${r.voucher_no} is already accepted as ${row.tally_ref}`); continue; }
      if (row.outcome === 'rejected') throw conflict(`${r.voucher_no} was rejected; export the entry again instead`);
      await db.query(`update tally_export_entries set outcome='accepted', tally_ref=$2, outcome_at=$3, outcome_by=$4 where id=$1`, [row.id, ref, now, actor.employeeId]); changed++;
    } else if (r.outcome === 'rejected') {
      if (!why) throw invalid({ results: `${r.voucher_no}: give the rejection reason` });
      if (row.outcome === 'accepted') throw conflict(`${r.voucher_no} is already accepted; it needs the reversal path, not a rejection`);
      if (row.outcome === 'rejected') continue;
      await db.query(`update tally_export_entries set outcome='rejected', reject_reason=$2, outcome_at=$3, outcome_by=$4, active=false where id=$1`, [row.id, why, now, actor.employeeId]); changed++; // freed: the entry can go into a corrected export
    } else throw invalid({ results: `${r.voucher_no}: outcome must be accepted or rejected` });
  }
  await db.query(`update tally_exports set import_company=$2, import_evidence_ref=$3, import_recorded_at=$4, import_recorded_by=$5 where id=$1`, [id, i.company!.trim(), i.evidence_ref!.trim(), now, actor.employeeId]);
  await audit(db, actor, { entityType: 'tally_export', entityId: id, action: 'record_outcome', detail: { export_no: t.export_no, company: i.company!.trim(), evidence: i.evidence_ref!.trim(), changed, accepted: i.results!.filter((r) => r.outcome === 'accepted').length, rejected: i.results!.filter((r) => r.outcome === 'rejected').length } });
  return tallyStatus(db, actor, id);
}
/** Exported / accepted / rejected counts and amounts for one export. Accepted + rejected + still-exported equals the export total. */
export async function tallyStatus(db: Db, actor: Actor, id: string) {
  requireAbility(actor, 'tally.view');
  const t = (await db.query('select * from tally_exports where id=$1', [id])).rows[0]; if (!t) throw notFound('Export not found');
  const by = Object.fromEntries((await db.query(`select outcome, count(*)::int n, coalesce(sum(amount_paise),0)::text amt from tally_export_entries where export_id=$1 group by outcome`, [id])).rows.map((r) => [r.outcome, { n: r.n, paise: r.amt }]));
  const g = (k: string) => by[k] ?? { n: 0, paise: '0' }; const total = BigInt(g('exported').paise) + BigInt(g('accepted').paise) + BigInt(g('rejected').paise);
  return { export_no: t.export_no as string, exported: g('exported'), accepted: g('accepted'), rejected: g('rejected'), reconciled: total === BigInt(t.total_paise), company: t.import_company as string | null, evidence_ref: t.import_evidence_ref as string | null };
}
/** Compares a closed month's accepted vouchers with figures from an approved sample (supplied by Finance). Voucher count and total must both agree. */
export async function validateMonthAgainstSample(db: Db, actor: Actor, month: string, sample: { voucher_count: number; total_paise: string }) {
  requireAbility(actor, 'tally.view');
  if (!/^\d{4}-\d{2}$/.test(month)) throw invalid({ month: 'Use YYYY-MM' });
  const r = (await db.query(`select count(*)::int n, coalesce(sum(e.amount_paise),0)::text amt from tally_export_entries e join ledger_entries l on l.id=e.ledger_entry_id where e.outcome='accepted' and to_char(l.posted_at at time zone 'Asia/Kolkata','YYYY-MM')=$1`, [month])).rows[0];
  return { month, accepted_count: r.n, accepted_paise: r.amt, sample_count: sample.voucher_count, sample_paise: String(sample.total_paise), matches: r.n === sample.voucher_count && BigInt(r.amt) === BigInt(sample.total_paise) };
}

/** Cancels an export that has no accepted voucher and frees its entries for a corrected export. An export with an accepted voucher needs the approved reversal path (not built: it needs the Tally version and voucher format). */
export async function cancelTally(db: Db, actor: Actor, id: string, reason: string) {
  requireAbility(actor, 'tally.export');
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  const t = (await db.query('select * from tally_exports where id=$1 for update', [id])).rows[0]; if (!t) throw notFound('Export not found');
  if (t.status !== 'generated') throw conflict('This export is already cancelled');
  if ((await db.query(`select 1 from tally_export_entries where export_id=$1 and outcome='accepted'`, [id])).rowCount) throw conflict('Tally accepted vouchers from this export. It cannot be cancelled; a reversal or correction needs the approved reversal path');
  await db.query(`update tally_exports set status='cancelled', cancelled_by=$2, cancelled_at=now(), cancel_reason=$3 where id=$1`, [id, actor.employeeId, reason.trim()]);
  await db.query('update tally_export_entries set active=false where export_id=$1', [id]);
  await audit(db, actor, { entityType: 'tally_export', entityId: id, action: 'cancel', reason: reason.trim(), detail: { export_no: t.export_no } });
}
