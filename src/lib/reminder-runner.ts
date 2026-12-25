// Scheduled entry point for in-app reminders (P3-14). No page is involved: a scheduler calls scripts/run-reminders.ts once a day.
// Each organisation runs in its own RLS-scoped transaction, so a failure in one never half-applies another. Replays are idempotent.
import { withOrg } from './db';
import { istDate } from './time';
import { runReminderJob } from './reminders';

export async function runRemindersForOrgs(orgIds: string[], date = istDate(new Date())) {
  const out: { orgId: string; date: string; created: number; escalated: number; resolved: number; error?: string }[] = [];
  for (const orgId of orgIds) {
    try { out.push({ orgId, date, ...(await withOrg(orgId, (db) => runReminderJob(db, orgId, date))) }); }
    catch (e) { out.push({ orgId, date, created: 0, escalated: 0, resolved: 0, error: (e as Error).message }); }
  }
  return out;
}
