// Sends queued operational emails: `npm run notify`. Nothing leaves the machine unless NOTIFY_EMAIL_LIVE=true and SMTP is configured; otherwise rows are only marked captured.
try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
import pg from 'pg';
import { ownerUrl } from './migrate';
import { closePool, withOrg } from '../src/lib/db';
import { dispatchEmails } from '../src/lib/notify';
import { assertSameTarget } from '../src/lib/db-target';

if (process.env.DATABASE_URL && process.env.DATABASE_OWNER_URL) { try { assertSameTarget(process.env.DATABASE_URL, process.env.DATABASE_OWNER_URL); } catch (e) { console.error((e as Error).message); process.exit(2); } }
const c = new pg.Client({ connectionString: ownerUrl(process.env.TD_DB) }); await c.connect();
const orgs = (await c.query('select id from organisations order by id')).rows.map((r) => r.id as string); await c.end();
for (const id of orgs) console.log(id, await withOrg(id, (db) => dispatchEmails(db)));
await closePool();
