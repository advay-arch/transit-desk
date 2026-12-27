import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { requireAbility } from '@/lib/access';
import { listRecords } from '@/lib/masters/service';
import { formatIst } from '@/lib/time';
import { PageHead, Panel, Pill } from '@/components/ui';

// Setup steps in load order. `n` is the count of active records; a step is done when it has at least one.
const SETUP: [string, string, string][] = [
  ['Add staff beyond the first Administrator', `select greatest(count(*)-1,0) n from employees`, '/admin/access/new'],
  ['Clients', `select count(*) n from clients where status='active'`, '/masters/client/new'], ['Places', `select count(*) n from places where status='active'`, '/masters/place/new'], ['Routes', `select count(*) n from routes where status='active'`, '/masters/route/new'],
  ['Vendors', `select count(*) n from vendors where status='active'`, '/masters/vendor/new'], ['Vehicles', `select count(*) n from vehicles where status='active'`, '/masters/vehicle/new'], ['Drivers', `select count(*) n from drivers where status='active'`, '/masters/driver/new'],
  ['Petrol pumps', `select count(*) n from petrol_pumps where status='active'`, '/masters/petrol_pump/new'], ['Approved client rates', `select count(*) n from rate_lines where approval_status='approved' and status='active'`, '/masters/rate_line'],
];

export default async function AdminOverview() {
  const d = await runOrDenied(async (db, a) => {
    requireAbility(a, 'employee.manage');
    const n = async (sql: string, p: unknown[] = []) => Number((await db.query(sql, p)).rows[0].n);
    const setup = []; for (const [label, sql, href] of SETUP) setup.push({ label, n: await n(sql), href });
    const list = async (entity: string, filter: string) => (await listRecords(db, a, entity, { filter, limit: 1 })).total; // the same predicate the list page uses
    const people = {
      active: await n(`select count(*) n from employees e join lateral (select status from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) x on true where x.status='active'`),
      scheduled: await n(`select count(distinct employee_id) n from employee_access_revisions where effective_from > clock_timestamp()`),
      noUsername: await n(`select count(*) n from employees e join lateral (select role, status from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) x on true where x.status='active' and x.role <> 'administrator' and not exists (select 1 from employee_credentials c where c.employee_id=e.id)`),
      help: await n(`select count(*) n from notifications where recipient_id=$1 and kind='help_request' and read_at is null`, [a.employeeId]),
      overrides: await n(`select count(*) n from edit_requests where decision='pending'`),
    };
    const ex = [
      { label: 'Imports waiting for a Finance Head to approve', n: await n(`select count(*) n from import_batches where requires_approval and status='previewed' and (master <> 'daily_trips' or created_by = $1 or $2)`, [a.employeeId, true]), href: '/imports?filter=approval' },
      { label: 'Imports with problem rows, nothing applied', n: await n(`select count(*) n from import_batches where error_rows>0 and status='previewed' and (master <> 'daily_trips' or created_by = $1 or $2)`, [a.employeeId, true]), href: '/imports?filter=problems' },
      { label: 'Rates waiting for approval', n: await list('rate_line', 'rate_pending'), href: '/masters/rate_line?filter=rate_pending' },
      { label: 'Vendors waiting for placement approval', n: await list('vendor', 'placement_pending'), href: '/masters/vendor?filter=placement_pending' },
      { label: 'Diesel rates waiting for your review', n: await n(`select count(*) n from diesel_rates where review_status='pending' and submitted_by <> $1`, ['00000000-0000-0000-0000-000000000000']), href: '/fuel?filter=awaiting_me' },
      { label: 'Vehicles with documents expired or expiring', n: await list('vehicle', 'docs_expiring'), href: '/masters/vehicle?filter=docs_expiring' },
    ];
    const recent = (await db.query(`select at, entity_type, action, reason, e.full_name who from audit_events x left join employees e on e.id=x.actor_employee_id
      where entity_type in ('employee','workflow_settings','import_batch','rate_line','diesel_rate') order by x.id desc limit 10`)).rows;
    return { setup, people, ex, recent };
  });
  if (!d) notFound();
  const next = d.setup.find((s) => s.n === 0); const done = d.setup.filter((s) => s.n > 0).length; const open = d.ex.reduce((s, x) => s + x.n, 0);
  return (<><PageHead title="Admin" desc="Set the business up, look after who can do what, and clear whatever is stuck. Day-to-day work stays under Work." />
    <Panel title="1. Set up the business" sub={`${done} of ${d.setup.length} steps have records.`} action={next ? undefined : <Pill tone="good">Setup complete</Pill>}>
      {next ? <p className="next"><strong>Next:</strong> {next.label}. <Link href={next.href} className="btn sm">Do this now →</Link></p> : <p>Every setup step has records. Keep rates and vendors current under <Link href="/masters">Masters</Link>.</p>}
      <details><summary>All setup steps</summary><ul className="plainlist">{d.setup.map((s) => <li key={s.label}><Pill tone={s.n > 0 ? 'good' : 'warn'}>{s.n > 0 ? 'Done' : 'To do'}</Pill> <Link href={s.href}>{s.label}</Link> <span className="muted">· {s.n}</span></li>)}</ul>
        <p className="muted">Load in this order: <Link href="/masters">setup order</Link>. Bulk-load with <Link href="/imports">CSV import</Link>. Business rules are in <Link href="/admin/settings">Settings</Link>.</p></details></Panel>
    <Panel title="2. Manage staff and access" sub="People, sign-in, roles, reporting managers, work allocation and overrides.">
      <ul className="plainlist">
        <li><Link href="/admin/access">{d.people.active} people with access</Link>{d.people.scheduled > 0 && <> · <Pill tone="warn">{d.people.scheduled} with a scheduled change</Pill></>}</li>
        <li>{d.people.noUsername > 0 ? <><Pill tone="due">{d.people.noUsername}</Pill> staff have no username yet; they sign in with an emailed code or Google. <Link href="/admin/access">Issue usernames</Link></> : 'Every non-Admin has a username.'}</li>
        <li>{d.people.help > 0 ? <><Pill tone="bad">{d.people.help}</Pill> unread sign-in help request(s). <Link href="/notifications?kind=help_request">Open them</Link></> : 'No sign-in help requests waiting.'}</li>
        <li><Link href="/admin/work-allocation">{d.people.overrides} override request(s) waiting for a decision</Link></li>
        <li><Link href="/admin/access/roles">Role permissions</Link> · <Link href="/admin/access/managers">Reporting managers</Link> · <Link href="/admin/work-allocation">Work allocation</Link></li></ul></Panel>
    <Panel title="3. Resolve exceptions" sub={open ? `${open} item(s) need a decision. Each opens the exact list it counts.` : 'Nothing is waiting.'}>
      <ul className="workcards">{d.ex.map((t) => <li key={t.label}><Link href={t.href} className="workcard"><strong>{t.n}</strong><span>{t.label}</span><span className="go">Open →</span></Link></li>)}</ul></Panel>
    <Panel title="Recent access, settings and import changes"><div className="scrollx"><table><thead><tr><th>When (IST)</th><th>Who</th><th>What</th><th>Reason</th></tr></thead><tbody>
      {d.recent.map((r, i) => <tr key={i}><td>{formatIst(r.at)}</td><td>{r.who ?? 'system'}</td><td>{r.entity_type} · {r.action}</td><td>{r.reason ?? '—'}</td></tr>)}
      {!d.recent.length && <tr><td colSpan={4} className="muted">Nothing yet.</td></tr>}</tbody></table></div></Panel></>);
}
