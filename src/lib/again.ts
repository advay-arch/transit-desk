import type { Db } from './db';
import type { Actor } from './access';
import { paiseToRupees } from './money';

/** Work that was turned down and has no "edit" of its own: its form opens again with what was entered, for the person who entered it. `?again=<kind>:<id>`. */
export interface Again { kind: string; why: string | null; values: Record<string, string> }
type Row = Record<string, any>;
const KINDS: Record<string, { sql: string; values: (r: Row) => Record<string, unknown> }> = {
  note: { sql: `select n.*, n.note_date::text d, n.review_reason why from notes n where n.id=$1 and n.proposed_by=$2 and n.status='rejected'`, values: (r) => ({ kind: r.kind, note_date: r.d, amount: paiseToRupees(r.amount_paise), reason: r.reason }) },
  delivery: { sql: `select *, decided_reason why from corrections where id=$1 and requested_by=$2 and status='rejected' and target='delivery'`, values: (r) => ({ ...r.proposed, reason: r.reason }) },
  pod: { sql: `select *, decided_reason why from corrections where id=$1 and requested_by=$2 and status='rejected' and target='pod'`, values: (r) => ({ reason: r.reason }) },
  cancel: { sql: `select *, decided_reason why from lr_cancellations where id=$1 and requested_by=$2 and status='rejected'`, values: (r) => ({ reason: r.reason }) },
  balance: { sql: `select *, decision_reason why from balance_resolutions where id=$1 and proposed_by=$2 and status='rejected'`, values: (r) => ({ invoice_id: r.invoice_id, kind: r.kind, amount: paiseToRupees(r.amount_paise), reason: r.reason, evidence_ref: r.evidence_ref }) },
  diesel: { sql: `select *, rate_date::text d, rejection_reason why from diesel_rates where id=$1 and submitted_by=$2 and review_status='rejected'`, values: (r) => ({ rate_date: r.d, city: `${r.state}|${r.location}`, rate: paiseToRupees(r.rate_paise) }) },
  edit: { sql: `select *, decision_reason why from edit_requests where id=$1 and requested_by=$2 and decision='rejected'`, values: (r) => ({ target: `${r.target_type}:${r.target_id}`, reason: r.reason }) },
  onboarding: { sql: `select *, null why from vendor_onboarding_advances where id=$1 and recorded_by=$2 and status='rejected'`, values: (r) => ({ vendor_id: r.vendor_id, amount: paiseToRupees(r.amount_paise), reference: r.reference }) },
};

export async function againFrom(db: Db, actor: Actor, raw?: string): Promise<Again | null> {
  const [kind, id] = (raw ?? '').split(':');
  if (!Object.hasOwn(KINDS, kind) || !/^[0-9a-f-]{36}$/i.test(id ?? '')) return null;
  const r = (await db.query(KINDS[kind].sql, [id, actor.employeeId])).rows[0];
  return r ? { kind, why: r.why, values: Object.fromEntries(Object.entries(KINDS[kind].values(r)).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, String(v)])) } : null;
}
