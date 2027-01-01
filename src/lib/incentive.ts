// Client incentive by month, from recorded deliveries. It is billed on its own invoice (createIncentiveInvoice), never added to a freight bill.
import type { Db } from './db';
import { atRate } from './bill';

export interface IncentiveRule { incentive_basis: string | null; incentive_amount_paise: string | number | null; incentive_min_tonnes: string | number | null }
/** Tonnage: amount x the tonnes above the level (every tonne if none is set). Fixed: the amount, once the month reaches the level. */
export function incentiveFor(rule: IncentiveRule, tonnes: string): bigint {
  if (!rule.incentive_basis || rule.incentive_amount_paise == null || Number(tonnes) <= 0) return 0n;
  const level = Number(rule.incentive_min_tonnes ?? 0); const amount = BigInt(rule.incentive_amount_paise);
  if (rule.incentive_basis === 'fixed') return Number(tonnes) >= level ? amount : 0n;
  const above = Math.round((Number(tonnes) - level) * 1000);
  return above > 0 ? atRate(amount, (above / 1000).toFixed(3)) : 0n;
}
/** Delivered tonnes per month, newest first: the delivered quantity on a freight bill if there is one, else the trip's tonnes. Failed deliveries count nothing. */
export async function monthlyIncentive(db: Db, clientId: string, rule: IncentiveRule, limit = 6, month: string | null = null) {
  const rows = (await db.query(`select to_char(d.delivery_date, 'YYYY-MM') as month, count(*)::int trips, sum(coalesce(nullif(il.bill->>'delivered','')::numeric, d.delivered_tonnes, t.tonnes))::text tonnes
    from trips t join deliveries d on d.trip_id=t.id left join invoice_lrs il on il.trip_id=t.id and il.active
    where t.client_id=$1 and t.status='issued' and d.outcome <> 'failed' and ($3::text is null or to_char(d.delivery_date, 'YYYY-MM') = $3) group by 1 order by 1 desc limit $2`, [clientId, limit, month])).rows as { month: string; trips: number; tonnes: string }[];
  return rows.map((r) => ({ ...r, amount: incentiveFor(rule, r.tonnes) }));
}
