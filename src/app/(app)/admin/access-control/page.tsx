import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { accessSnapshot } from '@/lib/access-admin';
import { ROLE_LABEL, SELECTABLE_ROLES } from '@/lib/access';
import { AccessGrid } from '@/components/AccessGrid';
import { PageHead } from '@/components/ui';
import { saveAccessAction } from '@/app/actions-access';

export default async function AccessControl() {
  const d = await runOrDenied((db, a) => accessSnapshot(db, a));
  if (!d) notFound();
  const roles = SELECTABLE_ROLES.map((role) => ({ role, label: ROLE_LABEL[role], on: d.roles.find((r) => r.role === role)!.on }));
  return (<><PageHead title="Access Control Levels" />
    <AccessGrid people={d.people} roles={roles} action={saveAccessAction} />
  </>);
}
