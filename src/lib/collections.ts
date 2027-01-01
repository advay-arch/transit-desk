// Phase 3: receipts (bank + client TDS), allocations, reversals, credit/debit notes, follow-ups, in-app reminders.
import { postLedger } from './ledger';
import { seriesFy } from './invoices';
import { nextSeq } from './trips';
import { effectiveSettings } from './workflow';
import type { Db } from './db';
import { type Actor, clientInScope, requireAbility, isSelf, can } from './access';
import { conflict, forbidden, invalid, notFound } from './errors';
import { isValidDate, istDate } from './time';
import { rupeesToPaise } from './money';
import { ev } from './delivery';
import { invoiceBalance } from './invoices';
import { clientScope } from './scope';
import { windowSql, type HistoryWindow } from './retention';
import type { Row } from './trips';

export interface ReceiptInput {
  client_id?: string; received_date?: string; bank?: string; tds?: string; bank_ref?: string; tds_ref?: string; proof_ref?: string; request_key?: string;
  allocations?: { invoice_id: string; bank?: string; tds?: string }[];
}
const paise = (v: string | undefined, field: string, e: Record<string, string>) => { const s = (v ?? '').trim(); if (!s) return 0n; const p = rupeesToPaise(s); if (p === null) { e[field] = 'Enter an amount with at most 2 decimals'; return 0n; } return p; };

/** Records one receipt (bank + TDS) and applies it to approved, submitted invoices. Idempotent on request_key; refuses over-allocation (also enforced by the database). */
export async function recordReceipt(db: Db, actor: Actor, input: ReceiptInput, now = new Date()): Promise<{ receipt: Row; allocations: Row[]; replayed: boolean }> {
  requireAbility(actor, 'receipt.record');
  const e: Record<string, string> = {};
  if (!input.client_id) e.client_id = 'Choose the client';
  const key = (input.request_key ?? '').trim(); if (!key) e.request_key = 'A request key is required so a retry cannot record the receipt twice';
  if (Object.keys(e).length) throw invalid(e);
  if (!clientInScope(actor, input.client_id!)) throw forbidden('This client is outside your assigned scope');
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,2))', [`${actor.orgId}:receipt:${key}`]);
  const prior = (await db.query('select * from receipts where org_id=$1 and request_key=$2', [actor.orgId, key])).rows[0];
  if (prior) {
    const same = prior.client_id === input.client_id && String(prior.bank_paise) === String(paise(input.bank, 'bank', {})) && String(prior.tds_paise) === String(paise(input.tds, 'tds', {})) && String(prior.received_date instanceof Date ? istDate(prior.received_date) : prior.received_date).slice(0, 10) === (input.received_date ?? '');
    if (!same) throw conflict('This request key was already used for a different receipt');
    return { receipt: prior, allocations: (await db.query('select * from receipt_allocations where receipt_id=$1', [prior.id])).rows, replayed: true };
  }
  const bank = paise(input.bank, 'bank', e), tds = paise(input.tds, 'tds', e);
  if (bank + tds <= 0n && !e.bank && !e.tds) e.bank = 'Enter a bank amount, a TDS amount, or both';
  const today = istDate(now);
  if (!input.received_date || !isValidDate(input.received_date)) e.received_date = 'Enter the receipt date'; else if (input.received_date > today) e.received_date = 'Receipt date cannot be in the future';
  if (tds > 0n && !(input.tds_ref ?? '').trim()) e.tds_ref = 'Client TDS needs its certificate or deduction reference';
  if (bank > 0n && !(input.bank_ref ?? '').trim()) e.bank_ref = 'Enter the bank reference (UTR or cheque number)';
  const al = input.allocations ?? []; if (!al.length) e.allocations = 'Apply the receipt to at least one invoice';
  if (Object.keys(e).length) throw invalid(e);
  const parsed = al.map((a, i) => ({ invoice_id: a.invoice_id, bank: paise(a.bank, `allocations.${i}.bank`, e), tds: paise(a.tds, `allocations.${i}.tds`, e) }));
  if (Object.keys(e).length) throw invalid(e);
  const sumB = parsed.reduce((s, a) => s + a.bank, 0n), sumT = parsed.reduce((s, a) => s + a.tds, 0n);
  if (sumB !== bank || sumT !== tds) throw invalid({ allocations: `Allocations (bank ${sumB / 100n}.${String(sumB % 100n).padStart(2, '0')}, TDS ${sumT / 100n}.${String(sumT % 100n).padStart(2, '0')}) must equal the receipt exactly. Unapplied (on-account) cash is not enabled until the owner approves it.` });
  const distinct = [...new Set(parsed.map((a) => a.invoice_id))];
  if (distinct.length !== parsed.length) throw invalid({ allocations: 'List each invoice once' });
  if (distinct.length > 1 && (await effectiveSettings(db, now)).p3_policy.mixed_invoice_receipts !== 'yes') throw conflict('One receipt across several invoices is not enabled: the owner has not approved this treatment (policy missing).');
  const invs = (await db.query('select * from invoices where id = any($1) order by id for update', [distinct])).rows;
  if (invs.length !== distinct.length) throw notFound('Invoice not found');
  const before: Record<string, bigint> = {};
  for (const inv of invs) {
    if (inv.client_id !== input.client_id) throw invalid({ allocations: `${inv.invoice_no} belongs to a different client` });
    if (inv.status !== 'approved' || !inv.submitted_on) throw invalid({ allocations: `${inv.invoice_no} must be approved and submitted before a receipt is applied` });
    if (input.received_date! < inv.submitted_on) throw invalid({ received_date: `Receipt date is before ${inv.invoice_no} was submitted (${inv.submitted_on})` });
    const b = await invoiceBalance(db, inv.id); before[inv.id] = b.outstanding;
    const a = parsed.find((x) => x.invoice_id === inv.id)!;
    if (a.bank + a.tds > b.outstanding) throw invalid({ allocations: `${inv.invoice_no}: applying ${(a.bank + a.tds) / 100n} would exceed the balance of ${b.outstanding / 100n}.${String(b.outstanding % 100n).padStart(2, '0')}` });
  }
  await db.query('savepoint rcpt');
  let receipt: Row;
  try {
    receipt = (await db.query(`insert into receipts (org_id, client_id, received_date, bank_paise, tds_paise, bank_ref, tds_ref, proof_ref, request_key, recorded_by) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
      [actor.orgId, input.client_id, input.received_date, bank, tds, (input.bank_ref ?? '').trim() || null, (input.tds_ref ?? '').trim() || null, (input.proof_ref ?? '').trim() || null, key, actor.employeeId])).rows[0];
  } catch (err: any) {
    await db.query('rollback to savepoint rcpt');
    if (err.code === '23505') throw conflict(`Bank reference ${input.bank_ref} is already recorded for this client (duplicate receipt)`);
    throw err;
  }
  const allocations: Row[] = [];
  for (const a of parsed) {
    if (a.bank + a.tds === 0n) continue;
    allocations.push((await db.query(`insert into receipt_allocations (org_id, receipt_id, invoice_id, bank_paise, tds_paise) values ($1,$2,$3,$4,$5) returning *`, [actor.orgId, receipt.id, a.invoice_id, a.bank, a.tds])).rows[0]);
    const row = allocations[allocations.length - 1];
    await postLedger(db, actor, { party: 'client', partyId: input.client_id!, type: 'receipt', amount: -(a.bank + a.tds), key: `rcpt:${row.id}`, invoiceId: a.invoice_id });
    const after = await invoiceBalance(db, a.invoice_id);
    await ev(db, actor, 'invoice', a.invoice_id, 'receipt_applied', { effectiveDate: input.received_date, detail: { receiptId: receipt.id, bank: a.bank.toString(), tds: a.tds.toString(), before: before[a.invoice_id].toString(), after: after.outstanding.toString() } });
  }
  return { receipt, allocations, replayed: false };
}

export async function requestReceiptReversal(db: Db, actor: Actor, receiptId: string, reason: string): Promise<Row> {
  requireAbility(actor, 'receipt.reverse.request');
  const r = (await db.query('select * from receipts where id=$1 for update', [receiptId])).rows[0];
  if (!r || !clientInScope(actor, r.client_id)) throw notFound('Receipt not found');
  if (r.status !== 'active') throw conflict(`A ${r.status.replace('_', ' ')} receipt cannot be reversed`);
  if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  const u = (await db.query(`update receipts set status='reversal_pending', reversal_reason=$2, reversal_requested_by=$3 where id=$1 returning *`, [receiptId, reason.trim(), actor.employeeId])).rows[0];
  await ev(db, actor, 'receipt', receiptId, 'reversal_requested', { reason: reason.trim() });
  return u;
}
/** A reversal takes effect only when someone other than the requester approves it; balances are restored and history kept. */
export async function decideReceiptReversal(db: Db, actor: Actor, receiptId: string, decision: 'approve' | 'reject', reason = ''): Promise<Row> {
  requireAbility(actor, 'receipt.reverse.approve');
  const r = (await db.query('select * from receipts where id=$1 for update', [receiptId])).rows[0];
  if (!r || !clientInScope(actor, r.client_id)) throw notFound('Receipt not found');
  if (r.status !== 'reversal_pending') throw conflict('No reversal is waiting for a decision on this receipt');
  if (isSelf(actor, r.reversal_requested_by)) throw forbidden('A different person must decide the reversal you requested');
  if (decision === 'reject') { const u = (await db.query(`update receipts set status='active', reversal_reason=null, reversal_requested_by=null where id=$1 returning *`, [receiptId])).rows[0]; await ev(db, actor, 'receipt', receiptId, 'reversal_rejected', { reason }); return u; }
  for (const al of (await db.query('update receipt_allocations set reversed=true where receipt_id=$1 and not reversed returning *', [receiptId])).rows)
    await postLedger(db, actor, { party: 'client', partyId: r.client_id, type: 'receipt', amount: BigInt(al.bank_paise) + BigInt(al.tds_paise), key: `rcpt:${al.id}:rev`, invoiceId: al.invoice_id });
  const u = (await db.query(`update receipts set status='reversed', reversed_by=$2, reversed_at=now() where id=$1 returning *`, [receiptId, actor.employeeId])).rows[0];
  await ev(db, actor, 'receipt', receiptId, 'reversed', { reason: reason.trim() || null });
  return u;
}

/** Phase 4 bank-matching input: ONLY the bank portion of active receipts. TDS never appears here. */
export async function bankMatchingFeed(db: Db, actor: Actor) {
  requireAbility(actor, 'receipt.record');
  const p: unknown[] = []; const w = clientScope(actor, p, 'r.client_id'); w.push(`r.status in ('active','reversal_pending')`, 'r.bank_paise > 0');
  return (await db.query(`select r.id receipt_id, r.client_id, c.name client_name, r.received_date, r.bank_paise::text bank_paise, r.bank_ref from receipts r join clients c on c.id=r.client_id where ${w.join(' and ')} order by r.received_date, r.created_at`, p)).rows;
}

export async function listReceipts(db: Db, actor: Actor, window?: HistoryWindow) {
  if (!can(actor, 'receipt.reverse.request') && !can(actor, 'receipt.reverse.approve')) requireAbility(actor, 'receipt.record'); // whoever decides a reversal must see the receipt
  const p: unknown[] = []; const w = clientScope(actor, p, 'r.client_id');
  // an old receipt stays while it awaits a reversal decision or any invoice it paid is still unpaid
  if (window) w.push(windowSql('r.received_date', `(r.status = 'reversal_pending' or exists (select 1 from receipt_allocations a where a.receipt_id = r.id and invoice_outstanding(a.invoice_id) > 0))`, window, p));
  return (await db.query(`select r.*, c.name client_name, (select string_agg(i.invoice_no, ', ') from receipt_allocations a join invoices i on i.id=a.invoice_id where a.receipt_id=r.id) invoices from receipts r join clients c on c.id=r.client_id ${w.length ? 'where ' + w.join(' and ') : ''} order by r.created_at desc`, p)).rows;
}

// ---------- notes ----------
export interface NoteInput { kind?: string; invoice_id?: string; amount?: string; note_date?: string; reason?: string; adjustment_id?: string }
async function noteGuards(db: Db, actor: Actor, i: NoteInput, now: Date) {
  const e: Record<string, string> = {};
  if (!['credit', 'debit'].includes(i.kind ?? '')) e.kind = 'Choose credit or debit note';
  const amt = rupeesToPaise(i.amount ?? ''); if (amt === null || amt <= 0n) e.amount = 'Enter an amount above zero (max 2 decimals)';
  if (!(i.reason ?? '').trim()) e.reason = 'Give the reason';
  if (!i.note_date || !isValidDate(i.note_date)) e.note_date = 'Enter the note date'; else if (i.note_date > istDate(now)) e.note_date = 'Note date cannot be in the future';
  if (Object.keys(e).length) throw invalid(e);
  const inv = (await db.query('select * from invoices where id=$1 for update', [i.invoice_id])).rows[0];
  if (!inv || !clientInScope(actor, inv.client_id)) throw notFound('Invoice not found');
  if (inv.status !== 'approved') throw conflict('Notes are raised against an approved invoice');
  if (i.note_date! < inv.invoice_date) throw invalid({ note_date: 'Note date cannot be before the invoice date' });
  if (i.kind === 'credit' && amt! > (await invoiceBalance(db, inv.id)).outstanding) throw invalid({ amount: 'A credit note cannot exceed the outstanding balance of the invoice' });
  return { inv, amt: amt! };
}
/** Credit and debit notes have separate issuance series per financial year (P3-11). Numbers are issued only when Finance approves, so a rejected draft never leaves a gap. */
async function issueNoteNumber(db: Db, actor: Actor, kind: string, noteDate: string, now: Date) {
  const bs = (await effectiveSettings(db, now)).billing;
  const prefix = kind === 'credit' ? bs.credit_prefix : bs.debit_prefix;
  if (!prefix) throw conflict(`The ${kind} note series is not configured. Set its prefix in Billing Settings before approving.`);
  const fy = await seriesFy(db, actor.orgId, noteDate);
  return { fy, no: `${prefix}/${fy}/${String(await nextSeq(db, actor.orgId, `note:${kind}:${fy}`, bs.note_start ?? 1)).padStart(4, '0')}` };
}
/** Approved notes post once to the client ledger with an explicit sign: credit reduces what the client owes, debit increases it. */
async function postNoteLedger(db: Db, actor: Actor, n: Row) {
  await postLedger(db, actor, { party: 'client', partyId: n.client_id, type: n.kind === 'credit' ? 'credit_note' : 'debit_note', amount: n.kind === 'credit' ? -BigInt(n.amount_paise) : BigInt(n.amount_paise), key: `note:${n.id}`, invoiceId: n.invoice_id, tripId: n.trip_id, adjustmentId: n.adjustment_id, noteId: n.id });
}
async function insertNote(db: Db, actor: Actor, n: Row): Promise<Row> {
  await db.query('savepoint note');
  try {
    return (await db.query(`insert into notes (org_id, kind, source, client_id, invoice_id, trip_id, adjustment_id, note_no, note_date, amount_paise, reason, status, event_key, proposed_by, reviewed_by, decided_at)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning *`,
      [actor.orgId, n.kind, n.source, n.client_id, n.invoice_id, n.trip_id ?? null, n.adjustment_id ?? null, n.note_no, n.note_date, n.amount, n.reason, n.status, n.event_key, actor.employeeId, n.reviewed_by ?? null, n.status === 'approved' ? new Date() : null])).rows[0];
  } catch (err: any) {
    await db.query('rollback to savepoint note');
    if (err.code === '23505') {
      const dup = (await db.query('select note_no from notes where org_id=$1 and event_key=$2', [actor.orgId, n.event_key])).rows[0];
      if (dup) throw conflict(`This adjustment is already posted as note ${dup.note_no}; it cannot be booked twice`);
      throw conflict(`Note number ${n.note_no} is already used`);
    }
    throw err;
  }
}

/** Manual note: proposed here, decided by someone else. Linking an adjustment uses the same stable event key as the system note, so only one of them can ever exist. */
export async function proposeNote(db: Db, actor: Actor, i: NoteInput, now = new Date()): Promise<Row> {
  requireAbility(actor, 'note.propose');
  const { inv, amt } = await noteGuards(db, actor, i, now);
  let eventKey = `note:${crypto.randomUUID()}`; let tripId: string | null = null;
  if (i.adjustment_id) {
    const a = (await db.query('select a.* from adjustments a join invoice_lrs l on l.trip_id=a.trip_id and l.active where a.id=$1 and l.invoice_id=$2', [i.adjustment_id, inv.id])).rows[0]; // only an LR on this very invoice
    if (!a || a.status !== 'approved' || a.client_effect !== 'credit') throw invalid({ adjustment_id: 'Link an approved client-credit adjustment of an LR on this invoice' });
    if (BigInt(a.client_amount_paise) !== amt) throw invalid({ amount: 'The note amount must equal the approved client credit' });
    eventKey = `adj:${a.id}:client_credit`; tripId = a.trip_id;
  }
  const n = await insertNote(db, actor, { kind: i.kind, source: 'manual', client_id: inv.client_id, invoice_id: inv.id, trip_id: tripId, adjustment_id: i.adjustment_id, note_no: `DRAFT-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, note_date: i.note_date, amount: amt, reason: i.reason!.trim(), status: 'proposed', event_key: eventKey });
  await ev(db, actor, 'invoice', inv.id, 'note_proposed', { reason: n.reason, effectiveDate: n.note_date, detail: { noteId: n.id, kind: n.kind, amount: amt.toString() } });
  return n;
}
export async function reviewNote(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject', reason = '', now = new Date()): Promise<Row> {
  requireAbility(actor, 'note.review');
  const n = (await db.query('select * from notes where id=$1 for update', [id])).rows[0];
  if (!n || !clientInScope(actor, n.client_id)) throw notFound('Note not found');
  if (n.status !== 'proposed') throw conflict(`This note is already ${n.status}`);
  if (isSelf(actor, n.proposed_by)) throw forbidden('A different person must decide a note you proposed');
  if (decision === 'reject' && !reason.trim()) throw invalid({ reason: 'Give the reason' });
  if (decision === 'approve' && n.kind === 'credit') {
    await db.query('select 1 from invoices where id=$1 for update', [n.invoice_id]);
    if (BigInt(n.amount_paise) > (await invoiceBalance(db, n.invoice_id)).outstanding) throw invalid({ amount: 'The credit now exceeds the outstanding balance' });
  }
  const num = decision === 'approve' ? await issueNoteNumber(db, actor, n.kind, n.note_date, now) : null;
  const r = (await db.query(`update notes set status=$2, reviewed_by=$3, review_reason=$4, decided_at=now(), note_no=coalesce($5, note_no), fy=$6, numbered_at=case when $5::text is null then null else now() end where id=$1 returning *`, [id, decision === 'approve' ? 'approved' : 'rejected', actor.employeeId, reason.trim() || null, num?.no ?? null, num?.fy ?? null])).rows[0];
  if (r.status === 'approved') await postNoteLedger(db, actor, r);
  await ev(db, actor, 'invoice', n.invoice_id, `note_${r.status}`, { reason: reason.trim() || null, detail: { noteId: id } });
  return r;
}
/** System credit note from an independently approved client-credit adjustment. Posts once (stable event key); the adjustment's reviewer is the independent decision. */
export async function postAdjustmentCredit(db: Db, actor: Actor, adjustmentId: string, i: { note_date?: string }, now = new Date()): Promise<Row> {
  requireAbility(actor, 'note.review');
  const a = (await db.query('select * from adjustments where id=$1 for update', [adjustmentId])).rows[0];
  if (!a) throw notFound('Adjustment not found');
  if (a.status !== 'approved' || a.client_effect === 'none' || a.invoice_id) throw conflict('Only an approved client charge or credit that is not on an invoice becomes a note');
  const kind = a.client_effect === 'credit' ? 'credit' as const : 'debit' as const; // a charge approved after the invoice went out
  const il = (await db.query(`select invoice_id from invoice_lrs l join invoices i on i.id=l.invoice_id where l.trip_id=$1 and l.active and i.status='approved'`, [a.trip_id])).rows[0];
  if (!il) throw conflict('This LR is not on an approved invoice yet; post the note after the invoice is approved');
  const { inv, amt } = await noteGuards(db, actor, { kind, invoice_id: il.invoice_id, amount: (Number(a.client_amount_paise) / 100).toFixed(2), note_date: i.note_date, reason: a.reason }, now);
  const num = await issueNoteNumber(db, actor, kind, i.note_date!, now);
  const n = await insertNote(db, actor, { kind, source: 'system', client_id: inv.client_id, invoice_id: inv.id, trip_id: a.trip_id, adjustment_id: a.id, note_no: num.no, note_date: i.note_date, amount: amt, reason: a.reason, status: 'approved', event_key: `adj:${a.id}:client_${kind}`, reviewed_by: a.reviewed_by });
  if (kind === 'debit') await db.query('update adjustments set invoice_id=$2 where id=$1', [a.id, inv.id]); // billed now
  await db.query('update notes set fy=$2, numbered_at=now() where id=$1', [n.id, num.fy]);
  await postNoteLedger(db, actor, n);
  await ev(db, actor, 'invoice', inv.id, 'note_approved', { reason: a.reason, effectiveDate: n.note_date, detail: { noteId: n.id, system: true, adjustmentId: a.id } });
  return n;
}

/** A debit note is a choice: Finance may leave a charge approved after the invoice unbilled. It leaves the to-do list; the note can still be posted later. */
export async function leaveUnbilled(db: Db, actor: Actor, adjustmentId: string, reason: string): Promise<void> {
  requireAbility(actor, 'note.review');
  const a = (await db.query(`select a.*, t.client_id, exists(select 1 from invoice_lrs l join invoices i on i.id=l.invoice_id where l.trip_id=a.trip_id and l.active and i.status='approved') billed from adjustments a join trips t on t.id=a.trip_id where a.id=$1 for update of a`, [adjustmentId])).rows[0];
  if (!a || !clientInScope(actor, a.client_id)) throw notFound('Adjustment not found');
  if (a.status !== 'approved' || a.client_effect !== 'charge' || a.invoice_id || !a.billed) throw conflict('Only an approved client charge that missed its invoice can be left unbilled');
  if (!reason.trim()) throw invalid({ reason: 'Say why it is not billed' });
  await ev(db, actor, 'adjustment', adjustmentId, 'left_unbilled', { reason: reason.trim() });
}

// ---------- follow-ups and reminders ----------
export async function addFollowUp(db: Db, actor: Actor, invoiceId: string, f: { comment?: string; next_action?: string; next_date?: string; owner_id?: string }): Promise<Row> {
  requireAbility(actor, 'followup.write');
  const inv = (await db.query('select * from invoices where id=$1', [invoiceId])).rows[0];
  if (!inv || !clientInScope(actor, inv.client_id)) throw notFound('Invoice not found');
  const e: Record<string, string> = {};
  if (!(f.comment ?? '').trim()) e.comment = 'Add a comment';
  if (f.next_date && !isValidDate(f.next_date)) e.next_date = 'Use a valid date';
  if (Object.keys(e).length) throw invalid(e);
  return (await db.query(`insert into collection_followups (org_id, invoice_id, owner_id, comment, next_action, next_date, created_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`,
    [actor.orgId, invoiceId, f.owner_id || actor.employeeId, f.comment!.trim(), f.next_action?.trim() || null, f.next_date || null, actor.employeeId])).rows[0];
}
