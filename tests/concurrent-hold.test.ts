// The Rs 1,00,000 company-wide POD hold under competing writes (committed transactions on separate connections).
// Rule: creation is refused only when issued-LR revenue awaiting its POD is strictly above the limit, read at the moment of each write.
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { withOrg } from '../src/lib/db';
import { saveRequisition } from '../src/lib/trips';
import { podRevenueHold, VENDOR_HOLD_LIMIT_PAISE } from '../src/lib/podhold';
import { FIX } from './helpers';
import { settings, actors, EXTRA } from './settlement-helpers';

const owner = new pg.Pool({ connectionString: `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test` });
const tag = `CHOLD${Date.now()}`;
afterAll(async () => { // committed rows are removed so no other test sees them
  const c = await owner.connect();
  try {
    await c.query('begin'); await c.query('set local session_replication_role = replica');
    await c.query(`delete from trip_events where trip_id in (select id from trips where hard_lr_ref like $1)`, [`${tag}%`]);
    await c.query(`delete from trips where hard_lr_ref like $1`, [`${tag}%`]);
    await c.query('commit');
  } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  await owner.end();
});

const clone = (paise: bigint, n: string) => owner.query(`insert into trips select (jsonb_populate_record(null::trips, to_jsonb(t) || jsonb_build_object('id', gen_random_uuid(), 'hard_lr_ref', $2::text, 'lr_no', $3::text, 'trip_no', $4::text, 'quote', jsonb_set(t.quote, '{components,revenue}', to_jsonb($5::text))))).* from trips t where t.id=$1`,
  [FIX.trip.lrA, `${tag}-L${n}`, `${tag}-LR${n}`, `${tag}-T${n}`, paise.toString()]);
const REQ = (n: string) => ({ hard_lr_ref: `${tag}-NEW${n}`, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'Competing writes', tonnes: '10', transit_days: '2', extra: EXTRA });
const create = (n: string) => withOrg(FIX.orgA, async (db) => saveRequisition(db, (await actors(db)).omar, REQ(n)));
const total = () => withOrg(FIX.orgA, async (db) => (await podRevenueHold(db, FIX.orgA)).lrs.filter((l) => l.vendor_id === FIX.vendor.roadFleet).reduce((s, l) => s + l.revenue, 0n));
const made = async (prefix: string) => (await owner.query(`select count(*)::int n from trips where hard_lr_ref like $1`, [`${tag}-NEW${prefix}%`])).rows[0].n as number;

describe('POD hold under competing writes', () => {
  it('five simultaneous creations at exactly the limit all succeed; at one paisa above all are refused; a hold lifted mid-flight leaves only consistent outcomes', async () => {
    await withOrg(FIX.orgA, async (db) => { await settings(db, await actors(db)); });
    // A. exactly the limit: not held
    const base = await total(); expect(base < VENDOR_HOLD_LIMIT_PAISE).toBe(true);
    await clone(VENDOR_HOLD_LIMIT_PAISE - base, 'A'); expect(await total()).toBe(VENDOR_HOLD_LIMIT_PAISE);
    const a = await Promise.allSettled(['A1', 'A2', 'A3', 'A4', 'A5'].map(create));
    expect(a.filter((r) => r.status === 'fulfilled')).toHaveLength(5); expect(await made('A')).toBe(5);
    // B. one paisa above: every competing creation is refused with the hold, and none is half-created
    await clone(1n, 'B'); expect(await total()).toBe(VENDOR_HOLD_LIMIT_PAISE + 1n);
    const b = await Promise.allSettled(['B1', 'B2', 'B3', 'B4', 'B5'].map(create));
    expect(b.every((r) => r.status === 'rejected' && (r.reason as any).code === 'conflict' && /New trips are on hold/.test((r.reason as any).message))).toBe(true); expect(await made('B')).toBe(0);
    // C. the qualifying POD arrives while five creations are in flight: each one sees a committed state either side of it
    const lift = owner.query(`delete from trips where hard_lr_ref=$1`, [`${tag}-LB`]);
    const c = await Promise.allSettled([...['C1', 'C2', 'C3', 'C4', 'C5'].map(create), lift]);
    const creations = c.slice(0, 5); const okN = creations.filter((r) => r.status === 'fulfilled').length;
    for (const r of creations) if (r.status === 'rejected') { expect((r.reason as any).code).toBe('conflict'); expect((r.reason as any).message).toMatch(/New trips are on hold/); }
    expect(await made('C')).toBe(okN); // one row per success, nothing else (no unique-key or deadlock errors)
    // D. after the release the hold is off, and stays off for new writers
    expect(await total()).toBe(VENDOR_HOLD_LIMIT_PAISE); await create('D1'); expect(await made('D')).toBe(1);
  });
});
