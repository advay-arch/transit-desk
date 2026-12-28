import Link from 'next/link';
import { notFound } from 'next/navigation';
import { run } from '@/lib/server';
import { MASTERS, toFormValues } from '@/lib/masters/registry';
import { canWrite, getRecord } from '@/lib/masters/service';
import { refOptions } from '@/lib/display';
import { publicDef } from '@/lib/public-def';
import { MasterForm, ActionForm } from '@/components/MasterForm';
import { Attachments } from '@/components/Attachments';
import { clientGstAction } from '@/app/actions-p3';
import { effectiveSettings } from '@/lib/workflow';
import { addDays } from '@/lib/delivery';
import { istDate } from '@/lib/time';
import { archiveAction, deleteRecordAction, saveMaster, placementAction, bankAction, kycAction, rateApprovalAction, pumpDiscountAction, chargePolicyAction } from '@/app/actions';
import { listChargePolicies, listPumpDiscounts } from '@/lib/dated';
import { CHARGES } from '@/lib/masters/registry';
import { formatInr } from '@/lib/money';
import { getBank, gstHistory } from '@/lib/masters/vendor';
import { listAttachments } from '@/lib/files';
import { can, isAdmin } from '@/lib/access';
import { formatIst } from '@/lib/time';
import { AppError } from '@/lib/errors';
import { ClientRates } from '@/components/ClientRates';
import { ratesForClient, selectRate } from '@/lib/rates';

export default async function EditMaster({ params, searchParams }: { params: Promise<{ entity: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { entity, id } = await params; const sp = await searchParams;
  const def = MASTERS[entity];
  if (!def || entity === 'vendor_bank' || entity === 'route') notFound();
  let d;
  try {
    d = await run(async (db, actor) => {
      const row = await getRecord(db, actor, entity, id);
      const hist = (await db.query(`select e.at, e.action, e.reason, e.revision, e.from_state, e.to_state, emp.full_name from audit_events e left join employees emp on emp.id = e.actor_employee_id where e.entity_type=$1 and e.entity_id=$2 order by e.id desc limit 50`, [entity, id])).rows;
      return {
        row, hist, options: await refOptions(db, def), allowed: canWrite(actor, entity), admin: isAdmin(actor),
        canPlace: can(actor, 'vendor.placement.set'), canKyc: can(actor, 'vendor.kyc.set'), canApproveRate: can(actor, 'rate.approve'), me: isAdmin(actor) ? '' : actor.employeeId, canBank: can(actor, 'vendor.bank.write'),
        bank: entity === 'vendor' ? await getBank(db, actor, id) : null,
        gst: entity === 'vendor' ? await gstHistory(db, actor, id) : [],
        discounts: entity === 'petrol_pump' ? await listPumpDiscounts(db, id) : [],
        canGst: can(actor, 'client.gst.set'), defaultGst: entity === 'client' ? (await effectiveSettings(db)).pod_invoicing.default_client_gst_pct : null, defaultPod: entity === 'route' ? (await effectiveSettings(db)).pod_invoicing.default_pod_days : null,
        clientRates: entity === 'client' ? await (async () => {
          const rates = await ratesForClient(db, actor, id, true);
          const ids = [...new Set(rates.flatMap((r: any) => [r.origin_place_id, r.destination_place_id]).filter(Boolean))];
          const places = Object.fromEntries((await db.query('select id, name from places where id = any($1::uuid[])', [ids])).rows.map((x: any) => [x.id, x.name]));
          const today = istDate(new Date());
          return { rates, places, today, current: await selectRate(db, actor, { clientId: id, tripDate: today }).catch(() => null), canWrite: can(actor, 'rate.write') };
        })() : null,
        policies: entity === 'client' ? await listChargePolicies(db, id) : [],
        files: ['vendor', 'vehicle', 'client', 'rate_line'].includes(entity) ? await listAttachments(db, actor, entity, id) : [],
      };
    });
  } catch (e) { if (e instanceof AppError && e.code === 'not_found') notFound(); throw e; }
  const { row } = d;
  const back = sp.back?.startsWith(`/masters/${entity}`) ? sp.back : `/masters/${entity}`; // filters travel with the link back to the list
  const archived = row.status === 'archived';
  const title = row[def.nameField] && def.fields.find((f) => f.key === def.nameField)?.type !== 'ref' ? row[def.nameField] : def.label;
  const kinds = entity === 'vendor' ? [{ value: 'kyc', label: 'KYC document' }, { value: 'bank_proof', label: 'Bank proof (Finance only)' }, { value: 'contract', label: 'Contract' }, { value: 'other', label: 'Other' }]
    : entity === 'vehicle' ? [{ value: 'vehicle_document', label: 'Vehicle document' }, { value: 'odometer', label: 'Odometer proof' }, { value: 'other', label: 'Other' }] : [{ value: 'contract', label: 'Signed agreement' }, { value: 'other', label: 'Other' }];
  const soon = istDate(new Date(Date.now() + 30 * 86400e3)); const docs = [row.insurance_valid_to, row.permit_valid_to, row.fitness_valid_to].filter(Boolean).map((x: any) => String(x).slice(0, 10)).sort()[0];
  const todo: string[] = [];
  if (entity === 'vendor') { if (row.placement_status !== 'approved') todo.push(`Placement is ${row.placement_status}: no trip can be placed with this vendor`); if (row.kyc_status !== 'verified') todo.push(`KYC is ${row.kyc_status}`); if (!d.bank) todo.push('No bank details: it cannot appear on a bank batch'); }
  if (entity === 'vehicle' && docs && docs <= soon) todo.push(`A document ${docs < istDate(new Date()) ? 'expired' : 'expires'} on ${docs}`);
  if (entity === 'route' && row.transit_days === null) todo.push('No delivery TAT: forecast dates fall back to the trip date');
  if (entity === 'rate_line' && row.approval_status !== 'approved') todo.push(`Approval is ${row.approval_status}: not used for quotes yet`);
  return (<>
    <p><Link href={back}>← Back to list</Link></p>
    <h2>{title} {archived && <span className="badge bad">blocked</span>} {entity === 'vendor' && <span className={`badge ${row.placement_status === 'approved' ? 'good' : 'warn'}`}>placement: {row.placement_status}</span>}</h2>
    <nav className="tabs" aria-label="On this page"><a href="#values">Current values</a>{entity === 'client' && <a href="#rates">Rates</a>}{['vendor', 'rate_line', 'client', 'petrol_pump'].includes(entity) && <a href="#approvals">Approvals and dated rules</a>}<a href="#history">History</a></nav>
    {todo.length > 0 && <div className="blocker" role="status"><strong>Before this is usable:</strong><ul>{todo.map((t) => <li key={t}>{t}</li>)}</ul></div>}
    {sp.saved && <div className="ok" role="status">Saved.</div>}{sp.uploaded && <div className="ok" role="status">File uploaded.</div>}{sp.error && <div className="err">{sp.error}</div>}
    {archived && <div className="card">This record is blocked and read-only. It stays visible for history but cannot be selected on new records. Unblock it to edit.</div>}
    {entity === 'client' && d.clientRates && <ClientRates clientId={id} archived={archived} {...d.clientRates} />}
    {entity === 'client' && <div className="card"><h3 style={{ marginTop: 0 }}>GST treatment</h3><p>{row.gst_pct !== null ? `${Number(row.gst_pct)}% (approved client-specific treatment)` : `${d.defaultGst ?? 'not set'}% (default treatment)`}. Each invoice keeps the treatment it was approved with.</p>
      {d.canGst ? <ActionForm action={clientGstAction.bind(null, id)} label="Save treatment"><input name="gst_pct" defaultValue={row.gst_pct ?? ''} placeholder="Blank = default" aria-label="GST percent" size={8} /><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></ActionForm> : <p className="muted">Only Finance or Administrator can set a client-specific treatment.</p>}</div>}
    {entity === 'route' && (() => { const today = istDate(new Date()); const exp = row.transit_days !== null ? addDays(today, row.transit_days) : null; const pod = Math.min(7, row.pod_days ?? d.defaultPod ?? 7); return <div className="card"><h3 style={{ marginTop: 0 }}>Derived dates (forecast)</h3>
      <p>{exp ? <>A trip dated today ({today}) is expected to be delivered on <strong>{exp}</strong> (Delivery TAT {row.transit_days} days). With the client's POD window (up to 7 days; {pod} used when the client has none) the POD would be due <strong>{addDays(exp, pod)}</strong>.</> : 'No Delivery TAT is set on this route, so forecast dates fall back to the trip date.'} Once actual delivery is recorded, the live POD due date uses it instead.</p></div>; })()}
    {entity === 'rate_line' && <div className="card"><h3 style={{ marginTop: 0 }}>Approval <span className={`badge ${row.approval_status === 'approved' ? 'good' : row.approval_status === 'rejected' ? 'bad' : 'warn'}`}>{row.approval_status}</span></h3>
      <p className="muted">{row.approval_status === 'approved' ? 'This rate can be used for quotes.' : 'Only approved rates are used for quotes. Any change to a rate line sends it back for approval.'}{row.approval_note ? ` Note: ${row.approval_note}` : ''}</p>
      {row.approval_status === 'pending' && d.canApproveRate ? (row.created_by === d.me || row.updated_by === d.me ? <p className="muted">You keyed or last changed this line, so someone else must approve it.</p> : <><ActionForm action={rateApprovalAction.bind(null, id, 'approved')} label="Approve" /><ActionForm action={rateApprovalAction.bind(null, id, 'rejected')} label="Reject" danger><input name="reason" placeholder="Reason (required)" aria-label="Rejection reason" /></ActionForm></>) : null}</div>}
    {entity === 'rate_line' && !archived && d.allowed && <p><Link href={`/masters/rate_line/new?supersedes=${id}`}>Create a revision of this rate line →</Link> <span className="muted">(active lines are frozen; a revision preserves the old price)</span></p>}
    <span id="values" />
    <MasterForm def={publicDef(def)} values={toFormValues(def, row)} action={saveMaster.bind(null, entity, id)} refOptions={d.options} revision={row.revision} editing readOnly={!d.allowed || archived} />
    {d.allowed && <div className="card" id="remove">{archived
      ? <ActionForm action={archiveAction.bind(null, entity, id, false)} label="Unblock" />
      : <ActionForm action={archiveAction.bind(null, entity, id, true)} label="Block" danger><input name="reason" placeholder={d.admin ? 'Reason (optional)' : 'Reason (required)'} aria-label="Reason" /></ActionForm>}
      {d.admin && <ActionForm action={deleteRecordAction.bind(null, entity, id)} label="Delete permanently" danger><label className="chk"><input type="checkbox" required /> Yes, delete this</label></ActionForm>}</div>}
    <span id="approvals" />
    {entity === 'vendor' && <div className="card"><h3 style={{ marginTop: 0 }}>Placement approval</h3>
      {d.canPlace ? <ActionForm action={placementAction.bind(null, id)} label="Set placement">
        <select name="status" defaultValue={row.placement_status} aria-label="Placement status"><option value="pending">Pending</option><option value="approved">Approved</option><option value="suspended">Suspended</option></select>
        <input name="reason" placeholder="Reason (required for Suspended)" aria-label="Reason" /></ActionForm> : <p className="muted">Only Operations Head, Finance Head or Administrator can set placement.</p>}
      {row.placement_reason && <p className="muted">Last reason: {row.placement_reason}</p>}</div>}
    {entity === 'vendor' && <div className="card"><h3 style={{ marginTop: 0 }}>KYC <span className={`badge ${row.kyc_status === 'verified' ? 'good' : row.kyc_status === 'rejected' ? 'bad' : 'warn'}`}>{row.kyc_status}</span></h3>
      <p className="muted">Upload KYC documents below (kind “KYC document”); a reviewer verifies once at least one is on file.{row.kyc_note ? ` Last note: ${row.kyc_note}` : ''}</p>
      {d.canKyc ? <ActionForm action={kycAction.bind(null, id)} label="Set KYC status"><select name="status" defaultValue={row.kyc_status} aria-label="KYC status"><option value="pending">Pending</option><option value="verified">Verified</option><option value="rejected">Rejected</option></select><input name="reason" placeholder="Reason (required to reject)" aria-label="KYC reason" /></ActionForm> : <p className="muted">Finance Head verifies KYC.</p>}</div>}
    {entity === 'vendor' && d.gst.length > 0 && <div className="card"><h3 style={{ marginTop: 0 }}>GST history</h3><table><thead><tr><th>Revision</th><th>Registered</th><th>GSTIN</th><th>Issues GST bills</th><th>Applicable from</th></tr></thead><tbody>
      {d.gst.map((g: any) => <tr key={g.revision}><td>{g.revision}</td><td>{g.gst_registered === 'true' ? 'Yes' : 'No'}</td><td>{g.gstin ?? '—'}</td><td>{g.gst_billing === 'true' ? 'Yes' : 'No'}</td><td>{g.gst_effective_from ? formatIst(g.gst_effective_from) : '—'}</td></tr>)}</tbody></table></div>}
    {entity === 'petrol_pump' && <div className="card"><h3 style={{ marginTop: 0 }}>Dated discount per litre</h3>
      <p className="muted">Current default: {formatInr(row.discount_paise)}. A dated entry applies from its start date; past trips keep what applied then. New entries start today or later.</p>
      {d.discounts.length > 0 && <table><thead><tr><th>From</th><th>Discount / litre</th><th>Reason</th></tr></thead><tbody>{d.discounts.map((x: any) => <tr key={x.effective_from}><td>{x.effective_from}</td><td>{formatInr(x.discount_paise)}</td><td>{x.reason ?? ''}</td></tr>)}</tbody></table>}
      {d.allowed ? <ActionForm action={pumpDiscountAction.bind(null, id)} label="Add dated discount"><input name="effective_from" type="date" aria-label="Applies from" required /><input name="discount" inputMode="decimal" placeholder="₹ per litre" aria-label="Discount per litre" required /><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm> : null}</div>}
    {entity === 'client' && <div className="card"><h3 style={{ marginTop: 0 }}>Dated charge policy</h3>
      <p className="muted">The charge rules above are the base policy. A dated policy replaces them for trips on or after its start date; earlier trips are not changed.</p>
      {d.policies.length > 0 && <table><thead><tr><th>From</th><th>Rules</th><th>Reason</th></tr></thead><tbody>{d.policies.map((x: any) => <tr key={x.effective_from}><td>{x.effective_from}</td><td>{CHARGES.map((c) => `${c.label}: ${String(x.charge_rules[c.key] ?? 'no').replace(/_/g, ' ')}`).join(' · ')}</td><td>{x.reason ?? ''}</td></tr>)}</tbody></table>}
      {d.allowed && !archived ? <ActionForm action={chargePolicyAction.bind(null, id)} label="Add dated policy"><input name="effective_from" type="date" aria-label="Applies from" required />
        {CHARGES.map((c) => <label key={c.key} className="chk">{c.label} <select name={`charge_${c.key}`} defaultValue={(row.charge_rules ?? {})[c.key] ?? 'no'}><option value="no">No</option><option value="record_only">Record only</option><option value="add_to_revenue">Add to revenue</option></select></label>)}
        <input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm> : null}</div>}
    {entity === 'vendor' && <div className="card"><h3 style={{ marginTop: 0 }}>Beneficiary bank</h3>
      {d.bank ? <p>{d.bank.account_holder} · {d.bank.bank_name} · {d.bank.account_type} · IFSC {d.bank.ifsc} · A/C <code>{d.bank.account_number}</code> {d.bank.masked && <span className="badge">masked</span>} <span className="muted">(revision {d.bank.revision})</span></p> : <p className="muted">No bank details yet.</p>}
      {d.canBank ? <ActionForm action={bankAction.bind(null, id)} label={d.bank ? 'Replace bank details' : 'Save bank details'}>
        <input name="expected_revision" type="hidden" value={d.bank?.revision ?? ''} />
        <input name="account_holder" placeholder="Account holder" aria-label="Account holder" required /><input name="account_number" placeholder="Account number" aria-label="Account number" autoComplete="off" required />
        <input name="ifsc" placeholder="IFSC" aria-label="IFSC" required /><input name="bank_name" placeholder="Bank name" aria-label="Bank name" required />
        <select name="account_type" aria-label="Account type">{['current', 'savings', 'cash_credit', 'overdraft', 'other'].map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select></ActionForm>
        : <p className="muted">Bank details are maintained by Finance Head only; numbers are masked for everyone else.</p>}</div>}
    {['vendor', 'vehicle', 'client', 'rate_line'].includes(entity) && <Attachments ownerType={entity} ownerId={id} items={d.files} kinds={kinds} canUpload={d.allowed && !archived} />}
    <h3 id="history">Change history</h3>
    <table><thead><tr><th>When (IST)</th><th>Who</th><th>Action</th><th>Rev</th><th>Reason</th></tr></thead><tbody>
      {d.hist.map((h, i) => <tr key={i}><td>{formatIst(h.at)}</td><td>{h.full_name ?? 'system'}</td><td>{h.action}{h.from_state ? ` ${h.from_state}→${h.to_state}` : ''}</td><td>{h.revision}</td><td>{h.reason ?? ''}</td></tr>)}</tbody></table></>);
}
