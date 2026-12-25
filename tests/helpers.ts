import { getPool, type Db } from '../src/lib/db';
import { loadActor, type Actor } from '../src/lib/access';
import { FIX } from '../src/lib/fixtures';

export { FIX };
export const A = FIX.orgA;
export const B = FIX.orgB;

/** Runs fn inside an org-scoped transaction that is always rolled back, so tests never pollute each other. */
export async function inOrg<T>(orgId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await getPool().connect();
  try {
    await db.query('begin');
    await db.query("select set_config('app.org_id', $1, true)", [orgId]);
    return await fn(db);
  } finally {
    await db.query('rollback').catch(() => {});
    db.release();
  }
}
/** Convenience: run as an employee of org A (default) with the actor freshly loaded from the database. */
export async function as<T>(employeeId: string, fn: (db: Db, actor: Actor) => Promise<T>, orgId = A, at?: Date): Promise<T> {
  return inOrg(orgId, async (db) => fn(db, await loadActor(db, employeeId, at)));
}
export async function expectAppError(p: Promise<unknown>, code: string, fieldOrMsg?: string | RegExp) {
  try { await p; } catch (e: any) {
    if (e.code !== code) throw new Error(`expected AppError ${code}, got ${e.code ?? e.name}: ${e.message}`, { cause: e });
    if (typeof fieldOrMsg === 'string' && !(fieldOrMsg in e.fields) && !e.message.includes(fieldOrMsg)) throw new Error(`expected field/message "${fieldOrMsg}", got fields ${JSON.stringify(e.fields)} / ${e.message}`, { cause: e });
    if (fieldOrMsg instanceof RegExp && !fieldOrMsg.test(e.message + JSON.stringify(e.fields))) throw new Error(`message mismatch: ${e.message} ${JSON.stringify(e.fields)}`, { cause: e });
    return e;
  }
  throw new Error(`expected AppError ${code}, but it succeeded`);
}
