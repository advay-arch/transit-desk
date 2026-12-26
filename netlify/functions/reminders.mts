import { withoutOrg } from '../../src/lib/db';
import { runRemindersForOrgs } from '../../src/lib/reminder-runner';

export default async function handler() {
  const orgs = await withoutOrg(async (db) => (await db.query('select id from scheduled_org_ids()')).rows.map((r) => r.id as string));
  const results = await runRemindersForOrgs(orgs);
  const failed = results.filter((r) => r.error);
  if (failed.length) {
    console.error('Reminder failures:', JSON.stringify(failed));
    return new Response(JSON.stringify({ ok: false, results }), { status: 500 });
  }
  console.log('Reminders complete:', JSON.stringify(results));
  return new Response(JSON.stringify({ ok: true, results }), { status: 200 });
}

export const config = {
  schedule: '0 4 * * *', // 09:30 IST daily
};
