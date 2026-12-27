// New-trip hold: issued LRs still waiting for their required POD carry revenue that has not been earned into billing.
// Above the limit, no new trip can be created (manual or CSV). Accepting those PODs lifts it automatically; issuing an invoice alone does not.
import type { Db } from './db';
import { conflict } from './errors';
import { can, clientInScope, type Actor } from './access';
import { formatInr } from './money';

// shortcut: a fixed owner-set limit (Rs 1,00,000 ex-GST), not a Settings field; move it to Settings when the owner wants to change it without a release.
export const POD_HOLD_LIMIT_PAISE = 10_000_000n;

export interface PodHold { total: bigint; limit: bigint; held: boolean; lrs: { id: string; lr_no: string; client_id: string; client_name: string; revenue: bigint }[] }

/** Recorded ex-GST revenue of every issued LR (all clients) whose POD is not accepted, or was accepted in a type the client does not require. Reopened LRs keep their LR, so they count. */
export async function podRevenueHold(db: Db, orgId: string): Promise<PodHold> {
  const rows = (await db.query(`select t.id, t.lr_no, t.client_id, c.name client_name, (t.quote->'components'->>'revenue') rev
      from trips t join clients c on c.id=t.client_id left join pod_records p on p.trip_id=t.id
     where t.org_id=$1 and t.lr_no is not null and t.status in ('issued','trip_submitted') and (t.quote->'components'->>'revenue') is not null
       and (p.id is null or p.status <> 'accepted' or p.mode is distinct from coalesce(c.pod_mode,'soft'))
     order by (t.quote->'components'->>'revenue')::bigint desc, t.lr_no`, [orgId])).rows;
  const lrs = rows.map((r) => ({ id: r.id as string, lr_no: r.lr_no as string, client_id: r.client_id as string, client_name: r.client_name as string, revenue: BigInt(r.rev) }));
  const total = lrs.reduce((s, r) => s + r.revenue, 0n);
  return { total, limit: POD_HOLD_LIMIT_PAISE, held: total > POD_HOLD_LIMIT_PAISE, lrs };
}

/** The hold is decided on the org-wide total, but what the message reveals follows the actor: LRs of clients in scope only, and amounts only for roles that may see financials. */
export function holdMessage(h: PodHold, actor: Actor): string {
  const money = can(actor, 'trip.financials.view');
  const vis = h.lrs.filter((r) => clientInScope(actor, r.client_id));
  const top = vis.slice(0, 5).map((r) => money ? `${r.lr_no} (${r.client_name}, ${formatInr(r.revenue)})` : `${r.lr_no} (${r.client_name})`).join('; ');
  const head = money ? `New trips are on hold: ${formatInr(h.total)} of ex-GST revenue is on issued LRs still waiting for their required POD, above the ${formatInr(h.limit)} limit.` : 'New trips are on hold: issued LRs are still waiting for their required POD.';
  return `${head} Accept those PODs to release it (an invoice alone does not).${top ? ` Yours include: ${top}${vis.length > 5 ? ` and ${vis.length - 5} more` : ''}.` : ''}`;
}
export async function assertNoPodHold(db: Db, actor: Actor): Promise<void> {
  const h = await podRevenueHold(db, actor.orgId);
  if (h.held) throw conflict(holdMessage(h, actor));
}
