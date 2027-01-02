import { describe, expect, it } from 'vitest';
import { ABILITIES, can, loadActor, type Ability, type Actor } from '../src/lib/access';
import { TASKS, withViews } from '../src/lib/access-matrix';
import { saveAccessChanges } from '../src/lib/access-admin';
import { calendarEvents } from '../src/lib/calendar';
import { listDiesel } from '../src/lib/fuel';
import { FIX } from '../src/lib/fixtures';
import { MASTERS } from '../src/lib/masters/registry';
import { getRecord, listRecords } from '../src/lib/masters/service';
import { getTrip, listTrips } from '../src/lib/trips';
import { listNotifications, notify, unreadCount, type NotifyKind } from '../src/lib/notify';
import { workRecords } from '../src/lib/work-records';
import { as, expectAppError } from './helpers';

const KEYS = (Object.keys(ABILITIES) as Ability[]).filter((k) => k !== 'employee.manage');
const SCREENS = Object.values(MASTERS).filter((m) => !m.internal && m.entity !== 'vendor_bank').map((m) => m.entity);

describe('what is not switched on cannot be seen', () => {
  it('the inbox, its count and its emails leave out trips, advances and settlements that are switched off', () => as(FIX.emp.asha, async (db, admin) => {
    const hari = FIX.emp.hari; const sent = async () => (await db.query(`select count(*)::int n from email_queue where event_key like 'see:%' and to_email=(select work_email from employees where id=$1)`, [hari])).rows[0].n;
    const ev = (key: string, kind: NotifyKind, link: string) => notify(db, FIX.orgA, { key: `see:${key}`, kind, title: `About ${key}`, body: 'x', link, roles: ['operations_head'] });
    const all = async (n: string) => { await ev(`t${n}`, 'trip_created', '/trips/1'); await ev(`a${n}`, 'payment_recorded', '/advances'); await ev(`s${n}`, 'final_settlement', '/settlements/1'); };
    await all('1'); expect((await listNotifications(db, await loadActor(db, hari))).filter((x) => x.title.startsWith('About')).map((x) => x.title).sort()).toEqual(['About a1', 'About t1']); expect(await sent()).toBe(2); // a Head has no F&F screen
    await saveAccessChanges(db, admin, { people: [{ id: hari, set: Object.fromEntries(KEYS.map((k) => [k, k === 'master.read'])) }] });
    await all('2'); const now = await loadActor(db, hari);
    expect(await listNotifications(db, now)).toEqual([]); expect(await unreadCount(db, now)).toBe(0); expect(await sent()).toBe(2);
  }));
  it('only “Use TripPe” on: every record list, every record, every trip and the calendar stay closed, for every job type', () => as(FIX.emp.asha, async (db, admin) => {
    for (const who of ['omar', 'north', 'hari', 'finch', 'ines'] as const) {
      const a = await loadActor(db, FIX.emp[who]);
      await saveAccessChanges(db, admin, { people: [{ id: a.employeeId, set: Object.fromEntries(KEYS.map((k) => [k, k === 'master.read'])) }] });
      const now = await loadActor(db, a.employeeId);
      expect(KEYS.filter((k) => can(now, k))).toEqual(['master.read']);
      for (const e of SCREENS) await expectAppError(listRecords(db, now, e), 'forbidden');
      await expectAppError(getRecord(db, now, 'client', FIX.client.buildco), 'forbidden');
      await expectAppError(getRecord(db, now, 'vendor', FIX.vendor.roadFleet), 'forbidden');
      await expectAppError(listDiesel(db, now), 'forbidden');
      await expectAppError(listTrips(db, now), 'forbidden');
      await expectAppError(getTrip(db, now, '00000000-0000-4000-8000-000000000000'), 'forbidden');
      expect(await calendarEvents(db, now, '2020-01-01', '2030-01-01', '2027-01-02')).toEqual([]);
      expect(Object.values(await workRecords(db, now)).flat()).toEqual([]);
    }
  }));
  it('one screen switched on opens that screen and no other', () => as(FIX.emp.asha, async (db, admin) => {
    const omar = await loadActor(db, FIX.emp.omar);
    await saveAccessChanges(db, admin, { people: [{ id: omar.employeeId, set: Object.fromEntries(KEYS.map((k) => [k, ['master.read', 'vendor.view'].includes(k)])) }] });
    const now = await loadActor(db, omar.employeeId);
    expect((await listRecords(db, now, 'vendor')).total).toBeGreaterThan(0);
    for (const e of SCREENS.filter((x) => x !== 'vendor')) await expectAppError(listRecords(db, now, e), 'forbidden');
  }));
  it('closing a screen closes every action on it, even one still marked on or given by the job type', () => {
    const base = { employeeId: 'x', orgId: 'o', role: 'operations_head', status: 'active', effectiveFrom: null, assignedClientIds: [], managerScopeType: null, managerScopeValue: null, financeLimitPaise: null } as Actor;
    expect(can(base, 'trip.review')).toBe(true);
    const shut = { ...base, overrides: { 'trip.view': false, 'trip.review': true } };
    expect([can(shut, 'trip.review'), can(shut, 'trip.create'), can(shut, 'advance.request')]).toEqual([false, false, false]);
    expect(can({ ...base, overrides: { 'master.read': false } }, 'client.view')).toBe(false);
  });
  it('unticking “Use TripPe” unticks everything, and the grid shows it', () => {
    const all = TASKS.flatMap((g) => g.tasks.flatMap((t) => t.keys));
    expect(new Set(withViews(['master.read'], false))).toEqual(new Set(all));
  });
});
