import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { QUEUES, queueRows, type QueueKey } from '@/lib/reports';
import { istDate } from '@/lib/time';
import { run } from '@/lib/server';
import { clientsWithoutCurrentRate } from '@/lib/rates';
import { listRecords, WORK_FILTERS } from '@/lib/masters/service';
import { can, ROLE_LABEL } from '@/lib/access';
import { listTrips } from '@/lib/trips';
import { listAdvances } from '@/lib/advances';
import { overdueAlerts } from '@/lib/overdue';
import { archivePrompt } from '@/lib/archive';
import { OverduePopup } from '@/components/OverduePopup';
import { Carousel } from '@/components/Carousel';
import { listSettlements } from '@/lib/settlements';

type Group = 'approval' | 'blocker' | 'overdue' | 'hold' | 'task' | 'summary';
interface Item { label: string; n: number; href: string; hint?: string; group: Group }

// Short, role-based Work view. Every total links to the list it counts (same filter definition, same scope).
export default async function Work() {
  const d = await run(async (db, a) => {
    const items: Item[] = []; const add = (i: Omit<Item, 'group'> & { group?: Group }) => items.push({ ...i, group: i.group ?? 'task' });
    const count = async (filter: string) => (await listRecords(db, a, WORK_FILTERS[filter].entity, { filter, limit: 1 })).total;
    // Trip and advance queues: each total is the same scoped list the link opens.
    const trips = async (label: string, qs: string, f: Parameters<typeof listTrips>[2]) => add({ label, n: (await listTrips(db, a, f)).total, href: `/trips?${qs}`, group: /awaiting/i.test(label) ? 'approval' : 'task' });
    const advs = async (label: string, status: string) => add({ label, n: (await listAdvances(db, a, { status })).length, href: `/advances?status=${status}`, group: /awaiting|final acceptance/i.test(label) ? 'approval' : 'task' });
    if (can(a, 'trip.create')) { await trips('Your requisitions to complete or fix', 'stage=requisition&mine=1', { stage: 'requisition', mine: true }); await trips('Your trips ready to submit for final review', 'status=trip_draft&mine=1', { status: 'trip_draft', mine: true }); }
    if (can(a, 'trip.review')) { await trips('Requisitions awaiting review', 'status=requisition_submitted', { status: 'requisition_submitted' }); await trips('Trips awaiting final review and LR issue', 'status=trip_submitted', { status: 'trip_submitted' }); }
    if (can(a, 'trip.missing.head')) await trips('Missing trips awaiting you (Operations Head)', 'status=missing_head_review', { status: 'missing_head_review' });
    if (can(a, 'trip.missing.final')) await trips('Missing trips awaiting Finance final approval', 'status=missing_finance_review', { status: 'missing_finance_review' });
    if (can(a, 'advance.finance')) { await advs('Advances awaiting Finance review', 'finance_review'); await advs('Advances back with Finance for final acceptance', 'pending_finance'); }
    if (can(a, 'advance.manager')) await advs('Advances awaiting the Operations Manager', 'pending_manager');
    if (can(a, 'advance.admin')) await advs('Advances awaiting the Administrator', 'pending_admin');
    if (can(a, 'advance.prepare')) await advs('Approved advances ready for a sheet', 'approved');
    if (can(a, 'advance.verify')) add({ label: 'Sheets awaiting a checker', n: Number((await db.query(`select count(*)::int n from advance_batches where status='draft' and prepared_by <> $1`, [a.employeeId])).rows[0].n), href: '/advances?sheet=checker', group: 'approval' });
    if (can(a, 'advance.utr')) add({ label: 'Verified sheets awaiting payment records', n: Number((await db.query(`select count(*)::int n from advance_batches where status='verified'`)).rows[0].n), href: '/advances?sheet=payment' });
    if (can(a, 'report.counts')) for (const k of ['pod', 'ready', 'blocked', 'approval', 'submission', 'clientdate'] as QueueKey[]) add({ label: QUEUES[k].label, n: (await queueRows(db, a, k, istDate(new Date()))).length, href: `/billing?view=${k}`, group: k === 'blocked' ? 'blocker' : k === 'approval' ? 'approval' : 'summary' });
    const mine = Number((await db.query(`select count(*)::int n from work_allocations where status='open' and (assignee_id=$1 or approver_id=$1)`, [a.employeeId])).rows[0].n);
    add({ label: 'Work assigned to you or awaiting your approval', n: mine, href: '/admin/work-allocation' });
    if (can(a, 'vendor.placement.set')) {
      add({ label: WORK_FILTERS.placement_pending.label, n: await count('placement_pending'), href: '/masters/vendor?filter=placement_pending' });
    }
    if (can(a, 'vendor.kyc.set')) add({ label: WORK_FILTERS.kyc_open.label, n: await count('kyc_open'), href: '/masters/vendor?filter=kyc_open' });
    if (can(a, 'diesel.review')) add({ label: 'Diesel rates awaiting your review', n: Number((await db.query(`select count(*)::int n from diesel_rates where review_status='pending' and submitted_by <> $1`, [a.employeeId])).rows[0].n), href: '/fuel?filter=awaiting_me', group: 'approval' });
    if (can(a, 'vehicle.write') || can(a, 'work.assign')) add({ label: WORK_FILTERS.docs_expiring.label, n: await count('docs_expiring'), href: '/masters/vehicle?filter=docs_expiring', group: 'summary' });
    if (can(a, 'rate.approve')) add({ label: 'Rate lines awaiting approval', n: Number((await db.query(`select count(*)::int n from rate_lines where approval_status='pending' and status='active' and created_by <> $1 and coalesce(updated_by, created_by) <> $1`, [a.employeeId])).rows[0].n), href: '/masters/rate_line?filter=rate_pending', group: 'approval' });
    if (can(a, 'import.approve')) add({ label: 'Invoicing uploads awaiting your approval', n: Number((await db.query(`select count(*)::int n from import_batches where requires_approval and status='previewed' and error_rows=0 and created_by <> $1`, [a.employeeId])).rows[0].n), href: '/imports', group: 'approval' });
    if (can(a, 'editrequest.decide')) add({ label: 'Edit requests awaiting a decision', n: Number((await db.query(`select count(*)::int n from edit_requests where decision='pending' and requested_by <> $1`, [a.employeeId])).rows[0].n), href: '/admin/work-allocation', group: 'approval' });
    const today0 = istDate(new Date()); const alerts = await overdueAlerts(db, a, today0);
    if (alerts.sections.receipts) add({ label: 'Overdue client receipts', n: alerts.receipts.length, href: '/overdue', group: 'overdue' });
    if (can(a, 'settlement.view') && !a.assignedClientIds.length && a.role !== 'operations_manager') add({ label: 'Vendor settlements on hold', n: (await listSettlements(db, a, { asOf: today0, history: false })).filter((r) => r.hold_reason && r.payment_status !== 'paid').length, href: '/settlements?view=holds', group: 'hold' });
    const noRate = can(a, 'rate.write') ? await clientsWithoutCurrentRate(db, a) : [];
    const today = istDate(new Date());
    return { items, noRate, role: ROLE_LABEL[a.role], alerts, archive: await archivePrompt(db, a, today) };
  });
  return (<>{(d.alerts.sections.receipts || d.alerts.sections.payables) && <OverduePopup data={d.alerts} />}
    {d.archive.map((p) => <div key={p.fy} role="status" className="card" style={{ borderColor: '#b54708' }}><strong>Archive {p.fy} before 1 April ({p.days_left >= 0 ? `${p.days_left} day(s) left` : `${-p.days_left} day(s) overdue`}).</strong> {p.next}. <Link href="/archive">Open the archive workflow →</Link></div>)}
    <PageHead title="Work" desc={`Your queue as ${d.role}. Blockers, overdue items, holds and approvals come first; each card opens the exact list it counts.`} />
    {(() => { const urgent = (i: Item) => i.group !== 'summary'; const open = d.items.filter((i) => i.n > 0 && urgent(i)); const sums = d.items.filter((i) => i.group === 'summary'); const quiet = d.items.filter((i) => i.n === 0 && urgent(i));
      const card = (i: Item) => <Link href={i.href} className={`workcard ${i.group}`}><strong>{i.n}</strong><span>{i.label}</span><span className="go" aria-hidden>Open →</span></Link>;
      const order: Group[] = ['blocker', 'overdue', 'hold', 'approval', 'task']; const sorted = [...open].sort((x, y) => order.indexOf(x.group) - order.indexOf(y.group));
      return (<>
        <h3 id="next">Needs your action</h3>
        {sorted.length > 0 ? <ul className="workcards" aria-labelledby="next">{sorted.map((i) => <li key={i.label}>{card(i)}</li>)}</ul>
          : <div className="card" role="status"><strong>You are all caught up.</strong> <span className="muted">Nothing is waiting on you right now.</span></div>}
        {quiet.length > 0 && <details className="later"><summary>Nothing waiting in {quiet.length} other queue{quiet.length === 1 ? '' : 's'}</summary><ul className="plainlist">{quiet.map((i) => <li key={i.label}><Link href={i.href}>{i.label}</Link> <span className="badge good">0</span></li>)}</ul></details>}
        {sums.length > 0 && <><h3 id="sums">Summaries</h3><Carousel label="Summaries">{sums.map((i) => <li key={i.label}>{card(i)}</li>)}</Carousel></>}
      </>); })()}
    {d.noRate.length > 0 && <div className="card"><h3 style={{ marginTop: 0 }}>Clients without a current rate</h3>{d.noRate.map((c) => <Link key={c.id} href={`/clients/${c.id}/rates`} style={{ marginRight: 12 }}>{c.name}</Link>)}</div>}
    <p><Link href="/masters">Masters — setup order →</Link></p></>);
}
