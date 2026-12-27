import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { listEmployees } from '@/lib/employees';
import { ROLE_LABEL } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { setAccessAction } from '@/app/actions';
import { PageHead } from '@/components/ui';
import { AccessTabs } from '@/components/AccessTabs';

export default async function People({ searchParams }: { searchParams: Promise<{ q?: string; show?: string }> }) {
  const sp = await searchParams; const q = (sp.q ?? '').trim().toLowerCase();
  const data = await runOrDenied(async (db, a) => ({ rows: await listEmployees(db, a) }));
  if (!data) notFound(); // clean 404 like /admin, not an error page
  const { rows } = data;
  const list = rows.filter((e) => (sp.show === 'off' ? e.status !== 'active' : sp.show === 'all' || e.status === 'active' || !e.status) && (!q || `${e.full_name} ${e.work_email} ${e.code}`.toLowerCase().includes(q)));
  return (<><PageHead title="People & access" desc="Only people listed here can sign in, by username and password, emailed code or Google. Removing access ends their open sessions at once; their history stays." action={<Link href="/admin/access/new" className="btn">Add person</Link>} />
    <AccessTabs current="people" />
    <form className="toolbar" role="search"><input name="q" defaultValue={sp.q} placeholder="Search name, email or code" aria-label="Search people" />
      <select name="show" defaultValue={sp.show ?? ''} aria-label="Show"><option value="">Active</option><option value="off">Access removed</option><option value="all">Everyone</option></select><button>Apply</button></form>
    <table><thead><tr><th>Name</th><th>Role</th><th>Access</th><th></th></tr></thead><tbody>
      {list.map((e) => <tr key={e.id}><td><Link href={`/admin/access/${e.id}`}>{e.full_name}</Link><div className="muted">{e.work_email}</div></td>
        <td>{e.role ? ROLE_LABEL[e.role as keyof typeof ROLE_LABEL] : <span className="badge warn">not yet effective</span>}{e.manager_scope_type ? <div className="muted">{e.manager_scope_type}{e.manager_scope_value ? `: ${e.manager_scope_value}` : ''}</div> : null}</td>
        <td><span className={`badge ${e.status === 'active' ? 'good' : 'bad'}`}>{e.status === 'active' ? 'On' : 'Off'}</span>{e.pending_changes > 0 && <span className="badge warn">{e.pending_changes} scheduled</span>}</td>
        <td className="actions-cell"><Link href={`/admin/access/${e.id}`}>Edit</Link>{e.role && e.role !== 'administrator' && (e.status === 'active'
          ? <ActionForm action={setAccessAction.bind(null, e.id, false)} label="Remove access" danger />
          : <ActionForm action={setAccessAction.bind(null, e.id, true)} label="Restore access" />)}</td></tr>)}
      {!list.length && <tr><td colSpan={4} className="muted">No one matches.</td></tr>}</tbody></table>
  </>);
}
