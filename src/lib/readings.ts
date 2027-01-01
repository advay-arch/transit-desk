import type { Db } from './db';
import { type Actor, requireAbility } from './access';
import { conflict, invalid, notFound } from './errors';
import { audit } from './audit';
import { saveAttachment } from './files';
import { isValidDate, istDate } from './time';

type Proof = { filename: string; bytes: Buffer };
export interface ReadingInput { vehicleId: string; date: string; openingKm: string; closingKm: string; openingProof?: Proof; closingProof?: Proof; reason?: string }
const KM = /^\d{1,7}(\.\d)?$/;

function check(raw: ReadingInput, now: Date) {
  const e: Record<string, string> = {};
  if (!isValidDate(raw.date)) e.date = 'Enter a valid date'; else if (raw.date > istDate(now)) e.date = 'A reading cannot be dated in the future';
  if (!KM.test(raw.openingKm ?? '')) e.openingKm = 'Enter the opening km (one decimal at most)';
  if (!KM.test(raw.closingKm ?? '')) e.closingKm = 'Enter the closing km (one decimal at most)';
  if (!e.openingKm && !e.closingKm && Number(raw.closingKm) < Number(raw.openingKm)) e.closingKm = 'Closing km cannot be below opening km';
  if (!raw.openingProof) e.openingProof = 'Attach the opening odometer photo';
  if (!raw.closingProof) e.closingProof = 'Attach the closing odometer photo';
  return e;
}
async function fixedVehicle(db: Db, id: string) {
  const v = (await db.query('select * from vehicles where id=$1', [id])).rows[0];
  if (!v) throw notFound('Vehicle not found');
  if (!v.fixed_vehicle) throw invalid({ vehicleId: 'Only fixed vehicles carry date-wise km readings' });
  return v;
}
async function finish(db: Db, actor: Actor, r: any, op: Proof, cp: Proof, action: string) {
  const o = await saveAttachment(db, actor, { ownerType: 'fixed_reading', ownerId: r.id, kind: 'odometer', filename: op.filename, bytes: op.bytes });
  const c = await saveAttachment(db, actor, { ownerType: 'fixed_reading', ownerId: r.id, kind: 'odometer', filename: cp.filename, bytes: cp.bytes });
  const out = (await db.query('update fixed_readings set opening_proof_id=$2, closing_proof_id=$3 where id=$1 returning *', [r.id, o.id, c.id])).rows[0];
  await audit(db, actor, { entityType: 'fixed_reading', entityId: r.id, action, reason: r.correction_reason, detail: { vehicleId: r.vehicle_id, date: r.reading_date } });
  return out;
}
/** One active reading per fixed vehicle and date, with both odometer proofs. A second entry for the date is a correction, not a duplicate. */
export async function recordReading(db: Db, actor: Actor, raw: ReadingInput, now = new Date()) {
  requireAbility(actor, 'reading.record');
  const e = check(raw, now);
  if (Object.keys(e).length) throw invalid(e);
  await fixedVehicle(db, raw.vehicleId);
  if ((await db.query(`select 1 from fixed_readings where vehicle_id=$1 and reading_date=$2 and status='active'`, [raw.vehicleId, raw.date])).rowCount) throw conflict('A reading already exists for this vehicle and date. Use a correction so the history is kept.');
  const r = (await db.query(`insert into fixed_readings (org_id, vehicle_id, reading_date, opening_km, closing_km, created_by) values ($1,$2,$3,$4,$5,$6) returning *`, [actor.orgId, raw.vehicleId, raw.date, raw.openingKm, raw.closingKm, actor.employeeId])).rows[0];
  return finish(db, actor, r, raw.openingProof!, raw.closingProof!, 'record');
}
/** Correction supersedes the old row (kept, with who and why) and needs fresh proofs. */
export async function correctReading(db: Db, actor: Actor, id: string, raw: Omit<ReadingInput, 'vehicleId' | 'date'>, now = new Date()) {
  requireAbility(actor, 'reading.record');
  const old = (await db.query(`select * from fixed_readings where id=$1 and status='active' for update`, [id])).rows[0];
  if (!old) throw notFound('Active reading not found');
  const e = check({ ...raw, vehicleId: old.vehicle_id, date: old.reading_date }, now);
  if (!raw.reason?.trim()) e.reason = 'Give the reason for the correction';
  if (Object.keys(e).length) throw invalid(e);
  await db.query(`update fixed_readings set status='superseded' where id=$1`, [id]);
  const r = (await db.query(`insert into fixed_readings (org_id, vehicle_id, reading_date, opening_km, closing_km, supersedes_id, correction_reason, created_by) values ($1,$2,$3,$4,$5,$6,$7,$8) returning *`, [actor.orgId, old.vehicle_id, old.reading_date, raw.openingKm, raw.closingKm, id, raw.reason!.trim(), actor.employeeId])).rows[0];
  return finish(db, actor, r, raw.openingProof!, raw.closingProof!, 'correct');
}
export async function listReadings(db: Db, actor: Actor, f: { vehicleId?: string; from?: string; to?: string; history?: boolean } = {}) {
  requireAbility(actor, 'reading.view');
  const w = [f.history ? 'true' : `r.status='active'`]; const p: any[] = [];
  if (f.vehicleId) { p.push(f.vehicleId); w.push(`r.vehicle_id=$${p.length}`); }
  if (f.from) { p.push(f.from); w.push(`r.reading_date >= $${p.length}`); }
  if (f.to) { p.push(f.to); w.push(`r.reading_date <= $${p.length}`); }
  return (await db.query(`select r.*, v.number vehicle_number, e.full_name recorded_by,
    (select p.closing_km from fixed_readings p where p.vehicle_id=r.vehicle_id and p.status='active' and p.reading_date < r.reading_date order by p.reading_date desc limit 1) prev_closing_km from fixed_readings r join vehicles v on v.id=r.vehicle_id left join employees e on e.id=r.created_by where ${w.join(' and ')} order by r.reading_date desc, r.created_at desc`, p)).rows;
}
