import type { Db } from './db';
import { type Actor, requireAbility, requireClientScope, clientInScope } from './access';
import { audit } from './audit';
import { invalid, notFound } from './errors';
import { MASTERS, parseInput } from './masters/registry';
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

export async function addChargePolicy(db: Db, actor: Actor, clientId: string, raw: { effective_from?: string; charge_rules?: Record<string, string>; reason?: string }, now = new Date()) {
  requireAbility(actor, 'client.write');
  requireClientScope(actor, clientId);
  const c = (await db.query('select id from clients where id=$1', [clientId])).rows[0];
  if (!c) throw notFound();
  const from = prospective(raw.effective_from, now);
  const { values, errors } = parseInput(MASTERS.client, { charge_rules: raw.charge_rules ?? {} }, { editing: true, only: new Set(['charge_rules']) });
  if (Object.keys(errors).length) throw invalid(errors);
  try {
    const r = await db.query(`insert into client_charge_policies (org_id, client_id, effective_from, charge_rules, reason, created_by) values ($1,$2,$3,$4,$5,$6) returning *`, [actor.orgId, clientId, from, JSON.stringify(values.charge_rules), raw.reason?.trim() || null, actor.employeeId]);
    await audit(db, actor, { entityType: 'client', entityId: clientId, action: 'charge_policy', reason: raw.reason, scope: { clientId }, detail: { effective_from: from, charge_rules: values.charge_rules } });
    return r.rows[0];
  } catch (e: any) { if (e.code === '23505') throw invalid({ effective_from: 'A charge policy already starts on this date' }); throw e; }
}
/** Charge rules that apply to a trip date: latest dated policy on or before it, else the client's base rules. */
export async function chargeRulesOn(db: Db, actor: Actor, clientId: string, date: string): Promise<Record<string, string>> {
  if (!clientInScope(actor, clientId)) throw notFound();
  const p = (await db.query('select charge_rules from client_charge_policies where client_id=$1 and effective_from <= $2 order by effective_from desc limit 1', [clientId, date])).rows[0];
  if (p) return p.charge_rules;
  const c = (await db.query('select charge_rules from clients where id=$1', [clientId])).rows[0];
  if (!c) throw notFound();
  return c.charge_rules;
}
export async function listChargePolicies(db: Db, clientId: string) {
  return (await db.query('select effective_from, charge_rules, reason from client_charge_policies where client_id=$1 order by effective_from desc', [clientId])).rows;
}
