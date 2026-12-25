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

interface Item { label: string; n: number; href: string; hint?: string }

// Short, role-based Work view. Every total links to the list it counts (same filter definition, same scope).
export default async function Work() {
  const d = await run(async (db, a) => {
    const items: Item[] = [];
    const count = async (filter: string) => (await listRecords(db, a, WORK_FILTERS[filter].entity, { filter, limit: 1 })).total;
    // Trip and advance queues: each total is the same scoped list the link opens.
    const trips = async (label: string, qs: string, f: Parameters<typeof listTrips>[2]) => items.push({ label, n: (await listTrips(db, a, f)).total, href: `/trips?${qs}` });
    const advs = async (label: string, status: string) => items.push({ label, n: (await listAdvances(db, a, { status })).length, href: `/advances?status=${status}` });
    if (can(a, 'trip.create')) { await trips('Your requisitions to complete or fix', 'stage=requisition&mine=1', { stage: 'requisition', mine: true }); await trips('Your trips ready to submit for final review', 'status=trip_draft&mine=1', { status: 'trip_draft', mine: true }); }
    if (can(a, 'trip.review')) { await trips('Requisitions awaiting review', 'status=requisition_submitted', { status: 'requisition_submitted' }); await trips('Trips awaiting final review and LR issue', 'status=trip_submitted', { status: 'trip_submitted' }); }
    if (can(a, 'trip.missing.head')) await trips('Missing trips awaiting you (Operations Head)', 'status=missing_head_review', { status: 'missing_head_review' });
    if (can(a, 'trip.missing.final')) await trips('Missing trips awaiting Finance final approval', 'status=missing_finance_review', { status: 'missing_finance_review' });
    if (can(a, 'advance.finance')) { await advs('Advances awaiting Finance review', 'finance_review'); await advs('Advances back with Finance for final acceptance', 'pending_finance'); }
    if (can(a, 'advance.manager')) await advs('Advances awaiting the Operations Manager', 'pending_manager');
    if (can(a, 'advance.admin')) await advs('Advances awaiting the Administrator', 'pending_admin');
    if (can(a, 'advance.prepare')) await advs('Approved advances ready for a sheet', 'approved');
    if (can(a, 'advance.verify')) items.push({ label: 'Sheets awaiting a checker', n: Number((await db.query(`select count(*)::int n from advance_batches where status='draft' and prepared_by <> $1`, [a.employeeId])).rows[0].n), href: '/advances?sheet=checker' });
    if (can(a, 'advance.utr')) items.push({ label: 'Verified sheets awaiting payment records', n: Number((await db.query(`select count(*)::int n from advance_batches where status='verified'`)).rows[0].n), href: '/advances?sheet=payment' });
    if (can(a, 'report.counts')) for (const k of ['pod', 'ready', 'approval', 'submission'] as QueueKey[]) items.push({ label: QUEUES[k].label, n: (await queueRows(db, a, k, istDate(new Date()))).length, href: `/billing?view=${k}` });
    const mine = Number((await db.query(`select count(*)::int n from work_allocations where status='open' and (assignee_id=$1 or approver_id=$1)`, [a.employeeId])).rows[0].n);
    items.push({ label: 'Work assigned to you or awaiting your approval', n: mine, href: '/admin/work-allocation' });
    if (can(a, 'vendor.placement.set')) {
      items.push({ label: WORK_FILTERS.placement_pending.label, n: await count('placement_pending'), href: '/masters/vendor?filter=placement_pending' });
    }
    if (can(a, 'vendor.kyc.set')) items.push({ label: WORK_FILTERS.kyc_open.label, n: await count('kyc_open'), href: '/masters/vendor?filter=kyc_open' });
    if (can(a, 'diesel.review')) items.push({ label: 'Diesel rates awaiting your review', n: Number((await db.query(`select count(*)::int n from diesel_rates where review_status='pending' and submitted_by <> $1`, [a.employeeId])).rows[0].n), href: '/fuel' });
    if (can(a, 'vehicle.write') || can(a, 'work.assign')) items.push({ label: WORK_FILTERS.docs_expiring.label, n: await count('docs_expiring'), href: '/masters/vehicle?filter=docs_expiring' });
    if (can(a, 'rate.approve')) items.push({ label: 'Rate lines awaiting approval', n: Number((await db.query(`select count(*)::int n from rate_lines where approval_status='pending' and status='active' and created_by <> $1 and coalesce(updated_by, created_by) <> $1`, [a.employeeId])).rows[0].n), href: '/masters/rate_line?filter=rate_pending' });
    if (can(a, 'import.approve')) items.push({ label: 'Invoicing uploads awaiting your approval', n: Number((await db.query(`select count(*)::int n from import_batches where requires_approval and status='previewed' and error_rows=0 and created_by <> $1`, [a.employeeId])).rows[0].n), href: '/imports' });
    if (can(a, 'editrequest.decide')) items.push({ label: 'Edit requests awaiting a decision', n: Number((await db.query(`select count(*)::int n from edit_requests where decision='pending' and requested_by <> $1`, [a.employeeId])).rows[0].n), href: '/admin/work-allocation' });
    const noRate = can(a, 'rate.write') ? await clientsWithoutCurrentRate(db, a) : [];
    const today = istDate(new Date());
    return { items, noRate, role: ROLE_LABEL[a.role], alerts: await overdueAlerts(db, a, today), archive: await archivePrompt(db, a, today) };
  });
  return (<>{(d.alerts.sections.receipts || d.alerts.sections.payables) && <OverduePopup data={d.alerts} />}
    {d.archive.map((p) => <div key={p.fy} role="status" className="card" style={{ borderColor: '#b54708' }}><strong>Archive {p.fy} before 1 April ({p.days_left >= 0 ? `${p.days_left} day(s) left` : `${-p.days_left} day(s) overdue`}).</strong> {p.next}. <Link href="/archive">Open the archive workflow →</Link></div>)}
    <PageHead title="Work" desc={`Your queue as ${d.role}. Totals open the list they count.`} />
    <div className="card"><table><tbody>{d.items.map((i) => <tr key={i.label} className={i.n === 0 ? 'zero' : undefined}><td><Link href={i.href}>{i.label}</Link></td><td>{i.n === 0 ? <span className="badge good">0</span> : <span className="badge warn">{i.n}</span>}</td></tr>)}</tbody></table></div>
    {d.noRate.length > 0 && <div className="card"><h3 style={{ marginTop: 0 }}>Clients without a current rate</h3>{d.noRate.map((c) => <Link key={c.id} href={`/clients/${c.id}/rates`} style={{ marginRight: 12 }}>{c.name}</Link>)}</div>}
    <p><Link href="/masters">Masters — setup order →</Link></p>
    <p className="muted">Billing, collections and settlement queues arrive in later phases.</p></>);
}
