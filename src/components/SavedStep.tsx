import Link from 'next/link';
import type { Actor } from '@/lib/access';
import { MASTERS } from '@/lib/masters/registry';
import { nextTabs } from '@/lib/record-tabs';

/** What was just saved, shown on the tab it led to. Render inside `run`, which knows who is asking. */
export function savedStep(actor: Actor, sp: Record<string, string | undefined>) {
  const from = sp.from ?? ''; const diesel = from === 'diesel'; const def = Object.hasOwn(MASTERS, from) ? MASTERS[from] : null;
  if (!diesel && (!def || !/^[0-9a-f-]{36}$/i.test(sp.rec ?? ''))) return null;
  return { label: diesel ? 'Diesel price' : def!.label, open: diesel ? '/fuel' : `/masters/${from}/${sp.rec}`, again: diesel ? '/fuel' : `/masters/${from}/new`, after: nextTabs(actor, from)[1] ?? null };
}
export function SavedStep({ step }: { step: ReturnType<typeof savedStep> }) {
  if (!step) return null;
  return <div className="ok" role="status"><strong>{step.label} {step.label === 'Diesel price' ? 'sent to Finance' : 'saved'}.</strong> This is the next step.
    <p className="rowbtns"><Link className="btn secondary sm" href={step.open}>Open what I saved</Link>{step.again !== step.open && <Link className="btn secondary sm" href={step.again}>Add another {step.label.toLowerCase()}</Link>}{step.after && <Link className="btn secondary sm" href={step.after.href}>Skip to {step.after.label}</Link>}</p></div>;
}
