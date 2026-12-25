import pg from 'pg';

pg.types.setTypeParser(1082, (v: string) => v); // date -> 'YYYY-MM-DD' string, never a JS Date
let pool: pg.Pool | undefined;
export function getPool(): pg.Pool {
  pool ??= new pg.Pool({
    connectionString: process.env.DATABASE_URL ?? `postgres://td_app:td_app_local@localhost:${process.env.TD_PG_PORT ?? 54329}/${process.env.TD_DB ?? 'transit_desk'}`,
    max: 10,
  });
  // return numeric/bigint as strings (exact); we convert explicitly
  return pool;
}
export async function closePool() { await pool?.end(); pool = undefined; }

export type Db = pg.PoolClient;

/** Run fn in a transaction scoped to one organisation (RLS key is transaction-local). */
export async function withOrg<T>(orgId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await getPool().connect();
  try {
    await db.query('begin');
    await db.query("select set_config('app.org_id', $1, true)", [orgId]);
    const out = await fn(db);
    await db.query('commit');
    return out;
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally {
    db.release();
  }
}

/** For pre-auth lookups that call SECURITY DEFINER functions only. */
export async function withoutOrg<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const db = await getPool().connect();
  try { return await fn(db); } finally { db.release(); }
}
