import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { accessSnapshot } from '@/lib/access-admin';
import { ROLE_LABEL, SELECTABLE_ROLES } from '@/lib/access';
import { AccessGrid } from '@/components/AccessGrid';
import { PageHead } from '@/components/ui';
import { saveAccessAction } from '@/app/actions-access';

export default async function AccessControl({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const mode = (await searchParams).view === 'roles' ? 'roles' as const : 'people' as const;
  const d = await runOrDenied((db, a) => accessSnapshot(db, a));
  if (!d) notFound();
  const roles = SELECTABLE_ROLES.map((role) => ({ role, label: ROLE_LABEL[role], on: d.roles.find((r) => r.role === role)!.on }));
  const subjects = mode === 'people' ? d.people
    : d.roles.map((r) => ({ id: r.role, name: ROLE_LABEL[r.role], note: `${r.count} ${r.count === 1 ? 'person' : 'people'}`, on: r.on, builtin: r.builtin }));
  return (<><PageHead title="Access Control Levels" desc={mode === 'people'
    ? 'What each person can do. Tick several people to change them together. Changes apply from the next page they open.'
    : 'What a job type gets by default. It applies to everyone in that job type, except where one person was changed individually.'} />
    <nav className="tabs" aria-label="Access views">
      <Link href="/admin/access-control" aria-current={mode === 'people' ? 'page' : undefined}>People</Link>
      <Link href="/admin/access-control?view=roles" aria-current={mode === 'roles' ? 'page' : undefined}>Job type defaults</Link>
    </nav>
    <AccessGrid key={mode} mode={mode} subjects={subjects} roles={roles} action={saveAccessAction} />
  </>);
}
