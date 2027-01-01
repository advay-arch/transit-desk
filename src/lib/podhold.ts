// New-trip hold: issued LRs still waiting for their required POD carry revenue that has not been earned into billing.
// Two separate limits (owner): one for each vendor's LRs and one for each client's. Above either, no new trip for that vendor or client
// (manual or CSV). A vendor or client record can carry its own limit. Accepting those PODs lifts it automatically; issuing an invoice alone does not.
import type { Db } from './db';
import { conflict } from './errors';
import { can, clientInScope, type Actor } from './access';
import { formatInr } from './money';

// Standard limits (ex-GST), used when the record has none of its own.
export const VENDOR_HOLD_LIMIT_PAISE = 10_000_000n; // Rs 1,00,000
export const CLIENT_HOLD_LIMIT_PAISE = 250_000_000n; // Rs 25,00,000

export interface HeldLr { id: string; lr_no: string; client_id: string; client_name: string; vendor_id: string; vendor_name: string; revenue: bigint; vendor_limit: bigint; client_limit: bigint }
export interface HoldBlock { kind: 'vendor' | 'client'; id: string; name: string; total: bigint; limit: bigint; lrs: HeldLr[] }
export interface PodHold { lrs: HeldLr[]; blocks: HoldBlock[] }

/** Recorded ex-GST revenue of every issued LR whose POD is not accepted, or was accepted in a type the client does not require. Reopened LRs keep their LR, so they count. */
export async function podRevenueHold(db: Db, orgId: string): Promise<PodHold> {
  const rows = (await db.query(`select t.id, t.lr_no, t.client_id, c.name client_name, t.billing_vendor_id vendor_id, v.name vendor_name, v.hold_limit_paise vendor_limit, c.hold_limit_paise client_limit, (t.quote->'components'->>'revenue') rev
      from trips t join clients c on c.id=t.client_id join vendors v on v.id=t.billing_vendor_id left join pod_records p on p.trip_id=t.id
     where t.org_id=$1 and t.lr_no is not null and t.status in ('issued','trip_submitted') and (t.quote->'components'->>'revenue') is not null
       and (p.id is null or p.status <> 'accepted' or p.mode is distinct from coalesce(c.pod_mode,'soft'))
     order by (t.quote->'components'->>'revenue')::bigint desc, t.lr_no`, [orgId])).rows;
  const lrs: HeldLr[] = rows.map((r) => ({ id: r.id, lr_no: r.lr_no, client_id: r.client_id, client_name: r.client_name, vendor_id: r.vendor_id, vendor_name: r.vendor_name, revenue: BigInt(r.rev),
    vendor_limit: BigInt(r.vendor_limit ?? VENDOR_HOLD_LIMIT_PAISE), client_limit: BigInt(r.client_limit ?? CLIENT_HOLD_LIMIT_PAISE) }));
  const blocks = (['vendor', 'client'] as const).flatMap((kind) => {
    const by = new Map<string, HoldBlock>();
    for (const l of lrs) {
      const id = l[`${kind}_id`]; const b = by.get(id) ?? { kind, id, name: l[`${kind}_name`], total: 0n, limit: l[`${kind}_limit`], lrs: [] };
      b.total += l.revenue; b.lrs.push(l); by.set(id, b);
    }
    return [...by.values()].filter((b) => b.total > b.limit);
  });
  return { lrs, blocks };
}

export const holdsFor = (h: PodHold, clientId: string, vendorId: string) => h.blocks.filter((b) => b.id === (b.kind === 'client' ? clientId : vendorId));
/** The holds a person is told about on a list page: those touching a client in their scope. */
export const holdsSeen = (h: PodHold | null, actor: Actor) => (h?.blocks ?? []).filter((b) => b.lrs.some((r) => clientInScope(actor, r.client_id)));

/** The hold is decided on the whole total, but what the message reveals follows the actor: LRs of clients in scope only, and amounts only for roles that may see financials. */
export function holdMessage(b: HoldBlock, actor: Actor): string {
  const money = can(actor, 'trip.financials.view');
  const vis = b.lrs.filter((r) => clientInScope(actor, r.client_id));
  const top = vis.slice(0, 5).map((r) => money ? `${r.lr_no} (${r.client_name}, ${formatInr(r.revenue)})` : `${r.lr_no} (${r.client_name})`).join('; ');
  const who = `${b.kind} ${b.name}`;
  const head = money ? `New trips are on hold for ${who}: ${formatInr(b.total)} of ex-GST revenue is on issued LRs still waiting for their required POD, above the ${formatInr(b.limit)} ${b.kind} limit.` : `New trips are on hold for ${who}: issued LRs are still waiting for their required POD.`;
  return `${head} Accept those PODs to release it (an invoice alone does not).${top ? ` Yours include: ${top}${vis.length > 5 ? ` and ${vis.length - 5} more` : ''}.` : ''}`;
}
export async function assertNoPodHold(db: Db, actor: Actor, clientId: string, vendorId: string): Promise<void> {
  const b = holdsFor(await podRevenueHold(db, actor.orgId), clientId, vendorId)[0];
  if (b) throw conflict(holdMessage(b, actor));
}
