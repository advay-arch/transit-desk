import { withoutOrg, withOrg } from '../../src/lib/db';
import { dispatchEmails } from '../../src/lib/notify';

export default async function handler() {
  const orgs = await withoutOrg(async (db) => (await db.query('select id from scheduled_org_ids()')).rows.map((r) => r.id as string));
  const results: Array<{ orgId: string; sent?: number; captured?: number; failed?: number; error?: string }> = [];
  for (const orgId of orgs) {
    try {
      results.push({ orgId, ...(await withOrg(orgId, (db) => dispatchEmails(db))) });
    } catch (e) {
      results.push({ orgId, error: (e as Error).message });
    }
  }
  const failed = results.filter((r) => r.error || (r.failed ?? 0) > 0);
  if (failed.length) {
    console.error('Notification dispatch issues:', JSON.stringify(results));
    return new Response(JSON.stringify({ ok: false, results }), { status: 500 });
  }
  console.log('Notifications complete:', JSON.stringify(results));
  return new Response(JSON.stringify({ ok: true, results }), { status: 200 });
}

export const config = {
  schedule: '*/15 * * * *',
};
