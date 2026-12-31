import type { Db } from './db';
import { type Actor, requireAbility } from './access';
import { audit } from './audit';
import { invalid, notFound } from './errors';
import { rupeesToPaise } from './money';
import { isValidDate, istDate } from './time';

/** Dated rules take effect prospectively: a new entry cannot start before today (IST), so issued/posted values never change. */
function prospective(d: string | undefined, now = new Date()): string {
  if (!d || !isValidDate(d)) throw invalid({ effective_from: 'Use a valid date (YYYY-MM-DD)' });
  if (d < istDate(now)) throw invalid({ effective_from: 'Rules apply from today or later; earlier dates would change past trips' });
  return d;
}

export async function addPumpDiscount(db: Db, actor: Actor, pumpId: string, raw: { effective_from?: string; discount?: string; reason?: string }, now = new Date()) {
  requireAbility(actor, 'petrol_pump.write');
  const pump = (await db.query('select id from petrol_pumps where id=$1', [pumpId])).rows[0];
  if (!pump) throw notFound();
  const from = prospective(raw.effective_from, now);
  const p = raw.discount ? rupeesToPaise(raw.discount) : null;
  if (p === null || p < 0n) throw invalid({ discount: 'Enter the discount per litre in rupees (0 or more)' });
  try {
    const r = await db.query(`insert into petrol_pump_discounts (org_id, pump_id, effective_from, discount_paise, reason, created_by) values ($1,$2,$3,$4,$5,$6) returning *`, [actor.orgId, pumpId, from, p.toString(), raw.reason?.trim() || null, actor.employeeId]);
    await audit(db, actor, { entityType: 'petrol_pump', entityId: pumpId, action: 'discount', reason: raw.reason, detail: { effective_from: from, discount_paise: p.toString() } });
    return r.rows[0];
  } catch (e: any) { if (e.code === '23505') throw invalid({ effective_from: 'A discount already starts on this date' }); throw e; }
}
export async function pumpDiscountOn(db: Db, pumpId: string, date: string): Promise<number> {
  const d = (await db.query('select discount_paise from petrol_pump_discounts where pump_id=$1 and effective_from <= $2 order by effective_from desc limit 1', [pumpId, date])).rows[0];
  if (d) return Number(d.discount_paise);
  return Number((await db.query('select discount_paise from petrol_pumps where id=$1', [pumpId])).rows[0]?.discount_paise ?? 0);
}
export async function listPumpDiscounts(db: Db, pumpId: string) {
  return (await db.query('select effective_from, discount_paise, reason from petrol_pump_discounts where pump_id=$1 order by effective_from desc', [pumpId])).rows;
}

