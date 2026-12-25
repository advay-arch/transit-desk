import { withOrg, withoutOrg, type Db } from './db';
import { loadActor, type Actor } from './access';
import { AppError } from './errors';
import { randomInt } from 'node:crypto';
import { sha256, sign, verifySig } from './crypto';
import { audit } from './audit';

export const COOKIE = 'td_session';

/** Sign-in by emailed 6-digit code (15 min, 5 guesses). The reply never reveals whether the email belongs to an employee. */
const otpHash = (employeeId: string, code: string) => sha256(`${employeeId}:${code}`);
export async function requestSignIn(email: string): Promise<{ code?: string }> {
  const e = email.trim().toLowerCase();
  return withoutOrg(async (db) => {
    const r = await db.query('select * from auth_find_employee_by_email($1)', [e]);
    if (!r.rows[0]) return {};
    const { employee_id, org_id } = r.rows[0];
    const ok = await withOrg(org_id, async (tx) => {
      try { const a = await loadActor(tx, employee_id); return a.status === 'active'; } catch { return false; }
    });
    if (!ok) return {};
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const issued = (await db.query('select auth_issue_otp($1,$2,$3) as ok', [employee_id, otpHash(employee_id, code), 15])).rows[0].ok;
    return issued ? { code } : {};
  });
}

/** Checks the emailed code and creates a server-side session. Wrong, expired, used and too-many-guess codes all return null alike. */
export async function verifyCode(email: string, code: string): Promise<{ sessionId: string; employeeId: string; orgId: string } | null> {
  const c = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  return withoutOrg(async (db) => {
    const r = await db.query('select * from auth_find_employee_by_email($1)', [email.trim().toLowerCase()]);
    if (!r.rows[0]) return null;
    const { employee_id, org_id } = r.rows[0];
    if (!(await db.query('select auth_verify_otp($1,$2) as ok', [employee_id, otpHash(employee_id, c)])).rows[0].ok) return null;
    const ok = await withOrg(org_id, async (tx) => { try { return (await loadActor(tx, employee_id)).status === 'active'; } catch { return false; } });
    if (!ok) return null;
    const s = await db.query('select auth_create_session($1,$2) as id', [employee_id, 12]);
    await withOrg(org_id, (tx) => audit(tx, { orgId: org_id, employeeId: employee_id }, { entityType: 'session', entityId: s.rows[0].id, action: 'sign_in' }));
    return { sessionId: s.rows[0].id, employeeId: employee_id, orgId: org_id };
  });
}

/** Consumes an invite/sign-in token (single use) and creates a server-side session. */
export async function acceptToken(token: string): Promise<{ sessionId: string; employeeId: string; orgId: string } | null> {
  return withoutOrg(async (db) => {
    const r = await db.query('select * from auth_consume_token($1)', [sha256(token)]);
    const t = r.rows[0];
    if (!t) return null;
    const ok = await withOrg(t.org_id, async (tx) => { try { return (await loadActor(tx, t.employee_id)).status === 'active'; } catch { return false; } });
    if (!ok) return null;
    const s = await db.query('select auth_create_session($1,$2) as id', [t.employee_id, 12]);
    await withOrg(t.org_id, (tx) => audit(tx, { orgId: t.org_id, employeeId: t.employee_id }, { entityType: 'session', entityId: s.rows[0].id, action: t.purpose === 'invite' ? 'accept_invite' : 'sign_in' }));
    return { sessionId: s.rows[0].id, employeeId: t.employee_id, orgId: t.org_id };
  });
}

export const cookieValue = (sessionId: string) => `${sessionId}.${sign(sessionId)}`;
export function parseCookie(v: string | undefined): string | null {
  if (!v) return null;
  const [id, sig] = v.split('.');
  return id && sig && verifySig(id, sig) ? id : null;
}
export async function sessionFromCookie(v: string | undefined): Promise<{ employeeId: string; orgId: string } | null> {
  const id = parseCookie(v);
  if (!id) return null;
  const r = await withoutOrg((db) => db.query('select * from auth_session_employee($1)', [id]));
  return r.rows[0] ? { employeeId: r.rows[0].employee_id, orgId: r.rows[0].org_id } : null;
}
export async function endSession(v: string | undefined) {
  const id = parseCookie(v); // only this browser's session: other devices stay signed in
  if (id) await withoutOrg((db) => db.query('select auth_revoke_session($1)', [id]));
}

export async function findEmployeeByEmail(email: string): Promise<{ employeeId: string; orgId: string } | null> {
  const r = await withoutOrg((db) => db.query('select * from auth_find_employee_by_email($1)', [email.trim().toLowerCase()]));
  return r.rows[0] ? { employeeId: r.rows[0].employee_id, orgId: r.rows[0].org_id } : null;
}

/** Every backend action runs here: the actor is reloaded from the database, so revocation and effective dates apply immediately. */
export async function withActor<T>(session: { employeeId: string; orgId: string }, fn: (db: Db, actor: Actor) => Promise<T>): Promise<T> {
  return withOrg(session.orgId, async (db) => {
    const actor = await loadActor(db, session.employeeId);
    if (actor.status !== 'active') throw new AppError('unauthenticated', 'Your access is inactive');
    return fn(db, actor);
  });
}
