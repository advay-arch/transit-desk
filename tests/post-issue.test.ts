import { describe, expect, it } from 'vitest';
import { loadActor } from '../src/lib/access';
import { closeTrip, getTrip, listTrips, postIssueNext, type PostIssueProgress } from '../src/lib/trips';
import { FIX, inOrg } from './helpers';

const blank: PostIssueProgress = { advance: null, delivery: null, pod: null, invoice: null, vendorPaid: false };

describe('post-LR handoffs', () => {
    it('tracks handoffs and keeps exceptions ahead of billing', () => {
        expect(postIssueNext(null).label).toBe('Open trip for advance, delivery and billing');
        expect(postIssueNext(blank).label).toBe('Request advance / dispatch');
        expect(postIssueNext({ ...blank, advance: 'submitted' }).label).toBe('Complete advance request / payment');
        expect(postIssueNext({ ...blank, advance: 'pending_admin' })).toEqual({ label: 'Approve the advance', role: 'Administrator' });
        expect(postIssueNext({ ...blank, advance: 'paid' }).label).toBe('Record delivery and POD');
        expect(postIssueNext({ ...blank, delivery: 'delivered' }).label).toBe('Record or correct POD');
        expect(postIssueNext({ ...blank, pod: 'submitted' }).label).toBe('Review POD');
        expect(postIssueNext({ ...blank, advance: 'none' }).label).toBe('Record delivery and POD'); // Finance confirmed none is needed
        expect(postIssueNext({ ...blank, pod: 'accepted' }).label).toMatch(/confirm none is needed/); // billing would refuse it
        expect(postIssueNext({ ...blank, advance: 'paid', pod: 'accepted' }).label).toBe('Generate invoice');
        expect(postIssueNext({ ...blank, invoice: 'pending_approval' }).label).toBe('Review invoice');
        expect(postIssueNext({ ...blank, invoice: 'approved' }).label).toBe('Complete vendor settlement');
        expect(postIssueNext({ ...blank, invoice: 'approved', vendorPaid: true }).label).toBe('Review trip closure');
        expect(postIssueNext({ ...blank, delivery: 'failed', invoice: 'approved', vendorPaid: true }).label).toBe('Resolve delivery failure');
        expect(postIssueNext({ ...blank, delivery: 'delivered', deliveryException: true, pod: 'accepted' }).label).toBe('Resolve delivery exception');
        expect(postIssueNext({ ...blank, advance: 'none', pod: 'accepted', invoice: undefined }).label).toBe('Open billing');
        expect(postIssueNext({ ...blank, invoice: 'approved', vendorPaid: undefined }).label).toBe('Open vendor settlement');
    });
    it('queries existing handoffs for both detail and list', async () => {
        await inOrg(FIX.orgA, async (db) => {
            const admin = await loadActor(db, FIX.emp.asha);
            const detail = await getTrip(db, admin, FIX.trip.lrA);
            const list = await listTrips(db, admin, { q: FIX.hardLr.lrA });
            const row = list.rows.find((r) => r.id === FIX.trip.lrA);
            expect(row).toBeDefined();
            expect(row?.next).toEqual(detail.next);
            expect(detail.next.label).not.toBe('Open trip for advance, delivery and billing');
            const ops = await loadActor(db, FIX.emp.omar);
            const visible = (await db.query(`select a.status as advance, d.outcome as delivery, (d.exception_kind is not null and d.exception_cleared_by is null) as "deliveryException", p.status as pod from trips t left join advances a on a.trip_id=t.id left join deliveries d on d.trip_id=t.id left join pod_records p on p.trip_id=t.id where t.id=$1`, [FIX.trip.lrA])).rows[0];
            const limited = await getTrip(db, ops, FIX.trip.lrA);
            expect(limited.next).toEqual(postIssueNext(visible));
            const limitedList = await listTrips(db, ops, { q: FIX.hardLr.lrA });
            expect(limitedList.rows.find((r) => r.id === FIX.trip.lrA)?.next).toEqual(limited.next);
            const scoped = await loadActor(db, FIX.emp.rohan);
            expect((await listTrips(db, scoped, { q: FIX.hardLr.lrA })).rows).toHaveLength(0);
            await expect(getTrip(db, scoped, FIX.trip.lrA)).rejects.toThrow();

        });
    });
});
it('shows closure only after required financial handoffs', () => { expect(postIssueNext({ ...blank, pod: 'accepted', invoice: 'approved', vendorPaid: true, closed: true }).label).toBe('Trip closed'); expect(postIssueNext({ ...blank, advance: 'submitted', pod: 'accepted', invoice: 'approved', vendorPaid: true, closed: true }).label).toBe('Complete advance request / payment'); });
it('refuses premature or unauthorized closure', async () => { await inOrg(FIX.orgA, async (db) => { const fin = await loadActor(db, FIX.emp.finch); const ops = await loadActor(db, FIX.emp.omar); await expect(closeTrip(db, ops, FIX.trip.lrA)).rejects.toThrow(); await expect(closeTrip(db, fin, FIX.trip.lrA)).rejects.toThrow(); expect((await db.query("select 1 from trip_events where trip_id=$1 and kind='closed'", [FIX.trip.lrA])).rowCount).toBe(0); }); });