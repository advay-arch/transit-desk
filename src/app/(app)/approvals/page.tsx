import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { QUEUES, queueRows, type QueueKey } from '@/lib/reports';
import { istDate } from '@/lib/time';
import { run } from '@/lib/server';
import { clientsWithoutCurrentRate } from '@/lib/rates';
import { listRecords, WORK_FILTERS } from '@/lib/masters/service';
import { can, isAdmin, isLimited, type Ability } from '@/lib/access';
import { listTrips } from '@/lib/trips';
import { listAdvances, sheetScope } from '@/lib/advances';
import { overdueAlerts } from '@/lib/overdue';
import { archivePrompt } from '@/lib/archive';
import { HomeAlerts } from '@/components/HomeAlerts';
import { ApprovalsBoard, type Card } from '@/components/ApprovalsBoard';
import { listSettlements } from '@/lib/settlements';
import { approvalQueues } from '@/lib/approvals';
import { missingSetup } from '@/lib/setup';
import { SetupChecklist } from '@/components/SetupChecklist';

type Group = Card['group'];
/** A billing queue is shown only to someone who can act on it. */
const QUEUE_FOR: Partial<Record<QueueKey, Ability[]>> = { pod: ['pod.record', 'pod.review'], ready: ['invoice.create'], blocked: ['invoice.create'], approval: ['invoice.approve', 'invoice.create'], submission: ['invoice.submit'], clientdate: ['invoice.submit', 'invoice.duedate'] };

// Role-based Approvals dashboard. Every total links to the list it counts (same filter definition, same scope),
// and each card lists its first records so a record is one click away.
const NOBODY = '00000000-0000-0000-0000-000000000000'; // the Administrator's own work is theirs to approve too

export default async function Approvals({ searchParams }: { searchParams: Promise<{ queue?: string }> }) {
  const { queue } = await searchParams;
  if (queue) return <QueueList queue={queue} />;
  const d = await run(async (db, a) => {
    const setup = isAdmin(a) ? await missingSetup(db) : [];
    const items: Card[] = []; const add = (i: Omit<Card, 'group' | 'records'> & { group?: Group; records?: Card['records'] }) => items.push({ ...i, group: i.group ?? 'task', records: (i.records ?? []).slice(0, 3) });
    const masters = async (filter: string, href: string, group?: Group, anchor = '') => { const e = WORK_FILTERS[filter].entity; const r = await listRecords(db, a, e, { filter, limit: 3 });
      add({ label: WORK_FILTERS[filter].label, n: r.total, href, group, records: r.rows.map((x: any) => ({ href: `/masters/${e}/${x.id}${anchor}`, title: String(x.name ?? x.number ?? x.code ?? x.line_ref ?? 'Open record') })) }); };
    // Trip and advance queues: each total is the same scoped list the link opens. Reviewers see only what they can decide (forme); the Administrator can decide everything.
    const trips = async (label: string, qs: string, f: Parameters<typeof listTrips>[2]) => { const r = await listTrips(db, a, { ...f, limit: 3 });
      add({ label, n: r.total, href: `/trips?${qs}${f?.forMe ? '&forme=1' : ''}`, group: /awaiting/i.test(label) ? 'approval' : 'task', records: r.rows.map((t: any) => ({ href: `/trips/${t.id}${/awaiting/i.test(label) ? '#decide' : ''}`, title: t.lr_no ?? `Draft ${t.hard_lr_ref ?? 'requisition'}`, sub: `${t.client_name} · ${t.route_name}` })) }); };
    const forMe = !isAdmin(a);
    const advs = async (label: string, status: string) => { const r = await listAdvances(db, a, { status });
      add({ label, n: r.length, href: `/advances?status=${status}`, group: /awaiting|final acceptance/i.test(label) ? 'approval' : 'task', records: r.slice(0, 3).map((x: any) => ({ href: `/trips/${x.trip_id}?tab=advances`, title: x.lr_no ?? `Draft ${x.hard_lr_ref ?? 'requisition'}`, sub: x.vendor_name })) }); };
    if (can(a, 'trip.create')) { await trips('Your draft requisitions to complete', 'status=draft&mine=1', { status: 'draft', mine: true }); await trips('Your trips ready to submit for final review', 'status=trip_draft&mine=1', { status: 'trip_draft', mine: true }); }
    if (can(a, 'trip.review')) { await trips('Requisitions awaiting review', 'status=requisition_submitted', { status: 'requisition_submitted', forMe }); if (a.role !== 'operations_manager') await trips('Trips awaiting final review and LR issue', 'status=trip_submitted', { status: 'trip_submitted', forMe }); }
    if (can(a, 'trip.missing.head')) await trips('Missing trips awaiting you (Operations Head)', 'status=missing_head_review', { status: 'missing_head_review', forMe });
    if (can(a, 'trip.missing.final')) await trips('Missing trips awaiting Finance final approval', 'status=missing_finance_review', { status: 'missing_finance_review', forMe });
    if (can(a, 'advance.finance')) { await advs('Advances awaiting Finance review', 'finance_review'); await advs('Advances back with Finance for final acceptance', 'pending_finance'); }
    if (can(a, 'advance.manager')) await advs('Advances awaiting the Operations Manager', 'pending_manager');
    if (can(a, 'advance.admin')) await advs('Advances awaiting the Administrator', 'pending_admin');
    if (can(a, 'advance.prepare')) await advs('Approved advances ready for a sheet', 'approved');
    const sp1: unknown[] = [isAdmin(a) ? NOBODY : a.employeeId], sp2: unknown[] = [];
    if (can(a, 'advance.verify')) add({ label: 'Sheets awaiting a checker', n: Number((await db.query(`select count(*)::int n from advance_batches b where status='draft' and prepared_by <> $1 and ${sheetScope(a, sp1)}`, sp1)).rows[0].n), href: '/advances?sheet=checker', group: 'approval' });
    if (can(a, 'advance.utr')) add({ label: 'Verified sheets awaiting payment records', n: Number((await db.query(`select count(*)::int n from advance_batches b where status='verified' and ${sheetScope(a, sp2)}`, sp2)).rows[0].n), href: '/advances?sheet=payment' });
    if (can(a, 'report.counts')) for (const k of (['pod', 'ready', 'blocked', 'approval', 'submission', 'clientdate'] as QueueKey[]).filter((k) => QUEUE_FOR[k]!.some((x) => can(a, x)))) { const r = await queueRows(db, a, k, istDate(new Date()));
      add({ label: QUEUES[k].label, n: r.length, href: `/billing?view=${k}`, group: k === 'blocked' ? 'blocker' : k === 'approval' && can(a, 'invoice.approve') ? 'approval' : 'summary', records: r.filter((x) => x.href).slice(0, 3).map((x) => ({ href: x.href, title: x.ref, sub: x.client_name })) }); }
    if (can(a, 'vendor.placement.set')) {
      await masters('placement_pending', '/masters/vendor?filter=placement_pending', 'approval');
    }
    if (can(a, 'vendor.kyc.set')) await masters('kyc_open', '/masters/vendor?filter=kyc_open', 'approval', '#kyc');
    if ((can(a, 'vendor.write') || can(a, 'vendor.kyc.set')) && (await listRecords(db, a, 'vendor', { filter: 'kyc_rejected', limit: 1 })).total) await masters('kyc_rejected', '/masters/vendor?filter=kyc_rejected', undefined, '#kyc');
    if (can(a, 'diesel.review')) { const r = (await db.query(`select id, location, state, rate_date::text d from diesel_rates where review_status='pending' and submitted_by <> $1 order by submitted_at desc`, [isAdmin(a) ? NOBODY : a.employeeId])).rows;
      add({ label: 'Diesel rates awaiting your review', n: r.length, href: '/fuel?filter=awaiting_me', group: 'approval', records: r.slice(0, 3).map((x: any) => ({ href: '/fuel?filter=awaiting_me', title: `${x.location} ${x.d}`, sub: x.state })) }); }
    if (can(a, 'vehicle.view') && (can(a, 'vehicle.write') || can(a, 'work.assign'))) await masters('docs_expiring', '/masters/vehicle?filter=docs_expiring', 'summary');
    if (can(a, 'rate.approve')) await masters('rate_pending', '/masters/rate_line?filter=rate_pending', 'approval');
    if (can(a, 'import.approve')) { const r = (await db.query(`select id, filename from import_batches where requires_approval and status='previewed' and valid_rows > 0 and created_by <> $1 order by created_at desc`, [isAdmin(a) ? NOBODY : a.employeeId])).rows;
      add({ label: 'Invoicing uploads awaiting your approval', n: r.length, href: '/imports?filter=approval', group: 'approval', records: r.slice(0, 3).map((x: any) => ({ href: `/imports/${x.id}`, title: x.filename })) }); }
    // Everything else that waits for a decision (src/lib/approvals.ts). Empty to-do queues are left out.
    for (const q of await approvalQueues(db, a)) if (q.items.length || q.group === 'approval' || q.key === 'team-tasks') add({ label: q.label, n: q.items.length, group: q.group,
      href: q.key === 'team-tasks' ? '/admin/work-allocation#tasks' : q.key === 'team-edits' ? '/admin/work-allocation#edit-requests' : `/approvals?queue=${q.key}`, records: q.items });
    const today0 = istDate(new Date()); const alerts = await overdueAlerts(db, a, today0);
    if (alerts.sections.receipts) add({ label: 'Overdue client receipts', n: alerts.receipts.length, href: '/overdue', group: 'overdue', records: alerts.receipts.slice(0, 3).map((x) => ({ href: x.href, title: x.ref, sub: x.party })) });
    if (can(a, 'settlement.view') && !isLimited(a)) { const h = (await listSettlements(db, a, { asOf: today0, history: false })).filter((r) => r.hold_reason && r.payment_status !== 'paid');
      add({ label: 'Vendor settlements on hold', n: h.length, href: '/settlements?view=holds', group: 'hold', records: h.slice(0, 3).map((s: any) => ({ href: `/settlements/${s.id}`, title: s.settlement_no, sub: s.vendor_name })) }); }
    const noRate = can(a, 'rate.add') && can(a, 'client.view') ? await clientsWithoutCurrentRate(db, a) : [];
    const today = istDate(new Date());
    return { setup, items, noRate, alerts, archive: await archivePrompt(db, a, today) };
  });
  return (<><HomeAlerts alerts={d.alerts} archive={d.archive} />
        <PageHead title="Approvals" />
    <SetupChecklist items={d.setup} />
    <ApprovalsBoard items={d.items} />
    {d.noRate.length > 0 && <section className="norate" aria-labelledby="norate-h"><h3 id="norate-h">Clients without a current rate</h3><div>{d.noRate.map((c) => <Link key={c.id} href={`/clients/${c.id}/rates`} className="chipcard">{c.name}<span aria-hidden>Set rate →</span></Link>)}</div></section>}</>);
}

/** One queue in full: every record it counts, each with what to do and a link to the screen that holds the button. */
async function QueueList({ queue }: { queue: string }) {
  const q = await run(async (db, a) => (await approvalQueues(db, a)).find((x) => x.key === queue));
  return (<><p className="back"><Link href="/approvals">← Approvals</Link></p><PageHead title={q?.label ?? 'Approvals'} />
    {!q?.items.length ? <p className="empty" role="status"><strong>Nothing is waiting here.</strong></p> : <div className="card"><table className="stacked cardrows"><thead><tr><th>Record</th><th>Details</th><th>What to do</th><th></th></tr></thead><tbody>
      {q.items.map((i, n) => <tr key={`${i.href}${n}`}><td data-label="Record">{i.title}</td><td data-label="Details">{i.sub ?? '—'}</td><td data-label="What to do">{i.todo}</td><td data-label="Open"><Link className="btn sm" href={i.href} aria-label={`Open ${i.title}`}>Open</Link></td></tr>)}</tbody></table></div>}</>);
}
