import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { requireAbility } from '@/lib/access';
import { listRecords } from '@/lib/masters/service';
import { formatIst } from '@/lib/time';
import { PageHead, Panel, Pill } from '@/components/ui';

// Setup steps in load order. A step is done when it has at least one record (or, for the last two, once saved in Settings).
const SETUP: { label: string; sql: string; list: string; add?: string}[] = [
  { label: 'Staff', sql: `select greatest(count(*)-1,0) n from employees`, list: '/admin/access', add: '/admin/access/new' },
  { label: 'Clients', sql: `select count(*) n from clients where status='active'`, list: '/masters/client', add: '/masters/client/new' },
  { label: 'Places', sql: `select count(*) n from places where status='active'`, list: '/masters/place', add: '/masters/place/new' },
  { label: 'Vendors', sql: `select count(*) n from vendors where status='active'`, list: '/masters/vendor', add: '/masters/vendor/new' },
  { label: 'Drivers', sql: `select count(*) n from drivers where status='active'`, list: '/masters/driver', add: '/masters/driver/new' },
  { label: 'Vehicles', sql: `select count(*) n from vehicles where status='active'`, list: '/masters/vehicle', add: '/masters/vehicle/new' },
  { label: 'Petrol pumps', sql: `select count(*) n from petrol_pumps where status='active'`, list: '/masters/petrol_pump', add: '/masters/petrol_pump/new' },
  { label: 'Approved rates', sql: `select count(*) n from rate_lines where approval_status='approved' and status='active'`, list: '/masters/rate_line', add: '/masters/rate_line/new' },
  { label: 'Company details', sql: `select count(*) n from workflow_setting_revisions where setting_group='letterhead'`, list: '/admin/settings?tab=billing' },
  { label: 'Invoice numbers', sql: `select count(*) n from workflow_setting_revisions where setting_group='billing'`, list: '/admin/settings?tab=billing' },
];

const WHAT: Record<string, string> = { employee: 'Person', workflow_settings: 'Settings', import_batch: 'Import', rate_line: 'Rate', diesel_rate: 'Diesel price' };
const words = (x: string) => WHAT[x] ?? (x.charAt(0).toUpperCase() + x.slice(1)).replace(/_/g, ' ');

export default async function AdminOverview() {
  const d = await runOrDenied(async (db, a) => {
    requireAbility(a, 'employee.manage');
    const n = async (sql: string, p: unknown[] = []) => Number((await db.query(sql, p)).rows[0].n);
    const setup = []; for (const x of SETUP) setup.push({ ...x, n: await n(x.sql) });
    const list = async (entity: string, filter: string) => (await listRecords(db, a, entity, { filter, limit: 1 })).total; // the same predicate the list page uses
    const people = {
      active: await n(`select count(*) n from employees e join lateral (select status from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) x on true where x.status='active'`),
      scheduled: await n(`select count(distinct employee_id) n from employee_access_revisions where effective_from > clock_timestamp()`),
      help: await n(`select count(*) n from notifications where recipient_id=$1 and kind='help_request' and read_at is null`, [a.employeeId]),
      overrides: await n(`select count(*) n from edit_requests where decision='pending'`),
    };
    const ex = [
      { label: 'Imports waiting for a Finance Head to approve', n: await n(`select count(*) n from import_batches where requires_approval and status='previewed' and valid_rows > 0 and (master <> 'daily_trips' or created_by = $1 or $2)`, [a.employeeId, true]), href: '/imports?filter=approval' },
      { label: 'Imports with problem rows, nothing applied', n: await n(`select count(*) n from import_batches where error_rows>0 and status='previewed' and (master <> 'daily_trips' or created_by = $1 or $2)`, [a.employeeId, true]), href: '/imports?filter=problems' },
      { label: 'Rates waiting for approval', n: await list('rate_line', 'rate_pending'), href: '/masters/rate_line?filter=rate_pending' },
      { label: 'Vendors waiting for placement approval', n: await list('vendor', 'placement_pending'), href: '/masters/vendor?filter=placement_pending' },
      { label: 'Diesel rates waiting for your review', n: await n(`select count(*) n from diesel_rates where review_status='pending' and submitted_by <> $1`, ['00000000-0000-0000-0000-000000000000']), href: '/fuel?filter=awaiting_me' },
      { label: 'Vehicles with documents expired or expiring', n: await list('vehicle', 'docs_expiring'), href: '/masters/vehicle?filter=docs_expiring' },
    ];
    const recent = (await db.query(`select at, entity_type, action, reason, e.full_name who from audit_events x left join employees e on e.id=x.actor_employee_id
      where entity_type in ('employee','workflow_settings','import_batch','rate_line','diesel_rate') and action not in ('export','download','view') order by x.id desc limit 10`)).rows;
    return { setup, people, ex, recent };
  });
  if (!d) notFound();
  const done = d.setup.filter((s) => s.n > 0).length; const open = d.ex.reduce((s, x) => s + x.n, 0);
  return (<><PageHead title="Admin" />
    <Panel title="1. Set up the business" action={<Pill tone={done === d.setup.length ? 'good' : 'warn'}>{done === d.setup.length ? 'Setup complete' : `${done} of ${d.setup.length} done`}</Pill>}>
      <progress className="setprogress" max={d.setup.length} value={done} aria-label="Setup progress" />
      <ul className="setup">{d.setup.map((s) => <li key={s.label} className={s.n > 0 ? 'done' : 'todo'}>
        <div className="top"><span className="mark" aria-hidden>{s.n > 0 ? '✓' : '!'}</span><strong>{s.label}</strong>{s.add && <b>{s.n}</b>}</div>
        
        <div className="btns"><Link className="btn secondary sm" href={s.list} aria-label={`Open ${s.label}`}>{s.add ? 'View' : s.n > 0 ? 'Change' : 'Fill in'}</Link>{s.add && <Link className="btn sm" href={s.add} aria-label={`Add ${s.label}`}>Add</Link>}</div></li>)}</ul>
      <div className="rowbtns"><Link className="btn secondary" href="/imports">Bulk-load from CSV</Link><Link className="btn secondary" href="/admin/settings">Business rules</Link></div></Panel>
    <Panel title="2. Manage staff and access">
      <ul className="asks">
        <li><Link href="/admin/access"><strong>{d.people.active} people with access</strong>{d.people.scheduled > 0 && <span>{d.people.scheduled} with a scheduled change</span>}</Link></li>
        <li><Link href="/admin/access-control"><strong>Access Control Levels</strong></Link></li>
        <li><Link href="/admin/access/managers"><strong>Reporting managers</strong></Link></li>
        <li><Link href="/admin/work-allocation"><strong>{d.people.overrides} override request(s)</strong></Link></li>
        <li><Link href="/notifications?kind=help_request"><strong>{d.people.help} sign-in help request(s)</strong></Link></li></ul></Panel>
    <Panel title="3. Resolve exceptions" sub={open ? `${open} item(s) need a decision. Each opens the exact list it counts.` : 'Nothing is waiting.'}>
      <ul className="reccards">{d.ex.map((t) => <li key={t.label}><Link href={t.href} className="workcard"><strong>{t.n}</strong><span>{t.label}</span><span className="go">Open →</span></Link></li>)}</ul></Panel>
    <Panel title="Recent access, settings and import changes"><div className="scrollx"><table className="stacked cardrows"><thead><tr><th>When (IST)</th><th>Who</th><th>What</th><th>Reason</th></tr></thead><tbody>
      {d.recent.map((r, i) => <tr key={i}><td data-label="When">{formatIst(r.at)}</td><td data-label="Who">{r.who ?? 'system'}</td><td data-label="What">{words(r.entity_type)}: {words(r.action).toLowerCase()}</td><td data-label="Reason">{r.reason ?? '—'}</td></tr>)}
      {!d.recent.length && <tr><td colSpan={4} className="muted">Nothing yet.</td></tr>}</tbody></table></div></Panel></>);
}
