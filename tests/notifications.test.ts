// Inbox and the three operational emails: LR issued, payment recorded with a UTR, final settlement. Each fires once; nothing else sends.
import { describe, expect, it } from 'vitest';
import { approveSettlement, recordBasePayment, verifyVendorGst, recordGstPayment } from '../src/lib/settlements';
import { loadActor } from '../src/lib/access';
import { dispatchEmails, listNotifications, markRead, notify, unreadCount } from '../src/lib/notify';
import { FIX, inOrg } from './helpers';
import { D_, TODAY, actors, settings, issue, advanced, pod, prep } from './settlement-helpers';

const count = async (db: any, where: string, args: unknown[] = []) => (await db.query(`select count(*)::int n from notifications where ${where}`, args)).rows[0].n as number;
const mails = async (db: any, kind: string) => (await db.query(`select * from email_queue where kind=$1`, [kind])).rows;

describe('LR issued -> one notice and one email per person', () => {
  it('a draft sends nothing; issue sends once; a replay of the same event adds nothing', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const before = await count(db, `kind='trip_created'`);
      const t = await issue(db, a);
      const after = await count(db, `kind='trip_created'`);
      expect(after - before).toBeGreaterThanOrEqual(2); // the requester and the Operations Head
      const mine = await count(db, `kind='trip_created' and event_key=$1 and recipient_id=$2`, [`trip.created:${t.id}`, FIX.emp.omar]);
      expect(mine).toBe(1);
      expect((await mails(db, 'trip_created')).filter((m: any) => m.event_key === `trip.created:${t.id}`).length).toBe(after - before);
      await notify(db, FIX.orgA, { key: `trip.created:${t.id}`, kind: 'trip_created', title: 'x', body: 'x', roles: ['operations_head'], also: [FIX.emp.omar] });
      expect(await count(db, `kind='trip_created'`)).toBe(after); // replay: still once
    });
  });
});

describe('payments and the final settlement', () => {
  it('the non-GST payment sends a payment notice; the GST payment that completes it sends ONE combined final notice instead', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t1 = await advanced(db, a, 'NTF00001'); await pod(db, a, t1.id, '2027-01-21', '2027-01-22');
      const t2 = await advanced(db, a, 'NTF00003'); await pod(db, a, t2.id, '2027-01-24', '2027-01-25'); // same two-trip shape as the settlement suite: base 5600, GST 3600
      const st = await prep(db, a); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      await recordBasePayment(db, a.finch, st.id, { utr: 'NTFUTRBASE001', paidOn: TODAY, amount: '5600' });
      const baseKey = (await db.query(`select id from settlement_payments where settlement_id=$1 and leg='base'`, [st.id])).rows[0].id;
      expect(await count(db, `event_key=$1`, [`payment:stl:${baseKey}`])).toBeGreaterThan(0);
      expect(await count(db, `event_key=$1`, [`final:${st.id}`])).toBe(0); // GST still open
      await verifyVendorGst(db, a.finch, st.id, { vendor_invoice_no: 'VI-1', vendor_invoice_date: '2027-02-03', vendor_gstin: '07AAAAV0001C1Z1', gstr2b_period: '2027-02', gst_amount: '3600' });
      expect(await count(db, `event_key=$1`, [`final:${st.id}`])).toBe(0); // verifying is not a payment
      await recordGstPayment(db, a.finch, st.id, { utr: 'NTFUTRGST0001', paidOn: TODAY, amount: '3600' });
      const gstKey = (await db.query(`select id from settlement_payments where settlement_id=$1 and leg='gst'`, [st.id])).rows[0].id;
      expect(await count(db, `event_key=$1`, [`payment:stl:${gstKey}`])).toBe(0); // folded into the final notice
      const fin = (await mails(db, 'final_settlement')).filter((m: any) => m.event_key === `final:${st.id}`);
      expect(fin.length).toBeGreaterThan(0); expect(new Set(fin.map((m: any) => m.to_email)).size).toBe(fin.length); // one per person
      expect(fin[0].body).toMatch(/NTFUTRGST0001/); expect(fin[0].body).toMatch(/completed the settlement/);
    });
  });
  it('a rejected payment sends nothing', async () => {
    await inOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a, '0');
      const t1 = await advanced(db, a, 'NTF00002'); await pod(db, a, t1.id, '2027-01-21', '2027-01-22');
      const st = await prep(db, a); await approveSettlement(db, a.finch, st.id, {}, D_('2027-02-02'));
      const n0 = await count(db, '1=1');
      await expect(recordBasePayment(db, a.finch, st.id, { utr: 'bad', paidOn: TODAY, amount: '1' })).rejects.toBeTruthy();
      expect(await count(db, '1=1')).toBe(n0);
    });
  });
});

describe('inbox and delivery queue', () => {
  it('each person sees and clears only their own inbox', async () => {
    await inOrg(FIX.orgA, async (db) => {
      await notify(db, FIX.orgA, { key: 'test:inbox', kind: 'trip_created', title: 'T', body: 'B', link: '/trips', roles: [], also: [FIX.emp.omar, FIX.emp.hari] });
      expect(await unreadCount(db, await loadActor(db, FIX.emp.omar))).toBeGreaterThanOrEqual(1);
      const before = await unreadCount(db, await loadActor(db, FIX.emp.hari));
      await markRead(db, FIX.emp.omar);
      expect(await unreadCount(db, await loadActor(db, FIX.emp.omar))).toBe(0);
      expect(await unreadCount(db, await loadActor(db, FIX.emp.hari))).toBe(before); // untouched
      const other = (await listNotifications(db, await loadActor(db, FIX.emp.hari)))[0];
      await markRead(db, FIX.emp.omar, other.id); expect(await unreadCount(db, await loadActor(db, FIX.emp.hari))).toBe(before); // cannot clear someone else's
    });
  });
  it('staging only captures; live sends once, retries a failure up to five times, then gives up', async () => {
    await inOrg(FIX.orgA, async (db) => {
      await notify(db, FIX.orgA, { key: 'test:mail', kind: 'trip_created', title: 'T', body: 'B', roles: [], also: [FIX.emp.omar] });
      await db.query(`update email_queue set status='sent' where status in ('queued','captured')`); // isolate from other rows
      await notify(db, FIX.orgA, { key: 'test:mail2', kind: 'trip_created', title: 'T2', body: 'B2', roles: [], also: [FIX.emp.omar] });
      expect(await dispatchEmails(db, {} as any, async () => { throw new Error('must not send'); })).toEqual({ sent: 0, captured: 1, failed: 0 });
      await notify(db, FIX.orgA, { key: 'test:mail3', kind: 'trip_created', title: 'T3', body: 'B3', roles: [], also: [FIX.emp.omar] });
      const env: any = { NOTIFY_EMAIL_LIVE: 'true', SMTP_HOST: 'smtp.invalid', MAIL_FROM: 'noreply@example.test' };
      let calls = 0; const ok = async () => { calls++; };
      expect((await dispatchEmails(db, env, ok)).sent).toBe(1); expect((await dispatchEmails(db, env, ok)).sent).toBe(0); expect(calls).toBe(1);
      await notify(db, FIX.orgA, { key: 'test:mail4', kind: 'trip_created', title: 'T4', body: 'B4', roles: [], also: [FIX.emp.omar] });
      const bad = async () => { throw new Error('smtp down'); };
      for (let i = 0; i < 4; i++) expect((await dispatchEmails(db, env, bad)).failed).toBe(0);
      expect((await dispatchEmails(db, env, bad)).failed).toBe(1); expect((await dispatchEmails(db, env, ok)).sent).toBe(0);
    });
  });
});
