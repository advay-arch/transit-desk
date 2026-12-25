import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { requireAbility } from '@/lib/access';
import { formatIst } from '@/lib/time';

const SETUP: [string, string, string][] = [
  ['Employees (more than the first Admin)', `select greatest(count(*)-1,0) n from employees`, '/admin/access'],
  ['Clients', 'select count(*) n from clients', '/masters/client'], ['Places', 'select count(*) n from places', '/masters/place'], ['Routes', 'select count(*) n from routes', '/masters/route'],
  ['Vendors', 'select count(*) n from vendors', '/masters/vendor'], ['Vehicles', 'select count(*) n from vehicles', '/masters/vehicle'], ['Drivers', 'select count(*) n from drivers', '/masters/driver'],
  ['Petrol pumps', 'select count(*) n from petrol_pumps', '/masters/petrol_pump'], ['Approved client rates', `select count(*) n from rate_lines where approval_status='approved'`, '/masters/rate_line'],
];

export default async function AdminOverview() {
  const d = await runOrDenied(async (db, a) => {
    requireAbility(a, 'employee.manage');
    const n = async (sql: string) => Number((await db.query(sql)).rows[0].n);
    const setup = []; for (const [label, sql, href] of SETUP) setup.push({ label, n: await n(sql), href });
    const todo = [
      { label: 'Imports waiting for approval', n: await n(`select count(*) n from import_batches where requires_approval and status='previewed'`), href: '/imports' },
      { label: 'Imports with problem rows, not applied', n: await n(`select count(*) n from import_batches where error_rows>0 and status='previewed'`), href: '/imports' },
      { label: 'Rates waiting for approval', n: await n(`select count(*) n from rate_lines where approval_status='pending'`), href: '/masters/rate_line' },
      { label: 'Diesel rates waiting for review', n: await n(`select count(*) n from diesel_rates where review_status='pending'`), href: '/fuel' },
      { label: 'Vendors waiting for placement approval', n: await n(`select count(*) n from vendors where placement_status='pending'`), href: '/masters/vendor?filter=placement_pending' },
    ];
    const recent = (await db.query(`select at, entity_type, action, reason, e.full_name who from audit_events x left join employees e on e.id=x.actor_employee_id
      where entity_type in ('employee','workflow_settings','import_batch','rate_line','diesel_rate') order by x.id desc limit 10`)).rows;
    return { setup, todo, recent };
  });
  if (!d) notFound();
  return (<><h2>Admin overview</h2>
    <p className="muted">Setup first, then approvals and problems. Day-to-day work stays under <Link href="/work">Work</Link>.</p>
    <div className="card"><h3 style={{ marginTop: 0 }}>Setup progress</h3>
      <ul>{d.setup.map((s) => <li key={s.label}><span className={`badge ${s.n > 0 ? 'good' : 'warn'}`}>{s.n > 0 ? 'done' : 'to do'}</span> <Link href={s.href}>{s.label}</Link> — {s.n}</li>)}</ul>
      <p className="muted">Load in this order: <Link href="/masters">setup order</Link>. Bulk-load with <Link href="/imports">CSV import</Link>.</p></div>
    <div className="card"><h3 style={{ marginTop: 0 }}>Needs attention</h3>
      <ul>{d.todo.map((t) => <li key={t.label}><span className={`badge ${t.n > 0 ? 'bad' : 'good'}`}>{t.n}</span> <Link href={t.href}>{t.label}</Link></li>)}</ul></div>
    <div className="card"><h3 style={{ marginTop: 0 }}>Recent access, settings and import changes</h3>
      <table><thead><tr><th>When (IST)</th><th>Who</th><th>What</th><th>Reason</th></tr></thead><tbody>
        {d.recent.map((r, i) => <tr key={i}><td>{formatIst(r.at)}</td><td>{r.who ?? 'system'}</td><td>{r.entity_type} · {r.action}</td><td>{r.reason ?? '—'}</td></tr>)}
        {!d.recent.length && <tr><td colSpan={4} className="muted">Nothing yet.</td></tr>}</tbody></table></div></>);
}
