// Run in-app reminders for every organisation: `npm run reminders [-- --date YYYY-MM-DD]`. Meant for a daily scheduler, e.g. cron
//   30 9 * * *  cd /path/to/app && npm run reminders        (09:30 server time; the job uses the IST calendar date)
// No mail, WhatsApp or other outside channel is touched. Organisations are listed with the owner connection; the work runs as the app role.
try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
import pg from 'pg';
import { ownerUrl } from './migrate';
import { runRemindersForOrgs } from '../src/lib/reminder-runner';
import { closePool } from '../src/lib/db';
import { isValidDate } from '../src/lib/time';
import { assertSameTarget } from '../src/lib/db-target';

const i = process.argv.indexOf('--date'); const date = i > 0 ? process.argv[i + 1] : undefined;
if (date !== undefined && !isValidDate(date)) { console.error('Use --date YYYY-MM-DD'); process.exit(2); }
if (process.env.DATABASE_URL && process.env.DATABASE_OWNER_URL) { try { assertSameTarget(process.env.DATABASE_URL, process.env.DATABASE_OWNER_URL); } catch (e) { console.error((e as Error).message); process.exit(2); } } // never list organisations from one database and write reminders to another
const c = new pg.Client({ connectionString: ownerUrl(process.env.TD_DB) }); await c.connect();
const orgs = (await c.query('select id from organisations order by id')).rows.map((r) => r.id as string); await c.end();
const res = await runRemindersForOrgs(orgs, date);
for (const r of res) console.log(`${r.orgId} ${r.date} created=${r.created} escalated=${r.escalated} resolved=${r.resolved}${r.error ? ` ERROR ${r.error}` : ''}`);
await closePool();
if (res.some((r) => r.error)) process.exit(1);
