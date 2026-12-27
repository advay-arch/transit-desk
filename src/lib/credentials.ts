// Admin-managed username and password for non-Admin staff. Only Admin sets a username or resets a password; nobody can read a password back.
// Hashes live in employee_credentials (the app role cannot select the hash column). Secrets never reach the audit trail or logs.
import { randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db';
import { withOrg, withoutOrg } from './db';
import { type Actor, loadActor, requireAbility } from './access';
import { audit } from './audit';
import { conflict, forbidden, invalid, notFound } from './errors';

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no look-alike characters

export async function hashPassword(pw: string): Promise<string> { const salt = randomBytes(16); return `scrypt$${salt.toString('hex')}$${(await scrypt(pw, salt, 32)).toString('hex')}`; }
export async function checkPassword(pw: string, stored: string): Promise<boolean> {
  const [alg, salt, hash] = stored.split('$'); if (alg !== 'scrypt' || !salt || !hash) return false;
  const got = await scrypt(pw, Buffer.from(salt, 'hex'), 32); const want = Buffer.from(hash, 'hex'); return got.length === want.length && timingSafeEqual(got, want);
}
const DUMMY = hashPassword('not-a-real-password'); // spent on unknown usernames so timing does not tell them apart
export const tempPassword = () => Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

/** Admin sets or changes a non-Admin user's username and/or replaces their password. Replacing a password signs the person out everywhere. Returns the new temporary password once. */
export async function setCredential(db: Db, actor: Actor, employeeId: string, i: { username?: string; resetPassword?: boolean }): Promise<{ username: string; tempPassword?: string }> {
  requireAbility(actor, 'employee.manage');
  if (actor.role !== 'administrator') throw forbidden('Only an Administrator can set sign-in credentials');
  const emp = (await db.query('select id, full_name from employees where id=$1', [employeeId])).rows[0]; if (!emp) throw notFound();
  const acc = (await db.query(`select role from employee_access_revisions where employee_id=$1 and effective_from <= clock_timestamp() order by effective_from desc, seq desc limit 1`, [employeeId])).rows[0];
  if (!acc) throw conflict('This person has no access to sign in with');
  if (acc.role === 'administrator') throw forbidden('An Administrator signs in with an emailed code or Google; a username and password are for other staff');
  const cur = (await db.query('select username from employee_credentials where employee_id=$1', [employeeId])).rows[0];
  const username = (i.username ?? cur?.username ?? '').trim().toLowerCase();
  if (!USERNAME_RE.test(username)) throw invalid({ username: 'Use 3 to 32 letters, digits, dots, dashes or underscores, starting with a letter or digit' });
  if (!cur && !i.resetPassword) throw invalid({ username: 'Issue a password with the username the first time' });
  let temp: string | undefined; let hash: string | undefined;
  if (i.resetPassword || !cur) { temp = tempPassword(); hash = await hashPassword(temp); }
  try {
    if (cur) { await db.query(`update employee_credentials set username=$2, set_by=$3, set_at=now() where employee_id=$1`, [employeeId, username, actor.employeeId]); if (hash) await db.query(`update employee_credentials set password_hash=$2 where employee_id=$1`, [employeeId, hash]); }
    else await db.query(`insert into employee_credentials (employee_id, org_id, username, password_hash, set_by) values ($1,$2,$3,$4,$5)`, [employeeId, actor.orgId, username, hash, actor.employeeId]);
  } catch (e: any) { if (e.code === '23505') throw invalid({ username: 'That username is taken' }); throw e; }
  await db.query('select auth_credential_clear($1)', [username]);
  if (cur && cur.username !== username) await db.query('select auth_credential_clear($1)', [cur.username]);
  if (temp || (cur && cur.username !== username)) await db.query('select auth_revoke_sessions($1)', [employeeId]); // a changed credential ends every open session
  await audit(db, actor, { entityType: 'employee', entityId: employeeId, action: temp ? (cur ? 'password_reset' : 'credential_issue') : 'username_change', from: cur?.username, to: username, detail: { password_replaced: !!temp, sessions_revoked: !!(temp || (cur && cur.username !== username)) } });
  return { username, tempPassword: temp };
}

/** Username and password sign-in. Five wrong tries lock the username for 15 minutes. Wrong name, wrong password, locked and inactive all answer alike. */
export async function signInWithPassword(username: string, password: string): Promise<{ sessionId: string; employeeId: string; orgId: string } | null> {
  const u = username.trim().toLowerCase(); if (!u || !password || password.length > 200) return null;
  return withoutOrg(async (db) => {
    const row = (await db.query('select * from auth_credential_lookup($1)', [u])).rows[0];
    const ok = row && !row.locked ? await checkPassword(password, row.password_hash) : (await checkPassword(password, await DUMMY), false);
    if (!ok) { if (!row?.locked) await db.query('select auth_credential_fail($1)', [u]); return null; }
    const active = await withOrg(row.org_id, async (tx) => { try { const a = await loadActor(tx, row.employee_id); if (a.status !== 'active' || a.role === 'administrator') return false;
      // an old password does not revive after the person held Administrator access: only a reset (which moves set_at forward) makes it usable again
      return (await tx.query(`select 1 from employee_credentials c join employee_access_revisions r on r.employee_id = c.employee_id where c.employee_id = $1 and r.role = 'administrator' and r.effective_from > c.set_at limit 1`, [row.employee_id])).rowCount === 0; } catch { return false; } });
    if (!active) return null;
    await db.query('select auth_credential_clear($1)', [u]);
    const s = await db.query('select auth_create_session($1,$2) as id', [row.employee_id, 12]);
    await withOrg(row.org_id, (tx) => audit(tx, { orgId: row.org_id, employeeId: row.employee_id }, { entityType: 'session', entityId: s.rows[0].id, action: 'sign_in', detail: { method: 'password' } }));
    return { sessionId: s.rows[0].id, employeeId: row.employee_id, orgId: row.org_id };
  });
}

/** "I cannot sign in": tells the Administrators, once an hour per person. The caller learns nothing about whether the name exists. */
export async function requestHelp(identifier: string, note: string) {
  if (!identifier.trim()) return;
  await withoutOrg((db) => db.query('select auth_help_request($1,$2)', [identifier.slice(0, 200), note.slice(0, 300)]));
}
export const credentialOf = async (db: Db, employeeId: string) => (await db.query('select username, set_at from employee_credentials where employee_id=$1', [employeeId])).rows[0] as { username: string; set_at: Date } | undefined;
