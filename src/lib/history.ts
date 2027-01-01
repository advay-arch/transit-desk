// History-window views for PODs and the ledger. Default: latest 15 months plus anything unresolved. Retrieve History: current FY plus the previous two.
// An explicit accounting period always returns every row in that period; reports and exports use periods, never the window.
import type { Db } from './db';
import { type Actor, can, requireAbility, isLimited } from './access';
import { forbidden } from './errors';
import { tripScope } from './scope';
import { LIVE_FORFEITURE } from './delivery';
import { TRIP_UNRESOLVED, windowSql, activeFrom, onlineFrom, type HistoryWindow } from './retention';

export async function listPods(db: Db, actor: Actor, window?: HistoryWindow) {
  requireAbility(actor, 'report.counts');
  const p: unknown[] = []; const w = tripScope(actor, p);
  if (window) w.push(windowSql(`(p.service_month || '-01')`, `(p.status <> 'accepted' or ${TRIP_UNRESOLVED('t')})`, window, p));
  return (await db.query(`select p.id, p.trip_id, t.lr_no, t.hard_lr_ref, c.name client_name, p.status, p.service_month, p.eligible_month, p.accepted_date::text accepted_date, p.late, p.due_date::text due_date,
      exists(select 1 from vendor_forfeitures f where f.trip_id=t.id and ${LIVE_FORFEITURE}) forfeited, (select count(*)::int from attachments a where a.owner_type='trip' and a.owner_id=t.id and a.kind='pod') proofs
    from pod_records p join trips t on t.id=p.trip_id join routes r on r.id=t.route_id join clients c on c.id=t.client_id ${w.length ? 'where ' + w.join(' and ') : ''} order by p.service_month desc, t.lr_no`, p)).rows;
}

export interface LedgerView { party_type: 'client' | 'vendor'; party_id: string; from: string | null; to: string | null; mode: 'period' | 'window'; opening_balance_paise: string; balance_paise: string; hidden_entries: number; entries: Record<string, any>[] }
/**
 * One party's ledger. With from/to it returns the complete period (and the balance before it as an opening line). Without, the normal window applies:
 * older entries drop out unless their invoice or settlement is still unpaid, and their net is shown as an opening balance so the running balance stays right.
 */
export async function ledgerView(db: Db, actor: Actor, party: 'client' | 'vendor', partyId: string, o: { window?: HistoryWindow; from?: string; to?: string } = {}): Promise<LedgerView> {
  if (party === 'client') { requireAbility(actor, 'report.money'); if (actor.assignedClientIds.length && !actor.assignedClientIds.includes(partyId)) throw forbidden('This client is outside your assigned scope'); }
  else { requireAbility(actor, 'report.vendor_payments'); if (isLimited(actor)) throw forbidden('Vendor ledgers cover all clients; they are not available to a scoped role'); }
  const rows = (await db.query(`select e.id, e.entry_type, e.amount_paise::text amount, e.source_key, e.invoice_id, e.trip_id, e.adjustment_id, e.note_id, e.settlement_id, e.posted_at,
      (e.posted_at at time zone 'Asia/Kolkata')::date::text posted_on,
      ((e.invoice_id is not null and invoice_outstanding(e.invoice_id) > 0) or (e.settlement_id is not null and settlement_unpaid(e.settlement_id) > 0)) unresolved
    from ledger_entries e where e.party_type=$1 and e.party_id=$2 order by e.posted_at, e.id`, [party, partyId])).rows;
  const total = rows.reduce((x, r) => x + BigInt(r.amount), 0n);
  let hidden: typeof rows = [], shown = rows, mode: 'period' | 'window' = 'window';
  if (o.from || o.to) { mode = 'period'; shown = rows.filter((r) => (!o.from || r.posted_on >= o.from) && (!o.to || r.posted_on <= o.to)); hidden = rows.filter((r) => o.from && r.posted_on < o.from); }
  else if (o.window) { const cut = o.window.history ? onlineFrom(o.window.asOf) : activeFrom(o.window.asOf); hidden = rows.filter((r) => r.posted_on < cut && !r.unresolved); shown = rows.filter((r) => !hidden.includes(r)); }
  const opening = hidden.reduce((x, r) => x + BigInt(r.amount), 0n);
  const after = o.to ? rows.filter((r) => r.posted_on > o.to!).reduce((x, r) => x + BigInt(r.amount), 0n) : 0n;
  return { party_type: party, party_id: partyId, from: o.from ?? null, to: o.to ?? null, mode, opening_balance_paise: opening.toString(), balance_paise: (total - after).toString(), hidden_entries: hidden.length,
    entries: shown.map((r) => ({ ...r, unresolved: !!r.unresolved })) };
}
export const canSeeLedger = (a: Actor) => can(a, 'report.money') || can(a, 'report.vendor_payments');
