// Guards for hosted databases: the runtime and the migration connection must point at the SAME database, the runtime must not hold owner rights,
// and a destructive reset is only ever allowed on a local server. Values are never printed (a URL can carry a password).
export interface Target { host: string; port: string; db: string; user: string; ssl: string }
export function parseTarget(url: string): Target {
  const u = new URL(url);
  return { host: u.hostname.toLowerCase(), port: u.port || '5432', db: decodeURIComponent(u.pathname.replace(/^\//, '')), user: decodeURIComponent(u.username), ssl: u.searchParams.get('sslmode') ?? '' };
}
/** Supabase pooler hosts differ from the direct host for the same project, so compare the project reference carried in the host or the user name. */
const projectOf = (t: Target) => t.host.match(/^db\.([a-z0-9]+)\.supabase\.co$/)?.[1] ?? t.user.match(/\.([a-z0-9]{15,})$/)?.[1] ?? t.host;
export function assertSameTarget(runtimeUrl: string, ownerUrl: string): void {
  const a = parseTarget(runtimeUrl); const b = parseTarget(ownerUrl);
  if (projectOf(a) !== projectOf(b) || a.db !== b.db) throw new Error(`Refusing to run: DATABASE_URL and DATABASE_OWNER_URL point at different databases (${projectOf(a)}/${a.db} vs ${projectOf(b)}/${b.db}).`);
}
export const isLocalHost = (url: string) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(parseTarget(url).host);
export function assertResetAllowed(ownerUrl: string): void { if (!isLocalHost(ownerUrl)) throw new Error('Refusing --reset: it drops the whole schema and is allowed only on a local database.'); }
/** Transaction-mode poolers (port 6543) cannot hold session state; the app uses transaction-local settings and no named prepared statements, which is compatible. Migrations need a direct or session connection. */
export const isTransactionPooler = (url: string) => parseTarget(url).port === '6543';
