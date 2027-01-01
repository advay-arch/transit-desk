import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { listEmployees } from '@/lib/employees';
import { ROLE_LABEL } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { setAccessAction } from '@/app/actions';
import { PageHead } from '@/components/ui';
import { AccessTabs } from '@/components/AccessTabs';
import { Pager, pageOf } from '@/components/Pager';

export default async function People({ searchParams }: { searchParams: Promise<{ q?: string; show?: string; page?: string }> }) {
  const sp = await searchParams; const q = (sp.q ?? '').trim().toLowerCase();
  const data = await runOrDenied(async (db, a) => ({ rows: await listEmployees(db, a), clients: (await db.query('select id, name from clients')).rows as { id: string; name: string }[] }));
  if (!data) notFound(); // clean 404 like /admin, not an error page
  const { rows } = data; const clientName = new Map(data.clients.map((c) => [c.id, c.name]));
  const list = rows.filter((e) => (sp.show === 'off' ? e.status !== 'active' : sp.show === 'all' || e.status === 'active' || !e.status) && (!q || `${e.full_name} ${e.work_email} ${e.code}`.toLowerCase().includes(q)));
  const pg = pageOf(list, sp.page);
  return (<><PageHead title="People & access" desc="The people who can sign in, each with an emailed code. Removing someone ends their open sessions at once; their history stays." action={<Link href="/admin/access/new" className="btn">Add person</Link>} />
    <AccessTabs current="people" />
    <form className="toolbar" role="search"><input name="q" defaultValue={sp.q} placeholder="Search name, email or code" aria-label="Search people" />
      <select name="show" defaultValue={sp.show ?? ''} aria-label="Show"><option value="">Active</option><option value="off">Access removed</option><option value="all">Everyone</option></select><button>Apply</button></form>
    <div className="scrollx"><table className="stacked cardrows people"><thead><tr><th>Name</th><th>Role</th><th>Access</th><th>Actions</th></tr></thead><tbody>
      {pg.rows.map((e) => <tr key={e.id}><td data-label="Name"><span><Link href={`/admin/access/${e.id}`}>{e.full_name}</Link><div className="muted">{e.work_email}</div></span></td>
        <td data-label="Role"><span>{e.role ? ROLE_LABEL[e.role as keyof typeof ROLE_LABEL] : <span className="badge warn">not yet effective</span>}{e.manager_scope_type ? <div className="muted">{e.manager_scope_type}{e.manager_scope_value ? `: ${clientName.get(e.manager_scope_value) ?? e.manager_scope_value}` : ''}</div> : null}</span></td>
        <td data-label="Access"><span className={`badge ${e.status === 'active' ? 'good' : 'bad'}`}>{e.status === 'active' ? 'On' : 'Off'}</span>{e.pending_changes > 0 && <span className="badge warn">{e.pending_changes} scheduled</span>}</td>
        <td data-label="Actions" className="actions-cell"><Link className="btn secondary sm" href={`/admin/access/${e.id}`}>Edit</Link>{e.role && e.role !== 'administrator' && (e.status === 'active'
          ? <ActionForm action={setAccessAction.bind(null, e.id, false)} label="Remove access" danger />
          : <ActionForm action={setAccessAction.bind(null, e.id, true)} label="Restore access" />)}</td></tr>)}
      {!list.length && <tr><td colSpan={4} className="muted">No one matches.</td></tr>}</tbody></table></div><Pager of={pg} path="/admin/access" sp={sp} />
  </>);
}
