import { notFound } from 'next/navigation';
import { run } from '@/lib/server';
import { MASTERS, toFormValues } from '@/lib/masters/registry';
import { can } from '@/lib/access';
import { canAdd, defFor, getRecord } from '@/lib/masters/service';
import { refOptions } from '@/lib/display';
import { publicDef } from '@/lib/public-def';
import { MasterForm } from '@/components/MasterForm';
import { saveMaster } from '@/app/actions';
import { SavedStep, savedStep } from '@/components/SavedStep';
import Link from 'next/link';

const MISSING: Record<string, string[]> = { vehicle: ['vendor', 'truck_type'], rate_line: ['client', 'business_type', 'truck_type', 'place'] };

export default async function NewMaster({ params, searchParams }: { params: Promise<{ entity: string }>; searchParams: Promise<Record<string, string>> }) {
  const { entity } = await params; const sp = await searchParams;
  const def = MASTERS[entity];
  if (!def || entity === 'vendor_bank' || def.internal) notFound();
  const d = await run(async (db, actor) => {
    let values: Record<string, any> = { credit_start: 'invoice_submission', pod_mode: 'soft', revenue_mode: 'contract_rate' };
    if (entity === 'rate_line') {
      values = { business_model: 'fixed_term' };
      if (sp.client) values.client_id = sp.client;
      if (sp.supersedes) { const old = toFormValues(def, await getRecord(db, actor, 'rate_line', sp.supersedes)); values = { ...old, line_ref: '', applicable_from: '', activation_at: '' }; }
    }
    // Every trip field starts required for a new client; untick what this client does not need.
    if (entity === 'client') values.mandatory_fields = Object.fromEntries(def.fields.find((f) => f.key === 'mandatory_fields')!.group!.map((g) => [g.key, true]));
    if (entity === 'business_sub_type' && sp.business_type) values.business_type_id = sp.business_type;
    return { allowed: canAdd(actor, entity), options: await refOptions(db, actor, def), values, step: savedStep(actor, sp), keepsCost: !can(actor, 'trip.cost.view'), def: defFor(actor, def, true),
      // what this form picks from, for whoever can add the missing one
      missing: (MISSING[entity] ?? []).filter((e) => canAdd(actor, e)).map((e) => ({ href: `/masters/${e}/new`, label: MASTERS[e].label.toLowerCase() })) };
  });
  if (!d.allowed) return <div className="card"><h2>Not permitted</h2><p>Your role or client scope cannot create {def.plural.toLowerCase()}.</p></div>;
  const action = saveMaster.bind(null, entity, null);
  const here = encodeURIComponent(`/masters/${entity}/new?${new URLSearchParams(Object.entries(sp).filter(([k]) => k !== 'back'))}`);
  return (<><SavedStep step={d.step} /><h2>New {def.label.toLowerCase()}</h2>
    {d.missing.length > 0 && <p className="muted">Not in the list? Add a new {d.missing.map((m, i) => <span key={m.href}>{i > 0 && ' or '}<Link href={`${m.href}?back=${here}`}>{m.label}</Link></span>)} first. What you type here is kept.</p>}
    {sp.supersedes && <div className="card">Creating a <b>revision</b> of an existing rate line. The old line is preserved and keeps applying to its own trip dates.{d.keepsCost && ' The vendor’s amounts are carried over unchanged.'}</div>}
    <MasterForm def={publicDef(d.def)} values={d.values} action={action} refOptions={d.options}
      multiLane={entity === 'rate_line' && !sp.supersedes}
      vendorTabs={entity === 'vendor'}
      extraField={entity === 'business_type' ? { name: 'sub_type', label: 'Business sub type', value: '' } : undefined}
      hiddenFields={{ ...(sp.supersedes && { supersedes: sp.supersedes }), ...(sp.back && { back: sp.back }) }} submitLabel="Save" extraButton={entity === 'client' ? { name: 'then', value: 'rates', label: 'Save and set client rates' } : undefined} />
</>);
}
