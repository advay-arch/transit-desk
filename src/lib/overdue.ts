// Phase 4B: one list of overdue customer receipts and approved vendor payables, for the dashboard popup, counts, drill-down and exports.
// Items stay until the balance is resolved by a linked record: a receipt, a recorded payment or an approved balance adjustment. A reason alone never clears one;
// Finance can only acknowledge an item while investigating, and it stays visible as overdue. Role and data scope apply here, so every consumer inherits them.
import type { Db } from './db';
import { type Actor, can, requireAbility } from './access';
import { audit } from './audit';
import { conflict, invalid, notFound } from './errors';
import { receivables } from './reports';
import { listSettlements } from './settlements';
import { invoiceBalance } from './invoices';
import { clientScope } from './scope';
import { fyOf } from './time';
import { isOldFy } from './retention';
import { daysBetween } from './delivery';

const big = (v: unknown) => BigInt((v as string | number | bigint | null) ?? 0);
const d10 = (v: unknown) => (v ? String(v).slice(0, 10) : null);

export interface AlertItem {
  kind: 'receipt' | 'payable' | 'hold' | 'exception'; item_type: 'invoice' | 'settlement'; id: string; ref: string; party: string;
  due_date: string | null; days_overdue: number | null; amount_paise: string; original_fy: string; old_fy: boolean; href: string; note?: string; on_hold?: boolean; acknowledged?: { by: string; at: string; note: string };
}
/** A deadline is overdue only the day after it; a missing deadline is a configuration exception, never silently "not due". */
export function dueState(due: string | null, asOf: string): 'exception' | 'overdue' | 'not_due' {
  if (!due) return 'exception';
  return daysBetween(due, asOf) > 0 ? 'overdue' : 'not_due';
}

async function acknowledgements(db: Db) {
  const rows = (await db.query(`select distinct on (a.item_type, a.item_id) a.item_type, a.item_id, a.note, a.acknowledged_at, e.full_name by from overdue_acknowledgements a join employees e on e.id=a.acknowledged_by order by a.item_type, a.item_id, a.acknowledged_at desc`)).rows;
  return new Map(rows.map((r) => [`${r.item_type}:${r.item_id}`, { by: r.by as string, at: new Date(r.acknowledged_at).toISOString(), note: r.note as string }]));
}

export async function overdueAlerts(db: Db, actor: Actor, asOf: string) {
  const acks = await acknowledgements(db);
  const receipts: AlertItem[] = [], payables: AlertItem[] = [], holds: AlertItem[] = [], exceptions: AlertItem[] = [];
  const sections = { receipts: false, payables: false };
  if (can(actor, 'report.money')) {
    sections.receipts = true;
    for (const r of await receivables(db, actor, asOf)) {
      const fy = fyOf(d10(r.invoice_date)!); const state = r.bucket === 'client_date_missing' ? 'exception' : r.due_date ? dueState(d10(r.due_date), asOf) : 'not_due';
      if (state === 'not_due') continue;
      const item: AlertItem = { kind: state === 'exception' ? 'exception' : 'receipt', item_type: 'invoice', id: r.invoice_id, ref: r.invoice_no, party: r.client_name, due_date: d10(r.due_date), days_overdue: r.due_date ? daysBetween(d10(r.due_date)!, asOf) : null,
        amount_paise: r.outstanding, original_fy: fy, old_fy: isOldFy(fy, asOf), href: `/invoices/${r.invoice_id}`, note: state === 'exception' ? 'Configuration exception: the client-recorded invoice date is missing, so the due date cannot start' : undefined };
      (state === 'exception' ? exceptions : receipts).push(item);
    }
  }
  const wholeOrg = !actor.assignedClientIds.length && actor.role !== 'operations_manager';
  if (can(actor, 'overdue.vendor') && wholeOrg) {
    sections.payables = true;
    for (const s of await listSettlements(db, actor)) {
      if (s.status !== 'approved' || s.payment_status === 'paid') continue;
      const fy = fyOf(`${s.month}-01`); const due = d10(s.due_date); const base = { item_type: 'settlement' as const, id: s.id as string, ref: s.settlement_no as string, party: s.vendor_name as string, due_date: due, original_fy: fy, old_fy: isOldFy(fy, asOf), href: `/settlements/${s.id}`, on_hold: !!s.hold_reason };
      if (big(s.gst_paise) > 0n && big(s.gst_payable_now_paise) === 0n && big(s.gst_outstanding_paise) > 0n)
        holds.push({ ...base, kind: 'hold', days_overdue: null, amount_paise: s.gst_outstanding_paise, note: 'GST awaiting GSTR-2B verification: not payable yet, so not counted as overdue' });
      const st = dueState(due, asOf);
      if (st === 'exception') exceptions.push({ ...base, kind: 'exception', days_overdue: null, amount_paise: s.payable_now_paise, note: 'Configuration exception: this approved settlement has no due date' });
      else if (st === 'overdue' && big(s.payable_now_paise) > 0n) payables.push({ ...base, kind: 'payable', days_overdue: daysBetween(due!, asOf), amount_paise: s.payable_now_paise, note: s.hold_reason ? `On hold: ${s.hold_reason}` : undefined });
    }
  }
  const all = [...receipts, ...payables, ...holds, ...exceptions];
  for (const i of all) { const k = acks.get(`${i.item_type}:${i.id}`); if (k) i.acknowledged = k; }
  const sum = (xs: AlertItem[]) => xs.reduce((x, i) => x + big(i.amount_paise), 0n).toString();
  const byAge = (a: AlertItem, b: AlertItem) => (b.days_overdue ?? -1) - (a.days_overdue ?? -1);
  receipts.sort(byAge); payables.sort(byAge);
  return { asOf, sections, receipts, payables, holds, exceptions,
    counts: { receipts: receipts.length, payables: payables.length, holds: holds.length, exceptions: exceptions.length, old_fy: all.filter((i) => i.old_fy).length, acknowledged: all.filter((i) => i.acknowledged).length, open: all.length },
    totals: { receipts_paise: sum(receipts), payables_paise: sum(payables), holds_paise: sum(holds) } };
}

/** Finance or the Administrator notes that an item is being investigated. The item stays visible and overdue: only a receipt, a recorded payment or an approved adjustment clears it. */
export async function acknowledgeOverdueItem(db: Db, actor: Actor, type: 'invoice' | 'settlement', id: string, note: string) {
  requireAbility(actor, 'overdue.acknowledge');
  if (!note.trim()) throw invalid({ note: 'Say what is being done about it' });
  if (type === 'invoice') {
    const p: unknown[] = [id]; const w = clientScope(actor, p, 'i.client_id');
    const i = (await db.query(`select i.status from invoices i where i.id=$1 ${w.length ? 'and ' + w.join(' and ') : ''}`, p)).rows[0];
    if (!i) throw notFound('Invoice not found'); if (i.status !== 'approved' || (await invoiceBalance(db, id)).outstanding <= 0n) throw conflict('Only an approved invoice with a balance can be acknowledged');
  } else {
    if (actor.assignedClientIds.length || actor.role === 'operations_manager') throw notFound('Settlement not found');
    const s = (await db.query('select status, settlement_unpaid(id) unpaid from vendor_settlements where id=$1', [id])).rows[0];
    if (!s) throw notFound('Settlement not found'); if (s.status !== 'approved' || BigInt(s.unpaid) <= 0n) throw conflict('Only an approved settlement with an unpaid balance can be acknowledged');
  }
  const r = (await db.query(`insert into overdue_acknowledgements (org_id, item_type, item_id, note, acknowledged_by) values ($1,$2,$3,$4,$5) returning *`, [actor.orgId, type, id, note.trim(), actor.employeeId])).rows[0];
  await audit(db, actor, { entityType: type, entityId: id, action: 'overdue_acknowledge', reason: note });
  return r;
}
