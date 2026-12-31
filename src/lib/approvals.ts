// Things waiting for a decision that have no list page of their own. Each queue is one query: its rows are what the Approvals card counts,
// and each row links to the screen that holds the button. Own work is left out for everyone but the Administrator (isSelf / NOT_ME).
import type { Db } from './db';
import { type Actor, can, isAdmin, isLimited } from './access';
import { clientScope, tripScope } from './scope';
import { formatInr } from './money';
import { listSettlements } from './settlements';
import { buildQuote } from './pricing';
import { workRecords } from './work-records';
import { WORK_LABEL } from './work';
import { istDate } from './time';

export interface Item { href: string; title: string; sub?: string; todo: string }
export interface Queue { key: string; label: string; group: 'approval' | 'task'; items: Item[] }
const NOBODY = '00000000-0000-0000-0000-000000000000';
type Row = Record<string, any>;
const LR = `coalesce(t.lr_no, 'Draft ' || coalesce(t.hard_lr_ref, to_char(t.trip_date, 'DD Mon')))`;

export async function approvalQueues(db: Db, a: Actor): Promise<Queue[]> {
  const out: Queue[] = [];
  const me = isAdmin(a) ? NOBODY : a.employeeId; // the Administrator's own work is theirs to approve too
  const add = (key: string, label: string, items: Item[], group: Queue['group'] = 'approval') => out.push({ key, label, group, items });
  /** Rows about a trip: client and manager scope apply. `from` must alias trips as t; $1.. are `params`. */
  const trips = async (select: string, from: string, where: string, params: unknown[] = []) => {
    const p = [...params]; const w = [where, ...tripScope(a, p)];
    return (await db.query(`select t.id trip_id, ${LR} lr, c.name client, ${select} from ${from} join clients c on c.id=t.client_id join routes r on r.id=t.route_id where ${w.join(' and ')} order by t.created_at`, p)).rows as Row[];
  };
  const byClient = async (select: string, from: string, where: string, col: string, params: unknown[] = []) => {
    const p = [...params]; const w = [where, ...clientScope(a, p, col)];
    return (await db.query(`select ${select} from ${from} where ${w.join(' and ')}`, p)).rows as Row[];
  };
  const trip = (x: Row, tab: string, todo: string, sub?: string): Item => ({ href: `/trips/${x.trip_id}${tab}`, title: x.lr, sub: sub ? `${x.client} · ${sub}` : x.client, todo });

  if (can(a, 'trip.cap.exception')) {
    const rows = await trips('to_jsonb(t) trip', 'trips t', `t.status in ('requisition_submitted','trip_draft','trip_submitted','missing_head_review','missing_finance_review') and t.cap_exception_by is null`);
    const items: Item[] = [];
    for (const x of rows) {
      const full = (await db.query('select * from trips where id=$1', [x.trip_id])).rows[0];
      const b = (await buildQuote(db, a, full)).blockers.find((y) => y.code === 'cost_over_cap' || y.code === 'margin_not_positive');
      if (b) items.push(trip(x, '#decide', 'Press “Approve cost or margin exception” and give the reason', b.message));
    }
    add('trip-exception', 'Cost or margin exceptions awaiting you', items);
  }
  if (can(a, 'fixed.amount')) add('trip-fixed', 'Vendor amounts to approve on fixed LRs', (await trips('t.status', 'trips t', `t.status='issued' and t.quote->>'fixedNoLrPrice'='true' and t.fixed_vendor_amount_paise is null and t.advance_zero_at is null`))
    .map((x) => trip(x, '#decide', 'Enter the amount and press “Approve vendor amount”')));
  if (can(a, 'pod.review')) {
    add('trip-pod', 'PODs waiting for you to accept', (await trips('p.reference', 'trips t join pod_records p on p.trip_id=t.id', `p.status='submitted'`))
      .map((x) => trip(x, '?tab=dispatch', 'Accept, mark insufficient or reject the POD', x.reference)));
    add('trip-problem', 'Delivery problems waiting to be cleared', (await trips('d.outcome, d.exception_kind', 'trips t join deliveries d on d.trip_id=t.id', `(d.exception_kind is not null or d.outcome <> 'delivered') and d.exception_cleared_at is null and d.recorded_by <> $1`, [me]))
      .map((x) => trip(x, '?tab=dispatch', 'Press “Clear exception” and say why', x.exception_kind ?? `${x.outcome} delivery`)));
  }
  if (can(a, 'correction.decide')) add('trip-correction', 'Delivery and POD corrections awaiting you', (await trips('x.target, x.reason', 'trips t join corrections x on x.trip_id=t.id', `x.status='pending' and x.requested_by <> $1`, [me]))
    .map((x) => trip(x, '?tab=dispatch', 'Approve or reject the correction', `${x.target === 'pod' ? 'POD' : 'Delivery'}: ${x.reason}`)));
  if (can(a, 'advance.finance')) add('adv-reimbursable', 'Client-reimbursable amounts to accept', (await trips('x.kind, x.amount_paise', 'trips t join reimbursable_actuals x on x.trip_id=t.id', `x.status='staged' and t.status='issued'`))
    .map((x) => trip(x, '?tab=advances', 'Accept or reject the amount', `${x.kind} ${formatInr(x.amount_paise)}`)));
  if (can(a, 'advance.request')) add('adv-mine', 'Advances to finish or send again', (await trips('x.status, t.status trip_status', 'trips t join advances x on x.trip_id=t.id', `x.status in ('draft','returned') and ($1 = '${NOBODY}' or x.requested_by::text = $1)`, [me]))
    .map((x) => trip(x, x.trip_status === 'issued' ? '?tab=advances' : '#decide', x.trip_status === 'issued' ? (x.status === 'returned' ? 'It was returned: correct it and send it again' : 'Submit it to Finance') : 'Returned: the trip must be re-confirmed by its reviewer before you can change it')), 'task');

  if (can(a, 'adjustment.review')) add('money-adj', 'Extra charges and credits to verify', (await trips('x.category, x.reason', 'trips t join adjustments x on x.trip_id=t.id', `x.status='proposed' and x.proposed_by <> $1`, [me]))
    .map((x) => trip(x, '?tab=billing', 'Verify and approve, return or reject', x.reason)));
  if (can(a, 'adjustment.admin')) add('money-adj-admin', 'Extra costs the company bears, awaiting you', (await trips('x.reason', 'trips t join adjustments x on x.trip_id=t.id', `x.status='approved' and x.vendor_effect='charge' and x.client_effect <> 'charge' and x.admin_approved_by is null and x.proposed_by <> $1`, [me]))
    .map((x) => trip(x, '?tab=billing', 'Press “Approve unreimbursed extra” and give the reason', x.reason)));
  if (can(a, 'adjustment.propose')) add('money-adj-back', 'Extra charges sent back to be corrected', (await trips('x.review_reason', 'trips t join adjustments x on x.trip_id=t.id', `x.status='returned' and ($1 = '${NOBODY}' or x.proposed_by::text = $1)`, [me]))
    .map((x) => trip(x, '?tab=billing', 'Open “Revise and resubmit”', x.review_reason)), 'task');

  if (can(a, 'note.review')) add('money-note', 'Credit and debit notes to approve', (await byClient('n.invoice_id, n.kind, n.amount_paise, n.reason, i.invoice_no, c.name client', 'notes n join invoices i on i.id=n.invoice_id join clients c on c.id=n.client_id', `n.status='proposed' and n.proposed_by <> $1`, 'n.client_id', [me]))
    .map((x) => ({ href: `/invoices/${x.invoice_id}?tab=notes`, title: x.invoice_no, sub: `${x.client} · ${x.kind} ${formatInr(x.amount_paise)} · ${x.reason}`, todo: 'Approve or reject the note' })));
  if (can(a, 'advance.verify')) add('money-return', 'Returned payments to confirm', (await db.query(`select p.batch_id, p.utr, p.amount_paise, p.return_reason from advance_payments p where p.status='recorded' and p.return_requested_by <> $1`, [me])).rows
    .map((x: Row) => ({ href: `/advances/${x.batch_id}`, title: x.utr, sub: `${formatInr(x.amount_paise)} · ${x.return_reason}`, todo: 'Press “Approve return” or “Keep as paid”' })));
  if (can(a, 'vendor.onboarding_advance.approve')) add('money-onboarding', 'Vendor onboarding advances to approve', (await db.query(`select o.amount_paise, o.reference, v.name vendor from vendor_onboarding_advances o join vendors v on v.id=o.vendor_id where o.status='pending' and o.recorded_by <> $1`, [me])).rows
    .map((x: Row) => ({ href: '/settlements', title: x.vendor, sub: `${formatInr(x.amount_paise)} · ${x.reference ?? ''}`, todo: 'Press “Approve advance” or reject it' })));
  if (can(a, 'receipt.reverse.approve')) add('money-reversal', 'Receipt reversals to approve', (await byClient('x.received_date::text received, x.bank_paise, x.reversal_reason, c.name client', 'receipts x join clients c on c.id=x.client_id', `x.status='reversal_pending' and x.reversal_requested_by <> $1`, 'x.client_id', [me]))
    .map((x) => ({ href: '/collections?view=receipts', title: x.client, sub: `received ${x.received} · ${formatInr(x.bank_paise)} · ${x.reversal_reason ?? ''}`, todo: 'Press “Approve reversal” or “Keep receipt”' })));
  if (can(a, 'resolution.approve')) add('money-writeoff', 'Balance write-offs to approve', (await byClient('x.kind, x.amount_paise, x.reason, i.invoice_no, c.name client', 'balance_resolutions x join invoices i on i.id=x.invoice_id join clients c on c.id=i.client_id', `x.status='proposed' and x.proposed_by <> $1`, 'i.client_id', [me]))
    .map((x) => ({ href: '/overdue?show=adjustments', title: x.invoice_no, sub: `${x.client} · ${String(x.kind).replace('_', '-')} ${formatInr(x.amount_paise)} · ${x.reason}`, todo: 'Approve or reject the adjustment' })));

  if (can(a, 'settlement.approve') && !isLimited(a)) add('money-settlement', 'Vendor settlements awaiting approval', (await db.query(`select s.id, s.settlement_no, s.month, s.base_payable_paise, v.name vendor from vendor_settlements s join vendors v on v.id=s.vendor_id where s.status='prepared' and s.prepared_by <> $1 order by s.prepared_at`, [me])).rows
    .map((x: Row) => ({ href: `/settlements/${x.id}`, title: x.settlement_no, sub: `${x.vendor} · ${x.month} · ${formatInr(x.base_payable_paise)}`, todo: 'Press “Approve and freeze”' })));
  if (can(a, 'settlement.pay') && !isLimited(a)) {
    const NEXT: Record<string, string> = { unpaid: 'Record the freight payment', part_paid: 'Record the rest of the freight payment', gst_awaiting_verification: 'Verify the vendor invoice in GSTR-2B', gst_payable: 'Record the GST payment' };
    add('money-pay', 'Vendor settlements to pay or verify', (await listSettlements(db, a, { asOf: istDate(new Date()), history: false })).filter((x) => NEXT[x.payment_status] && !x.hold_reason)
      .map((x) => ({ href: `/settlements/${x.id}`, title: x.settlement_no, sub: x.vendor_name, todo: NEXT[x.payment_status] })), 'task');
  }
  const bank = async (status: string) => (await db.query(`select id, batch_no, total_paise, line_count from bank_batches where status=$1 and ($1 <> 'prepared' or prepared_by <> $2) order by prepared_at`, [status, me])).rows as Row[];
  if (can(a, 'bank.approve')) add('money-bank', 'Bank batches awaiting approval', (await bank('prepared')).map((x) => ({ href: `/bank/${x.id}`, title: x.batch_no, sub: `${x.line_count} line(s) · ${formatInr(x.total_paise)}`, todo: 'Press “Approve batch”' })));
  if (can(a, 'bank.download')) add('money-bank-file', 'Approved bank batches: file not yet generated', (await bank('approved')).map((x) => ({ href: `/bank/${x.id}`, title: x.batch_no, sub: formatInr(x.total_paise), todo: 'Press “Generate file and download”' })), 'task');
  if (can(a, 'tally.approve')) add('money-tally', 'Tally exports to approve', (await db.query(`select id, export_no, voucher_count, total_paise from tally_exports where status='generated' and approved_by is null and generated_by <> $1`, [me])).rows
    .map((x: Row) => ({ href: `/tally/${x.id}`, title: x.export_no, sub: `${x.voucher_count} voucher(s) · ${formatInr(x.total_paise)}`, todo: 'Check the vouchers and press “Approve export”' })));
  const years = async (status: string) => (await db.query('select fy from archive_runs where status=$1 order by fy', [status])).rows as Row[];
  if (can(a, 'archive.verify')) add('money-archive', 'Year archives to verify', (await years('prepared')).map((x) => ({ href: '/archive', title: `FY ${x.fy}`, todo: 'Check the backup and press “Verify archive and backup”' })));
  if (can(a, 'archive.approve_removal')) add('money-archive-remove', 'Year archives awaiting removal approval', (await years('verified')).map((x) => ({ href: '/archive', title: `FY ${x.fy}`, todo: 'Press “Approve removal”' })));

  // ---------- team ----------
  const records = new Map(Object.values(await workRecords(db, a)).flat().map((r) => [r.key, r]));
  const rec = (type: string, id: string) => records.get(`${type}:${id}`) ?? { href: '/admin/work-allocation', label: String(type).replace('_', ' ') };
  add('team-tasks', 'Work assigned to you or awaiting your approval', (await db.query(`select w.*, x.full_name assignee from work_allocations w join employees x on x.id=w.assignee_id where w.status='open' and (w.assignee_id=$1 or w.approver_id=$1) order by w.created_at`, [a.employeeId])).rows
    .map((w: Row) => ({ href: '/admin/work-allocation#tasks', title: rec(w.subject_type, w.subject_id).label, sub: `${WORK_LABEL[w.item_type] ?? w.item_type} · done by ${w.assignee}`, todo: w.approver_id === a.employeeId ? 'Check it, then press “Mark done”' : 'Do it; your approver then marks it done' })), 'task');
  if (can(a, 'editrequest.decide')) add('team-edits', 'Edit requests awaiting a decision', (await db.query(`select e.*, x.full_name requester from edit_requests e join employees x on x.id=e.requested_by where e.decision='pending' and e.requested_by <> $1 order by e.requested_at`, [me])).rows
    .map((e: Row) => ({ href: '/admin/work-allocation#edit-requests', title: rec(e.target_type, e.target_id).label, sub: `${e.requester}: ${e.reason}`, todo: 'Approve or reject' })));
  if (!isAdmin(a)) add('team-unlocked', 'Records unlocked for you to change today', (await db.query(`select target_type, target_id, reason from edit_requests where requested_by=$1 and decision='approved' and consumed_at is null and expires_at > now()`, [a.employeeId])).rows
    .map((e: Row) => ({ href: rec(e.target_type, e.target_id).href, title: rec(e.target_type, e.target_id).label, sub: e.reason, todo: 'Open it, make your change and save' })), 'task');
  return out;
}
