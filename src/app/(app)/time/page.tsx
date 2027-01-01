import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { calendarEvents, calendarMonth } from '@/lib/calendar';
import { addDays } from '@/lib/delivery';
import { istDate } from '@/lib/time';
import { PageHead } from '@/components/ui';
import { Icon } from '@/components/Icons';
import { TimeBoard } from '@/components/TimeBoard';
import { can, isAdmin, type Ability } from '@/lib/access';
import { listTrips } from '@/lib/trips';
import { listAdvances } from '@/lib/advances';
import { queueRows, type QueueKey } from '@/lib/reports';
import { overdueAlerts } from '@/lib/overdue';
import { listSettlements } from '@/lib/settlements';
import { listBankBatches } from '@/lib/bank';
import { archivePrompt } from '@/lib/archive';
import { HomeAlerts } from '@/components/HomeAlerts';

const shift = (m: string, n: number) => { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); };

export default async function TimeDashboard({ searchParams }: { searchParams: Promise<{ month?: string; view?: string }> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? '') ? sp.month! : today.slice(0, 7);
  const view = sp.view === 'grid' || sp.view === 'agenda' ? sp.view : 'auto';
  const d = await runOrDenied(async (db, a) => { const al = await overdueAlerts(db, a, today); return ({ hide: [...(can(a, 'report.money') ? [] : ['client_due']), ...(can(a, 'settlement.view') ? [] : ['vendor_due'])], ...(await calendarMonth(db, a, month, today)), near: await calendarEvents(db, a, addDays(today, -90), addDays(today, 7), today),
    // The same scoped counts as the lists they open, in the order the work moves.
    archive: await archivePrompt(db, a, today),
    alerts: al,
    flow: await (async () => {
      // Each role sees only the steps it can act on, counting only what is waiting for this person.
      const f: { label: string; href: string; n: number | null }[] = []; const may = (...x: Ability[]) => x.some((k) => can(a, k));
      const trips = async (label: string, qs: string, filter: Parameters<typeof listTrips>[2]) => f.push({ label, href: `/trips?${qs}`, n: (await listTrips(db, a, { ...filter, limit: 1 })).total });
      const q = async (k: QueueKey, label: string) => f.push({ label, href: `/billing?view=${k}`, n: (await queueRows(db, a, k, today)).length });
      if (may('trip.create') && !isAdmin(a)) { await trips('Your requisitions to finish', 'stage=requisition_open&mine=1', { stage: 'requisition_open', mine: true }); await trips('Your trips to submit', 'status=trip_draft&mine=1', { status: 'trip_draft', mine: true }); }
      if (may('trip.review')) { await trips('Requisitions to review', 'status=requisition_submitted&forme=1', { status: 'requisition_submitted', forMe: true }); if (a.role !== 'operations_manager') await trips('Trips to approve and issue LR', 'status=trip_submitted&forme=1', { status: 'trip_submitted', forMe: true }); } // the second approval is the Head's
      if (may('trip.missing.head')) await trips('Missing trips to approve', 'status=missing_head_review&forme=1', { status: 'missing_head_review', forMe: true });
      if (may('trip.missing.final')) await trips('Missing trips for final approval', 'status=missing_finance_review&forme=1', { status: 'missing_finance_review', forMe: true });
      const steps = ([['advance.finance', ['finance_review', 'pending_finance']], ['advance.manager', ['pending_manager']], ['advance.admin', ['pending_admin']]] as [Ability, string[]][]).filter(([k]) => can(a, k)).flatMap(([, s]) => s);
      if (steps.length) { let n = 0, first = ''; for (const s of steps) { const k = (await listAdvances(db, a, { status: s })).length; n += k; if (k && !first) first = s; } f.push({ label: 'Advances to decide', href: `/advances?status=${first || steps[0]}`, n }); }
      if (can(a, 'report.counts')) { if (may('pod.record', 'pod.review')) await q('pod', 'Waiting for POD'); if (may('invoice.create')) { await q('ready', 'Ready to invoice'); await q('blocked', 'Blocked from invoicing'); } if (may('invoice.approve')) await q('approval', 'Invoices to approve'); }
      if (may('settlement.approve', 'settlement.pay', 'settlement.prepare') && can(a, 'settlement.view')) f.push({ label: 'Vendor F&F to approve or pay', href: '/settlements', n: (await listSettlements(db, a)).filter((r) => r.status === 'prepared' || (r.status === 'approved' && r.payment_status !== 'paid')).length });
      if (may('bank.prepare', 'bank.approve', 'bank.download') && can(a, 'bank.view')) f.push({ label: 'Bank batches to finish', href: '/bank', n: (await listBankBatches(db, a)).filter((b: { status: string }) => b.status === 'prepared' || b.status === 'approved').length });
      if (al.sections.receipts && may('receipt.record', 'followup.write')) f.push({ label: 'Overdue receipts', href: '/overdue', n: al.receipts.length });
      return f;
    })() }); });
  if (!d) return <Denied />;
  const title = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const q = (m: string, v = sp.view) => `/time?month=${m}${v ? `&view=${v}` : ''}`;
  return (<>
    <HomeAlerts alerts={d.alerts} archive={d.archive} />
    <PageHead title="Dashboard" />
    {d.flow.length > 0 && <section aria-labelledby="flow-h" className="flow"><h3 id="flow-h" className="sectionhead">Where work stands</h3>
      <ol>{d.flow.map((x) => <li key={x.label} className={x.n ? 'todo' : 'done'}><Link href={x.href}>{x.n ? <strong>{x.n}</strong> : <><Icon name="check" /><span className="sr-only">0</span></>}<span>{x.label}</span></Link></li>)}</ol></section>}
    <TimeBoard key={month} hide={d.hide} month={month} today={today} view={view} events={d.events} near={d.near}>
      <div className="toolbar timebar" role="navigation" aria-label="Month and view"><div className="seg"><Link href={q(shift(month, -1))} aria-label="Previous month">←</Link><strong aria-live="polite">{title}</strong><Link href={q(shift(month, 1))} aria-label="Next month">→</Link></div><Link className="btn secondary" href={q(today.slice(0, 7))}>Today</Link>
        <div className="seg views" aria-label="View">{[['auto', 'Automatic'], ['grid', 'Month'], ['agenda', 'Agenda']].map(([k, l]) => <Link key={k} href={q(month, k === 'auto' ? undefined : k)} aria-current={view === k ? 'page' : undefined}>{l}</Link>)}</div></div>
    </TimeBoard>
    {!!d.missingDate?.count && <div className="next" role="status"><strong>{d.missingDate.count}</strong> sent invoice{d.missingDate.count === 1 ? '' : 's'} with no client-booked date. They have no due date, so they are not on the calendar. <Link href={d.missingDate.href}>Open the missing-date queue →</Link></div>}
  </>);
}
