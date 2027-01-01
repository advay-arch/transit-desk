// Two reviewers approving the same submitted trip at the same moment: one LR, one winner, the other told the trip is no longer awaiting review.
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { withOrg } from '../src/lib/db';
import { loadActor } from '../src/lib/access';
import { reviewTrip, saveRequisition, submitRequisition, reviewRequisition, submitTrip } from '../src/lib/trips';
import { FIX } from './helpers';
import { settings, actors, EXTRA } from './settlement-helpers';

const owner = new pg.Pool({ connectionString: `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test` });
let tripId = ''; let seqBefore: string | null = null;
afterAll(async () => { // committed rows are removed so no other test sees them
  if (tripId) {
    const c = await owner.connect();
    try {
      await c.query('begin'); await c.query(`set local session_replication_role = replica`);
      await c.query('delete from trip_events where trip_id=$1', [tripId]);
      await c.query('delete from trips where id=$1', [tripId]);
      if (seqBefore !== null) await c.query(`update lr_sequences set last_seq=$1 where org_id=$2`, [seqBefore, FIX.orgA]);
      await c.query('commit');
    } catch (e) { await c.query('rollback'); throw e; } finally { c.release(); }
  }
  await owner.end();
});

describe('two reviewers, one LR', () => {
  it('only one of two simultaneous approvals issues the LR; the other is refused and nothing is issued twice', async () => {
    seqBefore = (await owner.query(`select max(last_seq)::text s from lr_sequences where org_id=$1`, [FIX.orgA])).rows[0].s;
    const hard = `CONC-${Date.now()}`;
    tripId = await withOrg(FIX.orgA, async (db) => {
      const a = await actors(db); await settings(db, a);
      const t = await saveRequisition(db, a.omar, { hard_lr_ref: hard, client_id: FIX.client.buildco, vehicle_busy_reason: 'Synthetic second run', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-20', consignee: 'Concurrent site', tonnes: '10', transit_days: '2', extra: EXTRA });
      await submitRequisition(db, a.omar, t.id); await reviewRequisition(db, a.north, t.id, 'approve'); await submitTrip(db, a.omar, t.id);
      return t.id;
    });
    const approve = (emp: string) => withOrg(FIX.orgA, async (db) => reviewTrip(db, await loadActor(db, emp), tripId, 'approve'));
    const results = await Promise.allSettled([approve(FIX.emp.hari), approve(FIX.emp.asha)]);
    const ok = results.filter((r) => r.status === 'fulfilled'), bad = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(ok).toHaveLength(1); expect(bad).toHaveLength(1);
    expect(bad[0].reason.code).toBe("conflict"); expect(bad[0].reason.message).toMatch(/not awaiting final review/);
    const rows = (await owner.query(`select lr_no, status from trips where hard_lr_ref=$1`, [hard])).rows;
    expect(rows).toHaveLength(1); expect(rows[0].status).toBe('issued');
    expect((await owner.query(`select count(*)::int n from trip_events where trip_id=$1 and kind='lr_issued'`, [tripId])).rows[0].n).toBe(1);
    const used = (await owner.query(`select count(*)::int n from trips where lr_no=$1`, [rows[0].lr_no])).rows[0].n; expect(used).toBe(1);
  });
});
