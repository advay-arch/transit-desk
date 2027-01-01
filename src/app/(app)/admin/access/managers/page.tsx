import { Must } from '@/components/Must';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { reportingTree } from '@/lib/access-admin';
import { requireAbility, ROLE_LABEL } from '@/lib/access';
import { listReportingManagers } from '@/lib/trips';
import { ActionForm } from '@/components/MasterForm';
import { reportingManagerAction } from '@/app/actions-p2';
import { PageHead, Panel } from '@/components/ui';
import { AccessTabs } from '@/components/AccessTabs';
import Link from 'next/link';
import { Pager, pageOf } from '@/components/Pager';

type Node = Awaited<ReturnType<typeof reportingTree>>['roots'][number];
function Branch({ n }: { n: Node }) { return <li><Link href={`/admin/access/${n.id}`}>{n.name}</Link><span className="role">{ROLE_LABEL[n.role]}</span>{n.reports.length > 0 && <ul>{n.reports.map((r) => <Branch key={r.id} n={r} />)}</ul>}</li>; }

export default async function Managers({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => { requireAbility(a, 'employee.manage'); return { tree: await reportingTree(db), rm: await listReportingManagers(db) }; });
  if (!d) notFound();
  const opt = (p: { id: string; name: string; role: keyof typeof ROLE_LABEL }) => <option key={p.id} value={p.id}>{p.name} ({ROLE_LABEL[p.role]})</option>;
  const pg = pageOf(d.rm, sp.page);
  return (<><PageHead title="People & access" desc="Who reports to whom. A requisition goes first to its creator's reporting manager." /><AccessTabs current="managers" />
    <Panel title="The reporting tree" sub="People with nobody above them are at the top. Click a name to change their access or who they report to.">
      <ul className="tree">{d.tree.roots.map((n) => <Branch key={n.id} n={n} />)}</ul></Panel>
    <Panel title={`Add or remove a link (${d.rm.length})`} sub="A reporting manager reviews requisitions, so they need the permission to review trips; the screen tells you if they do not. With no manager, it goes to any Operations Manager whose area covers the trip, or to the Operations Head when there is none. A change applies to requisitions created after it.">
      <table className="stacked cardrows"><thead><tr><th>Person</th><th>Reports to</th><th></th></tr></thead><tbody>{pg.rows.map((r) => <tr key={`${r.employee_id}${r.manager_id}`}><td data-label="Person">{r.employee}</td><td data-label="Reports to">{r.manager}{!d.tree.people.some((p) => p.id === r.manager_id) && <> <span className="badge">no access now</span></>}</td><td data-label="Action"><ActionForm action={reportingManagerAction.bind(null, false)} label="Remove" danger><input type="hidden" name="employee_id" value={r.employee_id} /><input type="hidden" name="manager_id" value={r.manager_id} /></ActionForm></td></tr>)}
        {!d.rm.length && <tr><td colSpan={3} className="muted">No one has a reporting manager yet.</td></tr>}</tbody></table><Pager of={pg} path="/admin/access/managers" sp={sp} />
      <ActionForm action={reportingManagerAction.bind(null, true)} label="Add"><label className="f"><Must>Person</Must><select name="employee_id" required defaultValue=""><option value="" disabled>Select…</option>{d.tree.people.map(opt)}</select></label><label className="f"><Must>Reports to</Must><select name="manager_id" required defaultValue=""><option value="" disabled>Select…</option>{d.tree.people.map(opt)}</select></label></ActionForm>
    </Panel></>);
}
