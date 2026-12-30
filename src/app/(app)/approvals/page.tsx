import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { QUEUES, queueRows, type QueueKey } from '@/lib/reports';
import { istDate } from '@/lib/time';
import { run } from '@/lib/server';
import { clientsWithoutCurrentRate } from '@/lib/rates';
import { listRecords, WORK_FILTERS } from '@/lib/masters/service';
import { can, isAdmin, isLimited } from '@/lib/access';
import { listTrips } from '@/lib/trips';
import { listAdvances } from '@/lib/advances';
import { overdueAlerts } from '@/lib/overdue';
import { archivePrompt } from '@/lib/archive';
import { HomeAlerts } from '@/components/HomeAlerts';
import { ApprovalsBoard, type Card } from '@/components/ApprovalsBoard';
import { listSettlements } from '@/lib/settlements';

type Group = Card['group'];

// Role-based Approvals dashboard. Every total links to the list it counts (same filter definition, same scope),
// and each card lists its first records so a record is one click away.
const NOBODY = '00000000-0000-0000-0000-000000000000'; // the Administrator's own work is theirs to approve too

export default async function Approvals() {
  const d = await run(async (db, a) => {
    const items: Card[] = []; const add = (i: Omit<Card, 'group' | 'records'> & { group?: Group; records?: Card['records'] }) => items.push({ ...i, group: i.group ?? 'task', records: (i.records ?? []).slice(0, 3) });
    const masters = async (filter: string, href: string, group?: Group) => { const e = WORK_FILTERS[filter].entity; const r = await listRecords(db, a, e, { filter, limit: 3 });
      add({ label: WORK_FILTERS[filter].label, n: r.total, href, group, records: r.rows.map((x: any) => ({ href: `/masters/${e}/${x.id}`, title: String(x.name ?? x.number ?? x.code ?? 'Open record') })) }); };
    // Trip and advance queues: each total is the same scoped list the link opens.
    const trips = async (label: string, qs: string, f: Parameters<typeof listTrips>[2]) => { const r = await listTrips(db, a, { ...f, limit: 3 });
      add({ label, n: r.total, href: `/trips?${qs}`, group: /awaiting/i.test(label) ? 'approval' : 'task', records: r.rows.map((t: any) => ({ href: `/trips/${t.id}`, title: t.lr_no ?? `Draft ${t.hard_lr_ref}`, sub: `${t.client_name} · ${t.route_name}` })) }); };
    const advs = async (label: string, status: string) => { const r = await listAdvances(db, a, { status });
      add({ label, n: r.length, href: `/advances?status=${status}`, group: /awaiting|final acceptance/i.test(label) ? 'approval' : 'task', records: r.slice(0, 3).map((x: any) => ({ href: `/trips/${x.trip_id}?tab=advances`, title: x.lr_no ?? `Draft ${x.hard_lr_ref}`, sub: x.vendor_name })) }); };
    if (can(a, 'trip.create')) { await trips('Your requisitions to complete or fix', 'stage=requisition&mine=1', { stage: 'requisition', mine: true }); await trips('Your trips ready to submit for final review', 'status=trip_draft&mine=1', { status: 'trip_draft', mine: true }); }
    if (can(a, 'trip.review')) { await trips('Requisitions awaiting review', 'status=requisition_submitted', { status: 'requisition_submitted' }); await trips('Trips awaiting final review and LR issue', 'status=trip_submitted', { status: 'trip_submitted' }); }
    if (can(a, 'trip.missing.head')) await trips('Missing trips awaiting you (Operations Head)', 'status=missing_head_review', { status: 'missing_head_review' });
    if (can(a, 'trip.missing.final')) await trips('Missing trips awaiting Finance final approval', 'status=missing_finance_review', { status: 'missing_finance_review' });
    if (can(a, 'advance.finance')) { await advs('Advances awaiting Finance review', 'finance_review'); await advs('Advances back with Finance for final acceptance', 'pending_finance'); }
    if (can(a, 'advance.manager')) await advs('Advances awaiting the Operations Manager', 'pending_manager');
    if (can(a, 'advance.admin')) await advs('Advances awaiting the Administrator', 'pending_admin');
    if (can(a, 'advance.prepare')) await advs('Approved advances ready for a sheet', 'approved');
    if (can(a, 'advance.verify')) add({ label: 'Sheets awaiting a checker', n: Number((await db.query(`select count(*)::int n from advance_batches where status='draft' and prepared_by <> $1`, [isAdmin(a) ? NOBODY : a.employeeId])).rows[0].n), href: '/advances?sheet=checker', group: 'approval' });
    if (can(a, 'advance.utr')) add({ label: 'Verified sheets awaiting payment records', n: Number((await db.query(`select count(*)::int n from advance_batches where status='verified'`)).rows[0].n), href: '/advances?sheet=payment' });
    if (can(a, 'report.counts')) for (const k of ['pod', 'ready', 'blocked', 'approval', 'submission', 'clientdate'] as QueueKey[]) { const r = await queueRows(db, a, k, istDate(new Date()));
      add({ label: QUEUES[k].label, n: r.length, href: `/billing?view=${k}`, group: k === 'blocked' ? 'blocker' : k === 'approval' ? 'approval' : 'summary', records: r.filter((x) => x.href).slice(0, 3).map((x) => ({ href: x.href, title: x.ref, sub: x.client_name })) }); }
    const mine = Number((await db.query(`select count(*)::int n from work_allocations where status='open' and (assignee_id=$1 or approver_id=$1)`, [isAdmin(a) ? NOBODY : a.employeeId])).rows[0].n);
    add({ label: 'Work assigned to you or awaiting your approval', n: mine, href: '/admin/work-allocation' });
    if (can(a, 'vendor.placement.set')) {
      await masters('placement_pending', '/masters/vendor?filter=placement_pending');
    }
    if (can(a, 'vendor.kyc.set')) await masters('kyc_open', '/masters/vendor?filter=kyc_open');
    if (can(a, 'diesel.review')) add({ label: 'Diesel rates awaiting your review', n: Number((await db.query(`select count(*)::int n from diesel_rates where review_status='pending' and submitted_by <> $1`, [isAdmin(a) ? NOBODY : a.employeeId])).rows[0].n), href: '/fuel?filter=awaiting_me', group: 'approval' });
    if (can(a, 'vehicle.write') || can(a, 'work.assign')) await masters('docs_expiring', '/masters/vehicle?filter=docs_expiring', 'summary');
    if (can(a, 'rate.approve')) add({ label: 'Rate lines awaiting approval', n: Number((await db.query(`select count(*)::int n from rate_lines where approval_status='pending' and status='active' and created_by <> $1 and coalesce(updated_by, created_by) <> $1`, [isAdmin(a) ? NOBODY : a.employeeId])).rows[0].n), href: '/masters/rate_line?filter=rate_pending', group: 'approval' });
    if (can(a, 'import.approve')) add({ label: 'Invoicing uploads awaiting your approval', n: Number((await db.query(`select count(*)::int n from import_batches where requires_approval and status='previewed' and error_rows=0 and created_by <> $1`, [isAdmin(a) ? NOBODY : a.employeeId])).rows[0].n), href: '/imports', group: 'approval' });
    if (can(a, 'editrequest.decide')) add({ label: 'Edit requests awaiting a decision', n: Number((await db.query(`select count(*)::int n from edit_requests where decision='pending' and requested_by <> $1`, [isAdmin(a) ? NOBODY : a.employeeId])).rows[0].n), href: '/admin/work-allocation', group: 'approval' });
    if (can(a, 'correction.decide')) { const r = (await db.query(`select c.trip_id, c.target, t.lr_no from corrections c join trips t on t.id=c.trip_id where c.status='pending' and c.requested_by <> $1 order by c.created_at`, [isAdmin(a) ? NOBODY : a.employeeId])).rows;
      const to = (x: any) => `/trips/${x.trip_id}?tab=dispatch`;
      add({ label: 'Delivery and POD corrections awaiting you', n: r.length, href: r[0] ? to(r[0]) : '/trips', group: 'approval', records: r.slice(0, 3).map((x: any) => ({ href: to(x), title: x.lr_no, sub: x.target === 'pod' ? 'POD' : 'Delivery' })) }); }
    const today0 = istDate(new Date()); const alerts = await overdueAlerts(db, a, today0);
    if (alerts.sections.receipts) add({ label: 'Overdue client receipts', n: alerts.receipts.length, href: '/overdue', group: 'overdue', records: alerts.receipts.slice(0, 3).map((x) => ({ href: x.href, title: x.ref, sub: x.party })) });
    if (can(a, 'settlement.view') && !isLimited(a)) { const h = (await listSettlements(db, a, { asOf: today0, history: false })).filter((r) => r.hold_reason && r.payment_status !== 'paid');
      add({ label: 'Vendor settlements on hold', n: h.length, href: '/settlements?view=holds', group: 'hold', records: h.slice(0, 3).map((s: any) => ({ href: `/settlements/${s.id}`, title: s.settlement_no, sub: s.vendor_name })) }); }
    const noRate = can(a, 'rate.add') ? await clientsWithoutCurrentRate(db, a) : [];
    const today = istDate(new Date());
    return { items, noRate, alerts, archive: await archivePrompt(db, a, today) };
  });
  return (<><HomeAlerts alerts={d.alerts} archive={d.archive} />
        <PageHead title="Approvals" />
    <ApprovalsBoard items={d.items} />
    {d.noRate.length > 0 && <section className="norate" aria-labelledby="norate-h"><h3 id="norate-h">Clients without a current rate</h3><div>{d.noRate.map((c) => <Link key={c.id} href={`/clients/${c.id}/rates`} className="chipcard">{c.name}<span aria-hidden>Set rate →</span></Link>)}</div></section>}</>);
}
