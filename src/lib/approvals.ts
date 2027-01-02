// Things waiting for a decision that have no list page of their own. Each queue is one query: its rows are what the Approvals card counts,
// and each row links to the screen that holds the button. Own work is left out for everyone but the Administrator (isSelf / NOT_ME).
import type { Db } from './db';
import { type Actor, can, isAdmin, isLimited } from './access';
import { clientScope, tripScope } from './scope';
import { formatInr } from './money';
import { sheetScope } from './advances';
import { listSettlements } from './settlements';
import { buildQuote } from './pricing';
import { pendingReturn, tripsToClose } from './trips';
import { workRecords } from './work-records';
import { WORK_LABEL } from './work';
import { istDate } from './time';
import { addDays, LIVE_FORFEITURE } from './delivery';
import { partialBill } from './invoices';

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
      if (pendingReturn((await db.query('select kind from trip_events where trip_id=$1 order by id', [x.trip_id])).rows)) continue;
      const full = (await db.query('select * from trips where id=$1', [x.trip_id])).rows[0];
      const b = (await buildQuote(db, a, full)).blockers.find((y) => ['margin_not_positive', 'fixed_min_margin'].includes(y.code));
      if (b) items.push(trip(x, '#decide', 'Press “Approve cost or margin exception” and give the reason', b.message));
    }
    add('trip-exception', 'Cost or margin exceptions awaiting you', items);
  }
  if (can(a, 'trip.cancel.approve')) add('trip-cancel', 'Issued LRs to cancel', (await trips('x.reason', 'trips t join lr_cancellations x on x.trip_id=t.id', `x.status='pending' and x.requested_by <> $1`, [me]))
    .map((x) => trip(x, '#decide', 'Press “Approve cancellation” or keep the LR', x.reason)));
  if (can(a, 'fixed.amount')) {
    const part: Item[] = [];
    for (const x of await trips('to_jsonb(t) trip, d.delivered_tonnes', 'trips t join deliveries d on d.trip_id=t.id', `t.status='issued' and d.outcome='partial' and d.delivered_tonnes is not null and d.partial_bill_paise is null and not exists (select 1 from invoice_lrs l where l.trip_id=t.id and l.active)`))
      if ((await partialBill(db, x.trip))?.entered === null) part.push(trip(x, '?tab=dispatch', 'Enter the freight to bill for the part delivered', `${Number(x.delivered_tonnes)} of ${Number(x.trip.tonnes)} tonnes delivered`));
    add('trip-partial', 'Part deliveries on a fixed price: amount to bill', part);
  }
  if (can(a, 'trip.create')) {
    const today = istDate(new Date());
    add('trip-eway', 'E-way bills expiring on trips not delivered yet', (await trips(`t.extra->>'eway_valid_date' until, t.extra->>'eway_bill' no`, 'trips t', `t.status='issued' and t.extra->>'eway_valid_date' <= $1 and not exists (select 1 from deliveries d where d.trip_id=t.id)`, [addDays(today, 1)]))
      .map((x) => trip(x, '#eway', 'Extend the e-way bill and save the new date, or record the delivery', `${x.no ?? 'e-way bill'} ${x.until < today ? `expired on ${x.until}` : x.until === today ? 'expires today' : 'expires tomorrow'}`)), 'task');
  }
  if (can(a, 'fixed.amount')) add('trip-fixed', 'Vendor amounts to approve on fixed LRs', (await trips('t.status', 'trips t', `t.status='issued' and t.quote->>'fixedNoLrPrice'='true' and t.fixed_vendor_amount_paise is null and t.advance_zero_at is null`))
    .map((x) => trip(x, '#decide', 'Enter the amount and press “Approve vendor amount”')));
  if (can(a, 'pod.review')) {
    add('trip-pod', 'PODs waiting for you to accept', (await trips('p.reference', 'trips t join pod_records p on p.trip_id=t.id', `p.status='submitted'`))
      .map((x) => trip(x, '?tab=dispatch', 'Accept, mark insufficient or reject the POD', x.reference)));
    add('trip-problem', 'Delivery problems waiting to be cleared', (await trips('d.outcome, d.exception_kind', 'trips t join deliveries d on d.trip_id=t.id', `(d.exception_kind is not null or d.outcome <> 'delivered') and d.outcome <> 'failed' and d.exception_cleared_at is null and coalesce((select e.actor_id from p3_events e where e.entity_type='trip' and e.entity_id=t.id and e.kind='exception_recorded' order by e.id desc limit 1), d.recorded_by) <> $1 and (d.outcome = 'delivered' or d.recorded_by <> $1)`, [me]))
      .map((x) => trip(x, '?tab=dispatch', 'Press “Clear exception”, say why, and whether the client is deducting', x.exception_kind ?? `${x.outcome} delivery`)));
  }
  if (can(a, 'correction.request')) add('trip-failed', 'Failed deliveries to close', (await trips('d.exception_note', 'trips t join deliveries d on d.trip_id=t.id', `d.outcome='failed' and t.status='issued' and not exists (select 1 from corrections x where x.trip_id=t.id and x.target='delivery' and x.status='pending')`))
    .map((x) => trip(x, '?tab=dispatch', 'Once delivered, request a delivery correction with the new time and outcome', x.exception_note)), 'task');
  if (can(a, 'correction.decide')) add('trip-correction', 'Delivery and POD corrections awaiting you', (await trips('x.target, x.reason', 'trips t join corrections x on x.trip_id=t.id', `x.status='pending' and x.requested_by <> $1`, [me]))
    .map((x) => trip(x, '?tab=dispatch', 'Approve or reject the correction', `${x.target === 'pod' ? 'POD' : 'Delivery'}: ${x.reason}`)));
  if (can(a, 'advance.finance')) add('adv-reimbursable', 'Client-reimbursable amounts to accept', (await trips('x.kind, x.amount_paise', 'trips t join reimbursable_actuals x on x.trip_id=t.id', `x.status='staged' and t.status='issued'`))
    .map((x) => trip(x, '?tab=advances', 'Accept or reject the amount', `${x.kind} ${formatInr(x.amount_paise)}`)));
  if (can(a, 'trip.create')) add('trip-returned', 'Requisitions returned for correction', (await trips(`(select e.reason from trip_events e where e.trip_id=t.id and e.to_status='requisition_returned' and e.from_status<>e.to_status order by e.id desc limit 1) reason`, 'trips t', `t.status='requisition_returned' and t.created_by::text = $1`, [a.employeeId]))
    .map((x) => trip(x, '#decide', 'Correct it and submit again', x.reason)), 'task');
  if (can(a, 'advance.request')) add('adv-mine', 'Advances to finish or send again', (await trips('x.status, t.status trip_status', 'trips t join advances x on x.trip_id=t.id', `(x.status = 'returned' or (x.status = 'draft' and ($1 = '${NOBODY}' or x.requested_by::text = $1)))`, [me]))
    .map((x) => trip(x, x.trip_status === 'issued' ? '?tab=advances' : '#decide', x.trip_status === 'issued' ? (x.status === 'returned' ? 'It was returned: correct it and send it again' : 'Submit it to Finance') : 'Returned: the trip must be re-confirmed by its reviewer before you can change it')), 'task');

  // An LR with no advance and no "none needed" from Finance blocks billing, so someone must be told. NO_ADVANCE: the approver ticked "No advance", or there is nothing to pay.
  const OPEN = `t.status='issued' and t.advance_zero_at is null and not exists (select 1 from advances x where x.trip_id=t.id)`;
  const NO_ADVANCE = `(coalesce(t.charges->>'no_advance','')='1' or (coalesce(t.quote->>'fixedNoLrPrice','false') <> 'true' and coalesce((t.quote->'advance'->>'target')::numeric, 0) <= 0))`;
  if (can(a, 'advance.request')) add('adv-needed', 'Issued LRs waiting for an advance request', (await trips('t.trip_date', 'trips t', `${OPEN} and not ${NO_ADVANCE} and (coalesce(t.quote->>'fixedNoLrPrice','false') <> 'true' or t.fixed_vendor_amount_paise is not null)`))
    .map((x) => trip(x, '?tab=advances', 'Open “Request the advance”. If none is needed, ask Finance to confirm that')), 'task');
  if (can(a, 'advance.finance')) add('adv-none', 'LRs with no advance: confirm so billing can go ahead', (await trips('t.trip_date', 'trips t', `${OPEN} and ${NO_ADVANCE}`))
    .map((x) => trip(x, '?tab=advances', 'Press “Confirm no advance needed” and say why')), 'task');

  if (can(a, 'adjustment.review')) add('money-adj', 'Extra charges and credits to verify', (await trips('x.category, x.reason', 'trips t join adjustments x on x.trip_id=t.id', `x.status='proposed' and x.proposed_by <> $1`, [me]))
    .map((x) => trip(x, '?tab=billing', 'Verify and approve, return or reject', x.reason)));
  if (can(a, 'adjustment.admin')) add('money-adj-admin', 'Extra costs the company bears, awaiting you', (await trips('x.reason', 'trips t join adjustments x on x.trip_id=t.id', `x.status='approved' and x.vendor_effect='charge' and x.client_effect <> 'charge' and x.admin_approved_by is null and x.proposed_by <> $1`, [me]))
    .map((x) => trip(x, '?tab=billing', 'Press “Approve unreimbursed extra” and give the reason', x.reason)));
  if (can(a, 'adjustment.propose')) add('money-adj-back', 'Extra charges sent back to be corrected', (await trips('x.review_reason', 'trips t join adjustments x on x.trip_id=t.id', `t.status <> 'cancelled' and x.status in ('returned','rejected') and ($1 = '${NOBODY}' or x.proposed_by::text = $1)`, [me]))
    .map((x) => trip(x, '?tab=billing', 'Open “Revise and resubmit”', x.review_reason)), 'task');

  if (can(a, 'note.review')) add('money-unbilled', 'Approved client charges and credits not yet on a note', (await trips('x.client_effect, x.client_amount_paise, x.reason', 'trips t join adjustments x on x.trip_id=t.id', `x.status='approved' and x.client_effect <> 'none' and x.invoice_id is null and not exists (select 1 from p3_events e where e.entity_type='adjustment' and e.entity_id=x.id and e.kind='left_unbilled') and not exists (select 1 from notes n where n.adjustment_id=x.id and n.status <> 'rejected') and exists (select 1 from invoice_lrs l join invoices i on i.id=l.invoice_id where l.trip_id=t.id and l.active and i.status='approved')`))
    .map((x) => trip(x, '?tab=billing', x.client_effect === 'credit' ? 'Press “Post credit note”' : 'Approved after the invoice. Choose: post a debit note, or leave it unbilled', `${formatInr(x.client_amount_paise)} · ${x.reason}`)), 'task');
  if (can(a, 'note.review')) add('money-note', 'Credit and debit notes to approve', (await byClient('n.invoice_id, n.kind, n.amount_paise, n.reason, i.invoice_no, c.name client', 'notes n join invoices i on i.id=n.invoice_id join clients c on c.id=n.client_id', `n.status='proposed' and n.proposed_by <> $1`, 'n.client_id', [me]))
    .map((x) => ({ href: `/invoices/${x.invoice_id}?tab=notes`, title: x.invoice_no, sub: `${x.client} · ${x.kind} ${formatInr(x.amount_paise)} · ${x.reason}`, todo: 'Approve or reject the note' })));
  const rp: unknown[] = [me];
  if (can(a, 'advance.verify')) add('money-return', 'Returned payments to confirm', (await db.query(`select p.batch_id, p.utr, p.amount_paise, p.return_reason from advance_payments p join advance_batches b on b.id=p.batch_id where p.status='recorded' and p.return_requested_by <> $1 and ${sheetScope(a, rp)}`, rp)).rows
    .map((x: Row) => ({ href: `/advances/${x.batch_id}`, title: x.utr, sub: `${formatInr(x.amount_paise)} · ${x.return_reason}`, todo: 'Press “Approve return” or “Keep as paid”' })));
  if (can(a, 'settlement.approve') && !isLimited(a)) add('money-fnf-return', 'Returned F&F payments to confirm', (await db.query(`select p.settlement_id, p.utr, p.amount_paise, p.return_reason from settlement_payments p where p.status='recorded' and p.return_requested_by <> $1`, [me])).rows
    .map((x: Row) => ({ href: `/settlements/${x.settlement_id}?tab=payments`, title: x.utr, sub: `${formatInr(x.amount_paise)} · ${x.return_reason}`, todo: 'Press “Confirm return” or “Keep as paid”' })));
  if (can(a, 'settlement.approve') && !isLimited(a)) add('money-paid-back', 'Money vendors paid back to confirm', (await db.query(`select k.amount_paise, k.reference, t.lr_no, v.name vendor from carry_collections k join trips t on t.id=k.trip_id join vendors v on v.id=t.billing_vendor_id where k.status='pending' and k.recorded_by <> $1`, [me])).rows
    .map((x: Row) => ({ href: '/settlements#carries', title: x.lr_no, sub: `${x.vendor} · ${formatInr(x.amount_paise)} · ${x.reference}`, todo: 'Press “Money received” or “Not received”' })));
  if (can(a, 'vendor.onboarding_advance.approve') && !isLimited(a)) add('money-onboarding', 'Vendor onboarding advances to approve', (await db.query(`select o.amount_paise, o.reference, v.name vendor from vendor_onboarding_advances o join vendors v on v.id=o.vendor_id where o.status='pending' and o.recorded_by <> $1`, [me])).rows
    .map((x: Row) => ({ href: '/settlements', title: x.vendor, sub: `${formatInr(x.amount_paise)} · ${x.reference ?? ''}`, todo: 'Press “Approve advance” or reject it' })));
  if (can(a, 'receipt.reverse.approve')) add('money-reversal', 'Receipt reversals to approve', (await byClient('x.received_date::text received, x.bank_paise, x.reversal_reason, c.name client', 'receipts x join clients c on c.id=x.client_id', `x.status='reversal_pending' and x.reversal_requested_by <> $1`, 'x.client_id', [me]))
    .map((x) => ({ href: '/collections?view=receipts', title: x.client, sub: `received ${x.received} · ${formatInr(x.bank_paise)} · ${x.reversal_reason ?? ''}`, todo: 'Press “Approve reversal” or “Keep receipt”' })));
  if (can(a, 'resolution.approve')) add('money-writeoff', 'Balance write-offs to approve', (await byClient('x.kind, x.amount_paise, x.reason, i.invoice_no, c.name client', 'balance_resolutions x join invoices i on i.id=x.invoice_id join clients c on c.id=i.client_id', `x.status='proposed' and x.proposed_by <> $1`, 'i.client_id', [me]))
    .map((x) => ({ href: '/overdue?show=adjustments', title: x.invoice_no, sub: `${x.client} · ${String(x.kind).replace('_', '-')} ${formatInr(x.amount_paise)} · ${x.reason}`, todo: 'Approve or reject the adjustment' })));

  if (can(a, 'settlement.approve') && !isLimited(a)) add('money-settlement', 'Vendor settlements awaiting approval', (await db.query(`select s.id, s.settlement_no, s.month, s.base_payable_paise, v.name vendor from vendor_settlements s join vendors v on v.id=s.vendor_id where s.status='prepared' and s.prepared_by <> $1 order by s.prepared_at`, [me])).rows
    .map((x: Row) => ({ href: `/settlements/${x.id}`, title: x.settlement_no, sub: `${x.vendor} · ${x.month} · ${formatInr(x.base_payable_paise)}`, todo: 'Press “Approve and freeze”' })));
  if (can(a, 'settlement.pay') && can(a, 'settlement.view')) {
    const NEXT: Record<string, string> = { unpaid: 'Record the freight payment', part_paid: 'Record the rest of the freight payment', gst_awaiting_verification: 'Verify the vendor invoice in GSTR-2B', gst_payable: 'Record the GST payment' };
    if (!can(a, 'settlement.approve')) delete NEXT.gst_awaiting_verification; // only an approver can verify
    add('money-pay', 'Vendor settlements to pay or verify', (await listSettlements(db, a, { asOf: istDate(new Date()), history: false })).filter((x) => NEXT[x.payment_status] && !x.hold_reason)
      .map((x) => ({ href: `/settlements/${x.id}`, title: x.settlement_no, sub: x.vendor_name, todo: NEXT[x.payment_status] })), 'task');
  }
  if (can(a, 'settlement.prepare') && can(a, 'settlement.view')) add('money-fnf-ready', 'Vendor F&F ready to prepare', (await db.query(`select v.id, v.name, p.eligible_month m, count(*)::int n from trips t join vendors v on v.id=t.billing_vendor_id join pod_records p on p.trip_id=t.id and p.status='accepted'
      where t.status='issued' and p.eligible_month <= $1 and not exists (select 1 from settlement_lrs l where l.trip_id=t.id and l.active) and not exists (select 1 from vendor_forfeitures f where f.trip_id=t.id and ${LIVE_FORFEITURE})
        and exists (select 1 from invoice_lrs l join invoices i on i.id=l.invoice_id join ledger_entries g on g.source_key='inv:' || i.id where l.trip_id=t.id and l.active and i.status='approved')
        and not exists (select 1 from vendor_settlements s where s.vendor_id=v.id and s.month=p.eligible_month and s.status='prepared') group by 1,2,3 order by 3,2`, [istDate(new Date()).slice(0, 7)])).rows
    .map((x: Row) => ({ href: `/settlements?vendor=${x.id}&month=${x.m}`, title: x.name, sub: `${x.m} · ${x.n} LR${x.n === 1 ? '' : 's'}`, todo: 'Check the preview and press “Prepare settlement”' })), 'task');
  if (can(a, 'settlement.approve') && can(a, 'settlement.view')) add('trip-close', 'Trips finished and ready to close', (await tripsToClose(db, a)).map((x) => ({ href: `/trips/${x.id}#decide`, title: x.lr_no, sub: x.client, todo: 'Press “Close trip”' })), 'task');
  const bank = async (status: string) => (await db.query(`select id, batch_no, total_paise, line_count from bank_batches where status=$1 and ($1 <> 'prepared' or prepared_by <> $2) order by prepared_at`, [status, me])).rows as Row[];
  if (can(a, 'bank.approve')) add('money-bank', 'Bank batches awaiting approval', (await bank('prepared')).map((x) => ({ href: `/bank/${x.id}`, title: x.batch_no, sub: `${x.line_count} line(s) · ${formatInr(x.total_paise)}`, todo: 'Press “Approve batch”' })));
  if (can(a, 'bank.download')) add('money-bank-file', 'Approved bank batches: file not yet generated', (await bank('approved')).map((x) => ({ href: `/bank/${x.id}`, title: x.batch_no, sub: formatInr(x.total_paise), todo: 'Press “Generate file and download”' })), 'task');
  if (can(a, 'tally.approve')) add('money-tally', 'Tally exports to approve', (await db.query(`select id, export_no, voucher_count, total_paise from tally_exports where status='generated' and approved_by is null and generated_by <> $1`, [me])).rows
    .map((x: Row) => ({ href: `/tally/${x.id}`, title: x.export_no, sub: `${x.voucher_count} voucher(s) · ${formatInr(x.total_paise)}`, todo: 'Check the vouchers and press “Approve export”' })));
  const years = async (status: string) => (await db.query('select fy from archive_runs where status=$1 order by fy', [status])).rows as Row[];
  if (can(a, 'archive.verify')) add('money-archive', 'Year archives to verify', (await years('prepared')).map((x) => ({ href: '/archive', title: `FY ${x.fy}`, todo: 'Check the backup and press “Verify archive and backup”' })));
  if (can(a, 'archive.approve_removal')) add('money-archive-remove', 'Year archives awaiting removal approval', (await years('verified')).map((x) => ({ href: '/archive', title: `FY ${x.fy}`, todo: 'Press “Approve removal”' })));

  // ---------- your own work that someone turned down: back with whoever entered it, for 30 days or until it is sent again ----------
  add('sent-back', 'Turned down: correct and resubmit', (await db.query(`select * from (
      select '/invoices/new?client=' || i.client_id || '&again=' || i.id href, i.invoice_no title, 'Invoice rejected' what, i.reject_reason why, i.updated_at at from invoices i where i.created_by=$1 and i.status='rejected' and i.rejected_by <> $1 and i.incentive_month is null
        and exists (select 1 from invoice_lrs l where l.invoice_id=i.id and not exists (select 1 from invoice_lrs z where z.trip_id=l.trip_id and z.active))
      union all select '/invoices/' || id, invoice_no, 'Incentive invoice rejected', reject_reason, updated_at from invoices i where created_by=$1 and status='rejected' and rejected_by <> $1 and incentive_month is not null
        and not exists (select 1 from invoices z where z.client_id=i.client_id and z.incentive_month=i.incentive_month and z.status <> 'rejected')
      union all select '/masters/rate_line/' || id, line_ref, 'Rate rejected', approval_note, approved_at from rate_lines where created_by=$1 and status='active' and approval_status='rejected' and $2
      union all select '/masters/vendor/' || id, name, 'Vendor KYC rejected', kyc_note, updated_at from vendors where created_by=$1 and status='active' and kyc_status='rejected' and $3
      union all select '/imports', filename, 'Upload rejected', reject_reason, created_at from import_batches b where created_by=$1 and status='rejected' and reject_reason is not null
        and not exists (select 1 from import_batches z where z.created_by=$1 and z.master=b.master and z.created_at > b.created_at)
      union all select '/settlements?again=onboarding:' || o.id, v.name, 'Onboarding advance rejected', null, o.created_at from vendor_onboarding_advances o join vendors v on v.id=o.vendor_id where o.recorded_by=$1 and o.status='rejected'
        and not exists (select 1 from vendor_onboarding_advances z where z.vendor_id=o.vendor_id and z.created_at > o.created_at)
      union all select '/settlements', t.lr_no, 'Money paid back: not received', null, c.decided_at from carry_collections c join trips t on t.id=c.trip_id where c.recorded_by=$1 and c.status='rejected'
        and not exists (select 1 from carry_collections z where z.trip_id=c.trip_id and z.kind=c.kind and z.recorded_at > c.recorded_at)
      union all select '/advances/' || id || '?tab=history', batch_no, 'Advance sheet returned', return_reason, verified_at from advance_batches where prepared_by=$1 and status='returned'
      union all select '/settlements/' || id, settlement_no, 'Vendor settlement cancelled', cancel_reason, cancelled_at from vendor_settlements where prepared_by=$1 and status='cancelled' and cancelled_by <> $1
      union all select '/bank/' || id, batch_no, 'Bank batch cancelled', cancel_reason, cancelled_at from bank_batches where prepared_by=$1 and status='cancelled' and cancelled_by <> $1
      union all select '/invoices/' || n.invoice_id || '?tab=notes&again=note:' || n.id, i.invoice_no, n.kind || ' note rejected', n.review_reason, n.decided_at from notes n join invoices i on i.id=n.invoice_id where n.proposed_by=$1 and n.status='rejected'
        and not exists (select 1 from notes z where z.invoice_id=n.invoice_id and z.proposed_by=$1 and z.created_at > n.decided_at)
      union all select '/trips/' || x.trip_id || '?tab=dispatch&again=' || x.target || ':' || x.id, t.lr_no, x.target || ' correction rejected', x.decided_reason, x.decided_at from corrections x join trips t on t.id=x.trip_id where x.requested_by=$1 and x.status='rejected' and t.status <> 'cancelled'
        and not exists (select 1 from corrections z where z.trip_id=x.trip_id and z.target=x.target and z.created_at > x.decided_at)
      union all select '/trips/' || x.trip_id || '?again=cancel:' || x.id, t.lr_no, 'LR cancellation rejected', x.decided_reason, x.decided_at from lr_cancellations x join trips t on t.id=x.trip_id where x.requested_by=$1 and x.status='rejected' and t.status <> 'cancelled'
        and not exists (select 1 from lr_cancellations z where z.trip_id=x.trip_id and z.requested_at > x.decided_at)
      union all select '/trips/' || p.trip_id || '?tab=dispatch', t.lr_no, 'POD ' || p.status, p.review_reason, now() from pod_records p join trips t on t.id=p.trip_id where p.recorded_by=$1 and p.status in ('insufficient','rejected') and p.review_reason is not null
      union all select '/overdue?show=adjustments&again=balance:' || b.id, i.invoice_no, 'Balance adjustment rejected', b.decision_reason, b.decided_at from balance_resolutions b join invoices i on i.id=b.invoice_id where b.proposed_by=$1 and b.status='rejected'
        and not exists (select 1 from balance_resolutions z where z.invoice_id=b.invoice_id and z.proposed_at > b.decided_at)
      union all select '/fuel?again=diesel:' || id, location || ' ' || rate_date, 'Diesel rate rejected', rejection_reason, reviewed_at from diesel_rates d where submitted_by=$1 and review_status='rejected'
        and not exists (select 1 from diesel_rates z where z.rate_date=d.rate_date and lower(z.location)=lower(d.location) and lower(z.state)=lower(d.state) and z.review_status <> 'rejected')
      union all select '/admin/work-allocation?again=edit:' || id || '#ask', 'Edit request', 'Edit request rejected', decision_reason, decided_at from edit_requests e where requested_by=$1 and decision='rejected'
        and not exists (select 1 from edit_requests z where z.target_id=e.target_id and z.requested_by=$1 and z.requested_at > e.decided_at)
    ) z where at > now() - interval '30 days' order by at desc`, [a.employeeId, can(a, 'rate.add'), can(a, 'vendor.add')])).rows.map((x: Row) => ({ href: x.href, title: x.title ?? 'Open', sub: x.what, todo: x.why ?? 'Open it, correct it and send it again' })), 'task');

  // ---------- team ----------
  const records = new Map(Object.values(await workRecords(db, a)).flat().map((r) => [r.key, r]));
  const rec = (type: string, id: string) => records.get(`${type}:${id}`) ?? { href: '/admin/work-allocation', label: String(type).replace('_', ' ') };
  add('team-tasks', 'Work assigned to you or awaiting your approval', (await db.query(`select w.*, x.full_name assignee from work_allocations w join employees x on x.id=w.assignee_id where w.status='open' and (w.assignee_id=$1 or w.approver_id=$1) order by w.created_at`, [a.employeeId])).rows
    .map((w: Row) => ({ href: '/admin/work-allocation#tasks', title: rec(w.subject_type, w.subject_id).label, sub: `${WORK_LABEL[w.item_type] ?? w.item_type} · done by ${w.assignee}`, todo: w.approver_id === a.employeeId ? 'Check it, then press “Mark done”' : 'Do it; your approver then marks it done' })), 'task');
  if (isAdmin(a)) { // work held by someone who no longer has access: nobody else would be told
    const GONE = `not exists (select 1 from (select status from employee_access_revisions r where r.employee_id=x.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) s where s.status='active')`;
    const left = (await trips('x.full_name who, t.status', 'trips t join employees x on x.id=t.created_by', `t.status in ('draft','requisition_returned','trip_draft') and ${GONE}`)).map((x) => trip(x, '#decide', x.status === 'trip_draft' ? 'Submit it for the final review yourself, or cancel it' : 'Finish and submit it yourself, or cancel it', `raised by ${x.who}, who has left`));
    const tasks = (await db.query(`select w.*, x.full_name who from work_allocations w join employees x on x.id in (w.assignee_id, w.approver_id) where w.status='open' and ${GONE} order by w.created_at`)).rows
      .map((w: Row) => ({ href: '/admin/work-allocation#tasks', title: rec(w.subject_type, w.subject_id).label, sub: `${WORK_LABEL[w.item_type] ?? w.item_type} · with ${w.who}, who has left`, todo: 'Mark it done, or cancel it and give it to someone else' }));
    add('team-left', 'Work left behind by people who have gone', [...left, ...tasks], 'task');
  }
  if (can(a, 'editrequest.decide')) add('team-edits', 'Edit requests awaiting a decision', (await db.query(`select e.*, x.full_name requester from edit_requests e join employees x on x.id=e.requested_by where e.decision='pending' and e.requested_by <> $1 order by e.requested_at`, [me])).rows
    .map((e: Row) => ({ href: '/admin/work-allocation#edit-requests', title: rec(e.target_type, e.target_id).label, sub: `${e.requester}: ${e.reason}`, todo: 'Approve or reject' })));
  if (!isAdmin(a)) add('team-unlocked', 'Records unlocked for you to change today', (await db.query(`select target_type, target_id, reason from edit_requests where requested_by=$1 and decision='approved' and consumed_at is null and expires_at > now()`, [a.employeeId])).rows
    .map((e: Row) => ({ href: rec(e.target_type, e.target_id).href, title: rec(e.target_type, e.target_id).label, sub: e.reason, todo: 'Open it, make your change and save' })), 'task');
  return out;
}
