import type { Db } from './db';
import { type Actor, requireAbility, isSelf } from './access';
import { audit } from './audit';
import { conflict, invalid, notFound, type FieldErrors } from './errors';
import { rupeesToPaise } from './money';
import { isValidDate, istDate } from './time';
import { effectiveSettings } from './workflow';

export interface DieselInput { rate_date?: string; location?: string; state?: string; rate?: string }

/** Operations Manager/Head submits; Finance Head independently reviews. Submitter can never review their own rate. */
export async function submitDiesel(db: Db, actor: Actor, raw: DieselInput) {
  requireAbility(actor, 'diesel.submit');
  const e: FieldErrors = {};
  if (!raw.rate_date || !isValidDate(raw.rate_date)) e.rate_date = 'Use a valid date (YYYY-MM-DD)';
  if (!raw.location?.trim()) e.location = 'Required';
  if (!raw.state?.trim()) e.state = 'Required';
  const p = raw.rate ? rupeesToPaise(raw.rate) : null;
  if (p === null || p <= 0n) e.rate = 'Enter the rate per litre in rupees (up to 2 decimals)';
  if (Object.keys(e).length) throw invalid(e);
  try {
    const r = await db.query(`insert into diesel_rates (org_id, rate_date, location, state, rate_paise, submitted_by) values ($1,$2,$3,$4,$5,$6) returning *`,
      [actor.orgId, raw.rate_date, raw.location!.trim(), raw.state!.trim(), p!.toString(), actor.employeeId]);
    await audit(db, actor, { entityType: 'diesel_rate', entityId: r.rows[0].id, action: 'submit', to: 'pending', revision: 1 });
    return r.rows[0];
  } catch (err: any) {
    if (err.code === '23505') throw invalid({ rate_date: 'A pending or approved rate already exists for this date, location and state' });
    throw err;
  }
}

export async function reviewDiesel(db: Db, actor: Actor, id: string, decision: 'approved' | 'rejected', reason?: string) {
  requireAbility(actor, 'diesel.review');
  const cur = (await db.query('select * from diesel_rates where id=$1 for update', [id])).rows[0];
  if (!cur) throw notFound();
  if (isSelf(actor, cur.submitted_by)) throw invalid({ reviewer: 'The submitter cannot review their own diesel rate' });
  if (cur.review_status !== 'pending') throw conflict(`Rate is already ${cur.review_status}`);
  if (decision === 'rejected' && !reason?.trim()) throw invalid({ reason: 'A reason is required to reject' });
  const r = await db.query(`update diesel_rates set review_status=$2, reviewed_by=$3, reviewed_at=now(), rejection_reason=$4, revision=revision+1 where id=$1 returning *`,
    [id, decision, actor.employeeId, decision === 'rejected' ? reason!.trim() : null]);
  await audit(db, actor, { entityType: 'diesel_rate', entityId: id, action: 'review', from: 'pending', to: decision, reason, revision: r.rows[0].revision });
  return r.rows[0];
}

export async function listDiesel(db: Db, actor: Actor) {
  requireAbility(actor, 'diesel.view');
  return (await db.query('select * from diesel_rates order by rate_date desc, submitted_at desc')).rows;
}

/** Trip-time lookup (Phase 2): approved same-day rate, else latest earlier approved for the same location/state; exact-date pending needs Finance approval. */
export async function findDieselRate(db: Db, p: { date: string; location: string; state: string }) {
  const same = (await db.query(`select * from diesel_rates where rate_date=$1 and lower(location)=lower($2) and lower(state)=lower($3) and review_status in ('approved','pending') order by review_status limit 1`, [p.date, p.location, p.state])).rows[0];
  if (same?.review_status === 'approved') return { status: 'approved' as const, ratePaise: Number(same.rate_paise), rateDate: same.rate_date as string, id: same.id as string };
  if (same?.review_status === 'pending') return { status: 'pending_approval' as const, ratePaise: Number(same.rate_paise), rateDate: same.rate_date as string, id: same.id as string };
  const prior = (await db.query(`select * from diesel_rates where rate_date < $1 and lower(location)=lower($2) and lower(state)=lower($3) and review_status='approved' order by rate_date desc limit 1`, [p.date, p.location, p.state])).rows[0];
  if (prior) return { status: 'earlier_approved' as const, ratePaise: Number(prior.rate_paise), rateDate: prior.rate_date as string, id: prior.id as string };
  return { status: 'none' as const, ratePaise: null, rateDate: null, id: null };
}

/** Q5: a trip of a business type that runs on diesel cannot be created until every active pump location has an approved rate for today's IST date. Setting advance_policy.pump_rate_gate = off disables it. */
/** Places with an active pump and no approved price for today; empty when the setting does not ask for one. */
export async function missingPumpRates(db: Db, now: Date): Promise<{ location: string; state: string }[]> {
  if ((await effectiveSettings(db)).advance_policy.pump_rate_gate === 'off') return []; // database clock: a setting saved a moment ago must already apply
  const today = istDate(now);
  return (await db.query(`select distinct p.location, p.state from petrol_pumps p where p.status='active'
      and not exists (select 1 from diesel_rates d where d.rate_date=$1 and lower(d.location)=lower(p.location) and lower(d.state)=lower(p.state) and d.review_status='approved') order by 1, 2`, [today])).rows;
}
export async function pumpRateGate(db: Db, now: Date) {
  const missing = await missingPumpRates(db, now);
  if (missing.length) throw conflict(`Trips that run on diesel cannot be created until today's pump rates are approved. Waiting for: ${missing.map((m) => `${m.location}, ${m.state}`).join('; ')}.`);
}
