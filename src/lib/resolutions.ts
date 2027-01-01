// Balance resolutions: the only way, besides a receipt, to clear an overdue invoice balance without payment. Finance proposes with evidence,
// a different Administrator approves. The adjustment lowers the balance and posts its own ledger entry, shown separately from receipts and notes.
import type { Db } from './db';
import { type Actor, can, requireAbility, isSelf } from './access';
import { audit } from './audit';
import { conflict, forbidden, invalid, notFound } from './errors';
import { rupeesToPaise, formatInr } from './money';
import { clientScope } from './scope';
import { invoiceBalance } from './invoices';
import { postLedger } from './ledger';

type Row = Record<string, any>;
async function loadInvoice(db: Db, actor: Actor, id: string) {
  const p: unknown[] = [id]; const w = clientScope(actor, p, 'i.client_id');
  const i = (await db.query(`select i.* from invoices i where i.id=$1 ${w.length ? 'and ' + w.join(' and ') : ''}`, p)).rows[0];
  if (!i) throw notFound('Invoice not found'); return i;
}
export async function proposeResolution(db: Db, actor: Actor, invoiceId: string, i: { kind?: string; amount?: string; reason?: string; evidence_ref?: string }) {
  requireAbility(actor, 'resolution.propose');
  const inv = await loadInvoice(db, actor, invoiceId); const e: Record<string, string> = {};
  if (!['write_off', 'contra', 'other'].includes(i.kind ?? '')) e.kind = 'Choose write-off, contra or other approved resolution';
  const amt = rupeesToPaise(i.amount ?? ''); if (amt === null || amt <= 0n) e.amount = 'Enter an amount above zero (max 2 decimals)';
  if (!(i.reason ?? '').trim()) e.reason = 'Give the reason'; if (!(i.evidence_ref ?? '').trim()) e.evidence_ref = 'Link the evidence (document or reference number)';
  if (Object.keys(e).length) throw invalid(e);
  if (inv.status !== 'approved') throw conflict('Only an approved invoice can be adjusted');
  const b = await invoiceBalance(db, invoiceId);
  const pending = BigInt((await db.query(`select coalesce(sum(amount_paise),0)::text v from balance_resolutions where invoice_id=$1 and status='proposed'`, [invoiceId])).rows[0].v);
  if (amt! + pending > b.outstanding) throw invalid({ amount: `The amount and other pending adjustments exceed the outstanding balance (${formatInr(b.outstanding)})` });
  const r = (await db.query(`insert into balance_resolutions (org_id, invoice_id, kind, amount_paise, reason, evidence_ref, proposed_by) values ($1,$2,$3,$4,$5,$6,$7) returning *`, [actor.orgId, invoiceId, i.kind, amt, i.reason!.trim(), i.evidence_ref!.trim(), actor.employeeId])).rows[0];
  await audit(db, actor, { entityType: 'invoice', entityId: invoiceId, action: 'resolution_propose', detail: { kind: i.kind, amount: amt!.toString() } });
  return r;
}
export async function decideResolution(db: Db, actor: Actor, id: string, decision: 'approve' | 'reject', reason = '') {
  requireAbility(actor, 'resolution.approve');
  const r = (await db.query('select * from balance_resolutions where id=$1 for update', [id])).rows[0]; if (!r) throw notFound('Adjustment not found');
  const inv = await loadInvoice(db, actor, r.invoice_id);
  if (r.status !== 'proposed') throw conflict(`This adjustment is already ${r.status}`);
  if (isSelf(actor, r.proposed_by)) throw forbidden('A different person must decide an adjustment you proposed');
  if (decision === 'reject' && !reason.trim()) throw invalid({ reason: 'Give the reason' });
  if (decision === 'approve') {
    const b = await invoiceBalance(db, r.invoice_id); if (BigInt(r.amount_paise) > b.outstanding) throw conflict('The balance is now lower than this adjustment');
    await db.query(`update balance_resolutions set status='approved', decided_by=$2, decided_at=now(), decision_reason=$3 where id=$1`, [id, actor.employeeId, reason.trim() || null]);
    await postLedger(db, actor, { party: 'client', partyId: inv.client_id, type: 'balance_adjustment', amount: -BigInt(r.amount_paise), key: `res:${id}`, invoiceId: r.invoice_id });
  } else await db.query(`update balance_resolutions set status='rejected', decided_by=$2, decided_at=now(), decision_reason=$3 where id=$1`, [id, actor.employeeId, reason.trim()]);
  await audit(db, actor, { entityType: 'invoice', entityId: r.invoice_id, action: `resolution_${decision}`, reason });
  return (await db.query('select * from balance_resolutions where id=$1', [id])).rows[0];
}
/** An approved adjustment can be reversed with a reason: the balance and the alert return, and a reversing ledger entry is posted. */
export async function reverseResolution(db: Db, actor: Actor, id: string, reason: string) {
  requireAbility(actor, 'resolution.approve');
  const r = (await db.query('select * from balance_resolutions where id=$1 for update', [id])).rows[0]; if (!r) throw notFound('Adjustment not found');
  const inv = await loadInvoice(db, actor, r.invoice_id);
  if (r.status !== 'approved') throw conflict('Only an approved adjustment can be reversed'); if (!reason.trim()) throw invalid({ reason: 'Give the reason' });
  await db.query(`update balance_resolutions set status='reversed', reversed_by=$2, reversed_at=now(), reverse_reason=$3 where id=$1`, [id, actor.employeeId, reason.trim()]);
  await postLedger(db, actor, { party: 'client', partyId: inv.client_id, type: 'balance_adjustment', amount: BigInt(r.amount_paise), key: `res:${id}:rev`, invoiceId: r.invoice_id });
  await audit(db, actor, { entityType: 'invoice', entityId: r.invoice_id, action: 'resolution_reverse', reason });
}
export async function listResolutions(db: Db, actor: Actor) {
  if (!can(actor, 'resolution.propose') && !can(actor, 'resolution.approve')) throw forbidden();
  const p: unknown[] = []; const w = clientScope(actor, p, 'i.client_id');
  return (await db.query(`select r.*, i.invoice_no, c.name client_name from balance_resolutions r join invoices i on i.id=r.invoice_id join clients c on c.id=i.client_id ${w.length ? 'where ' + w.join(' and ') : ''} order by r.proposed_at desc`, p)).rows as Row[];
}
