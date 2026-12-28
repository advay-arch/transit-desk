import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { ROLE_LABEL, SELECTABLE_ROLES, requireAbility, type Role } from '@/lib/access';
import { rolePreset } from '@/lib/access-admin';
import { PageHead, Panel } from '@/components/ui';
import { AccessTabs } from '@/components/AccessTabs';
import { AbilityBoxes } from '@/components/AbilityBoxes';
import { ActionForm } from '@/components/MasterForm';
import { resetRolePresetAction, saveRolePresetAction } from '@/app/actions-access';

export default async function RolePresets({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const role = (SELECTABLE_ROLES.includes(sp.role as Role) ? sp.role : SELECTABLE_ROLES[0]) as Role;
  const d = await runOrDenied(async (db, a) => { requireAbility(a, 'employee.manage'); return { preset: await rolePreset(db, role),
    n: Number((await db.query(`select count(*)::int n from employees e join lateral (select role from employee_access_revisions r where r.employee_id=e.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) a on true where a.role=$1`, [role])).rows[0].n) }; });
  if (!d) notFound();
  return (<><PageHead title="People & access" desc="What each job type may do by default. Tick or untick, then save. It applies to everyone in that job type, except where you gave one person their own exceptions on their page." /><AccessTabs current="roles" />
    <nav className="tabs" aria-label="Job type">{SELECTABLE_ROLES.map((r) => <Link key={r} href={`/admin/access/roles?role=${r}`} aria-current={r === role ? 'page' : undefined}>{ROLE_LABEL[r]}</Link>)}</nav>
    <Panel title={`${ROLE_LABEL[role]} (${d.n} ${d.n === 1 ? 'person' : 'people'})`} sub="The Administrator always has every permission and is not listed here. Managing access can never be given to anyone else.">
      <ActionForm action={saveRolePresetAction.bind(null, role)} label="Save this job type" primary className="form">
        <AbilityBoxes checked={d.preset} />
        <div className="field"><label htmlFor="reason">Reason (optional)</label><input id="reason" name="reason" /></div>
      </ActionForm>
      <ActionForm action={resetRolePresetAction.bind(null, role)} label="Go back to the built-in permissions" danger />
    </Panel></>);
}
