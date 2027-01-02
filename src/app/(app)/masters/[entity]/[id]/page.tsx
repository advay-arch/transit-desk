import { Must } from '@/components/Must';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { run } from '@/lib/server';
import { MASTERS, toFormValues } from '@/lib/masters/registry';
import { liveAuthorisation } from '@/lib/work';
import { canDelete, canWrite, defFor, getRecord, seesPan, sentBackTo } from '@/lib/masters/service';
import { refOptions } from '@/lib/display';
import { publicDef } from '@/lib/public-def';
import { MasterForm, ActionForm } from '@/components/MasterForm';
import { clientGstAction, incentiveInvoiceAction } from '@/app/actions-p3';
import { effectiveSettings } from '@/lib/workflow';
import { istDate } from '@/lib/time';
import { archiveAction, deleteRecordAction, saveMaster, placementAction, bankAction, kycAction, rateApprovalAction, pumpDiscountAction } from '@/app/actions';
import { monthlyIncentive } from '@/lib/incentive';
import { listPumpDiscounts } from '@/lib/dated';
import { formatInr } from '@/lib/money';
import { ADVANCE_LABEL, listAdvances } from '@/lib/advances';
import { getBank, gstHistory } from '@/lib/masters/vendor';
import { listAttachments } from '@/lib/files';
import { can, isAdmin } from '@/lib/access';
import { formatIst } from '@/lib/time';
import { AppError } from '@/lib/errors';
import { ClientRates } from '@/components/ClientRates';
import { ratesForClient } from '@/lib/rates';

const DONE: Record<string, string> = {
  approved: 'Vendor approved. Their vehicles can now be used on trips.', suspended: 'Vendor suspended. Their vehicles cannot be used on trips.', pending: 'Vendor moved back to pending approval.',
  kyc_verified: 'KYC verified.', kyc_rejected: 'KYC rejected. It returns to the KYC check when a corrected document is uploaded.', kyc_pending: 'KYC moved back to pending.',
};
export default async function EditMaster({ params, searchParams }: { params: Promise<{ entity: string; id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { entity, id } = await params; const sp = await searchParams;
  let def = MASTERS[entity];
  if (!def || entity === 'vendor_bank' || def.internal) notFound();
  let d;
  try {
    d = await run(async (db, actor) => {
      const row = await getRecord(db, actor, entity, id);
      def = defFor(actor, def);
      const hist = (await db.query(`select e.at, e.action, e.reason, e.revision, e.from_state, e.to_state, emp.full_name from audit_events e left join employees emp on emp.id = e.actor_employee_id where e.entity_type=$1 and e.entity_id=$2 order by e.id desc limit 50`, [entity, id])).rows;
      return {
        next: entity === 'vendor' && sp.done ? await (async () => { // the next one waiting that this person can act on
          for (const [ok, cond, anchor] of [[can(actor, 'vendor.placement.set'), "placement_status='pending' and kyc_status='verified'", ''], [can(actor, 'vendor.kyc.set'), "kyc_status='pending'", '#kyc']] as const) {
            const n = ok ? (await db.query(`select id, name from vendors where status='active' and ${cond} and id<>$1 order by lower(name) limit 1`, [id])).rows[0] : null;
            if (n) return { id: n.id as string, name: n.name as string, anchor };
          }
          return null;
        })() : null,
        row, hist, options: await refOptions(db, actor, def), allowed: canWrite(actor, entity), redo: sentBackTo(actor, entity, row), pan: seesPan(actor), unlock: await liveAuthorisation(db, actor, entity, id), canDelete: canDelete(actor, entity), admin: isAdmin(actor),
        canPlace: can(actor, 'vendor.placement.set'), canKyc: can(actor, 'vendor.kyc.set'), canApproveRate: can(actor, 'rate.approve'), me: isAdmin(actor) ? '' : actor.employeeId, canBank: can(actor, 'vendor.bank.write'),
        bank: entity === 'vendor' ? await getBank(db, actor, id) : null,
        gst: entity === 'vendor' ? await gstHistory(db, actor, id) : [],
        discounts: entity === 'petrol_pump' ? await listPumpDiscounts(db, id) : [],
        // the pump's diesel record, limited to the advances this person can see (same client and manager scope as the Advances list)
        fills: entity === 'petrol_pump' && can(actor, 'advance.view') ? (await db.query(`select a.trip_id, t.lr_no, t.trip_date::text d, v.number vehicle, a.diesel_litres litres, a.diesel_rate_paise rate, a.diesel_paise amount, a.status
          from advances a join trips t on t.id=a.trip_id join vehicles v on v.id=t.vehicle_id where a.id = any($1::uuid[]) order by t.trip_date desc, a.created_at desc limit 500`, [(await listAdvances(db, actor)).filter((x) => x.pump_id === id && Number(x.diesel_litres) > 0).map((x) => x.id)])).rows : [],
        canGst: can(actor, 'client.gst.set'), defaultGst: entity === 'client' ? (await effectiveSettings(db)).pod_invoicing.default_client_gst_pct : null, defaultPod: entity === 'route' ? (await effectiveSettings(db)).pod_invoicing.default_pod_days : null,
        clientRates: entity === 'client' && can(actor, 'rate.view') ? await (async () => {
          const rates = await ratesForClient(db, actor, id, true);
          const ids = [...new Set(rates.flatMap((r: any) => [r.origin_place_id, r.destination_place_id]).filter(Boolean))];
          const places = Object.fromEntries((await db.query('select id, name from places where id = any($1::uuid[])', [ids])).rows.map((x: any) => [x.id, x.name]));
          const today = istDate(new Date());
          return { rates, places, today, canWrite: can(actor, 'rate.write') };
        })() : null,
        incentive: entity === 'client' && row.incentive_basis && can(actor, 'report.money') ? await monthlyIncentive(db, id, row as never) : null,
        incentiveBills: entity === 'client' ? Object.fromEntries((await db.query(`select incentive_month, id, invoice_no from invoices where client_id=$1 and incentive_month is not null and status <> 'rejected'`, [id])).rows.map((r) => [r.incentive_month, r])) : {},
        canInvoice: can(actor, 'invoice.create'),
        subTypes: entity === 'business_type' ? (await db.query('select id, name, status from business_sub_types where business_type_id=$1 order by created_at', [id])).rows : [],
        files: ['vendor', 'vehicle', 'client', 'rate_line'].includes(entity) ? await listAttachments(db, actor, entity, id) : [],
      };
    });
  } catch (e) { if (e instanceof AppError && e.code === 'not_found') notFound(); throw e; }
  const { row } = d;
  const home = entity === 'business_sub_type' ? (row.business_type_id ? `/masters/business_type/${row.business_type_id}` : '/masters/business_type') : `/masters/${entity}`;
  const back = sp.back?.startsWith(`/masters/${entity}`) ? sp.back : home; // filters travel with the link back to the list
  const archived = row.status === 'archived';
  const kycFiles = d.files.filter((x: any) => x.kind !== 'bank_proof');
  const title = row[def.nameField] && def.fields.find((f) => f.key === def.nameField)?.type !== 'ref' ? row[def.nameField] : def.label;
  const soon = istDate(new Date(Date.now() + 30 * 86400e3)); const docs = [row.insurance_valid_to, row.permit_valid_to, row.fitness_valid_to].filter(Boolean).map((x: any) => String(x).slice(0, 10)).sort()[0];
  const todo: string[] = [];
  if (entity === 'vendor') { if (row.placement_status !== 'approved') todo.push(row.placement_status === 'suspended' ? 'This vendor is suspended, so their vehicles cannot be used on trips.' : 'This vendor is not approved yet, so their vehicles cannot be used on trips.'); if (!d.bank) todo.push('Add bank details (bottom of this page) before this vendor can be paid.'); }
  if (entity === 'vehicle' && docs && docs <= soon) todo.push(`A document ${docs < istDate(new Date()) ? 'expired' : 'expires'} on ${docs}. Enter the renewed date under Documents below, attach the new copy and save.`);
  if (entity === 'rate_line' && row.approval_status !== 'approved') todo.push(`This rate is ${row.approval_status}, so trips cannot use it yet.${row.approval_status === 'rejected' ? `${row.approval_note ? ` Reason: ${row.approval_note}.` : ''} Correct it below and press “Save and resubmit”.` : ''}`);
  const rejected = entity === 'rate_line' ? row.approval_status === 'rejected' : entity === 'vendor' && row.kyc_status === 'rejected';
  const proof = 'PAN card or GST certificate';
  const kycFirst = entity === 'vendor' && row.kyc_status !== 'verified' && row.placement_status !== 'approved';
  const approval = entity === 'vendor' && d.canPlace && !kycFirst ? <ActionForm action={placementAction.bind(null, id)} label="Save approval">
    <select name="status" defaultValue={row.placement_status === 'pending' ? 'approved' : row.placement_status} aria-label="Vendor approval"><option value="pending">Pending</option><option value="approved">Approved</option><option value="suspended">Suspended</option></select>
    <input name="reason" placeholder="Reason (needed to suspend)" aria-label="Reason" /></ActionForm> : null;
  const notApproved = entity === 'vendor' && row.placement_status !== 'approved';
  const ratePending = entity === 'rate_line' && row.approval_status === 'pending' && !archived;
  const rateApproval = !ratePending ? null : !d.canApproveRate ? <p>Waiting for a Finance Head or the Administrator to approve it.</p>
    : row.created_by === d.me || row.updated_by === d.me ? <p>You keyed or last changed this line, so another Finance Head or the Administrator must approve it.</p>
      : <><ActionForm action={rateApprovalAction.bind(null, id, 'approved')} label="Approve" /><ActionForm action={rateApprovalAction.bind(null, id, 'rejected')} label="Reject" danger><Must><input name="reason" placeholder="Reason (required)" aria-label="Rejection reason" /></Must></ActionForm></>;
  return (<>
    <p><Link className="btn secondary sm" href={back}>← Back to list</Link></p>
    <h2>{title} {archived && <span className="badge bad">blocked</span>} {entity === 'vendor' && <span className={`badge ${row.placement_status === 'approved' ? 'good' : 'warn'}`}>vendor {row.placement_status}</span>}</h2>
    {todo.length > 0 && <div className="blocker" role="status"><strong>Before this is usable:</strong><ul>{todo.map((t) => <li key={t}>{t}</li>)}</ul>
      {notApproved && (approval ?? <p>{kycFirst ? <>KYC comes first. <a href="#kyc">Verify KYC below</a>, then the vendor can be approved.</> : 'Ask an Operations Head, Finance Head or the Administrator to approve this vendor on this page.'}</p>)}
      {rateApproval}</div>}
    {entity === 'vendor' && d.canKyc && row.kyc_status !== 'verified' && !archived && <p><a className="btn secondary sm" href="#kyc">{row.kyc_status === 'rejected' ? 'KYC was rejected: upload a corrected document ↓' : kycFiles.length ? 'KYC is pending: open the documents and verify ↓' : `KYC is pending: upload the ${proof}, then verify ↓`}</a></p>}
    {entity === 'vendor' && DONE[sp.done] && <div className="ok" role="status"><strong>{DONE[sp.done]}</strong>
      <p className="rowbtns"><Link className="btn secondary sm" href="/approvals">← Back to Approvals</Link>{d.next && <Link className="btn sm" href={`/masters/vendor/${d.next.id}${d.next.anchor}`}>Next vendor waiting: {d.next.name} →</Link>}</p></div>}
    {sp.saved && <div className="ok" role="status">Saved.</div>}{sp.uploaded && <div className="ok" role="status">File uploaded.</div>}{sp.error && <div className="err">{sp.error}</div>}
    {archived && <div className="card">This record is blocked and read-only. It stays visible for history but cannot be selected on new records. Unblock it to edit.</div>}
    <span id="values" />
    {d.unlock && !archived && !d.admin && <div className="ok" role="status"><strong>Unlocked for you until {formatIst(d.unlock.expiresAt)}.</strong> Your approved request covers one saved change to these details.{d.unlock.byAdmin ? '' : ' Anything the Administrator has set stays locked.'}</div>}
    <MasterForm def={publicDef(def)} values={toFormValues(def, row)} action={saveMaster.bind(null, entity, id)} refOptions={d.options} extraField={entity === 'business_type' ? { name: 'sub_type', label: 'Business sub type', value: d.subTypes.find((x: any) => x.status === 'active')?.name ?? '' } : undefined} files={d.files.map((x: any) => ({ id: x.id, kind: x.kind, original_name: x.original_name }))} revision={row.revision} editing submitLabel={rejected ? 'Save and resubmit' : undefined} readOnly={!(d.allowed || d.unlock || d.redo) || archived} />
    {entity === 'client' && d.clientRates && <ClientRates clientId={id} archived={archived} {...d.clientRates} />}
    {d.incentive && <div className="card"><h3 style={{ marginTop: 0 }}>Incentive by month</h3>
      {d.incentive.length === 0 ? <p className="muted">No deliveries recorded for this client yet.</p> : <table><thead><tr><th>Month</th><th className="num">Deliveries</th><th className="num">Tonnes</th><th className="num">Incentive</th><th>Invoice</th></tr></thead><tbody>
        {d.incentive.map((m) => <tr key={m.month}><td>{m.month}</td><td className="num">{m.trips}</td><td className="num">{Number(m.tonnes).toFixed(3)}</td><td className="num">{formatInr(m.amount)}</td><td>{d.incentiveBills[m.month] ? <Link href={`/invoices/${d.incentiveBills[m.month].id}`}>{d.incentiveBills[m.month].invoice_no}</Link> : m.amount <= 0n ? '—' : m.month >= istDate(new Date()).slice(0, 7) ? 'After the month ends' : d.canInvoice ? <ActionForm action={incentiveInvoiceAction.bind(null, id, m.month)} label="Raise invoice" /> : 'Not invoiced'}</td></tr>)}</tbody></table>}</div>}
    {entity === 'client' && <div className="card"><h3 style={{ marginTop: 0 }}>GST treatment</h3><p>{row.gst_pct !== null ? `${Number(row.gst_pct)}% (approved client-specific treatment)` : `${d.defaultGst ?? 'not set'}% (default treatment)`}. Each invoice keeps the treatment it was approved with.</p>
      {d.canGst ? <ActionForm action={clientGstAction.bind(null, id)} label="Save treatment"><input name="gst_pct" defaultValue={row.gst_pct ?? ''} placeholder="Blank = default" aria-label="GST percent" size={8} /><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must></ActionForm> : null}</div>}
    {entity === 'rate_line' && <div className="card"><h3 style={{ marginTop: 0 }}>Approval <span className={`badge ${row.approval_status === 'approved' ? 'good' : row.approval_status === 'rejected' ? 'bad' : 'warn'}`}>{row.approval_status}</span></h3>
      {ratePending && <p className="muted">The Approve and Reject buttons are at the top of this page.</p>}</div>}
    {entity === 'rate_line' && !archived && d.allowed && <p><Link href={`/masters/rate_line/new?supersedes=${id}`}>Create a revision of this rate line →</Link> </p>}
    {(d.allowed || d.canDelete) && <div className="card" id="remove"><h3>{!d.allowed ? 'Delete' : archived ? 'Unblock' : d.canDelete ? 'Block or delete' : 'Block'}</h3>{!d.allowed ? null : archived
      ? <ActionForm action={archiveAction.bind(null, entity, id, false)} label="Unblock" />
      : <ActionForm action={archiveAction.bind(null, entity, id, true)} label="Block" danger>{d.admin ? <input name="reason" placeholder="Reason (optional)" aria-label="Reason" /> : <Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must>}</ActionForm>}
      {d.canDelete && <ActionForm action={deleteRecordAction.bind(null, entity, id)} label="Delete permanently" danger><label className="chk"><input type="checkbox" required /> Yes, delete this</label></ActionForm>}</div>}
    <span id="approvals" />
    {entity === 'vendor' && (!notApproved || row.placement_reason) && <div className="card"><h3 style={{ marginTop: 0 }}>Vendor approval</h3>
      {notApproved ? null : approval}
      {row.placement_reason && <p className="muted">Last reason: {row.placement_reason}</p>}</div>}
    {entity === 'vendor' && <div className="card" id="kyc"><h3 style={{ marginTop: 0 }}>KYC <span className={`badge ${row.kyc_status === 'verified' ? 'good' : row.kyc_status === 'rejected' ? 'bad' : 'warn'}`}>{row.kyc_status}</span></h3>
      <p className="muted">{row.kyc_status === 'verified' ? 'Verified.' : !d.pan ? 'Finance and Invoicing handle the PAN card and GST certificate.' : row.kyc_status === 'rejected' ? 'Rejected. Correct the details or attach a corrected copy above, then press “Save and resubmit”; it goes back to the KYC check.' : kycFiles.length ? `${kycFiles.length} document(s) attached. Uploading does not verify by itself: Finance or the Administrator opens them, then presses the button below.` : `No document attached yet. Attach the ${proof} beside its field above and save, then verify.`} The vendor can be approved only after KYC is verified.{row.kyc_note ? ` Last note: ${row.kyc_note}` : ''}</p>
      {row.kyc_status !== 'verified' && kycFiles.length > 0 && <p>Documents: {kycFiles.map((x: any) => <span key={x.id}><a href={`/api/attachments/${x.id}`}>{x.original_name}</a> </span>)}</p>}
      {row.kyc_status !== 'verified' && !d.canKyc && <p className="muted">A Finance Head or the Administrator verifies KYC on this page.</p>}
      {d.canKyc ? <ActionForm action={kycAction.bind(null, id)} label="Save KYC status"><select name="status" defaultValue={row.kyc_status === 'pending' ? 'verified' : row.kyc_status} aria-label="KYC status"><option value="pending">Pending</option><option value="verified">Verified</option><option value="rejected">Rejected</option></select><input name="reason" placeholder="Reason (required to reject)" aria-label="KYC reason" /></ActionForm> : null}</div>}
    {entity === 'vendor' && d.gst.length > 0 && <div className="card"><h3 style={{ marginTop: 0 }}>GST history</h3><table><thead><tr><th>Revision</th><th>Registered</th>{d.pan && <th>GSTIN</th>}<th>Issues GST bills</th><th>Applicable from</th></tr></thead><tbody>
      {d.gst.map((g: any) => <tr key={g.revision}><td>{g.revision}</td><td>{g.gst_registered === 'true' ? 'Yes' : 'No'}</td>{d.pan && <td>{g.gstin ?? '—'}</td>}<td>{g.gst_billing === 'true' ? 'Yes' : 'No'}</td><td>{g.gst_effective_from ? formatIst(g.gst_effective_from) : '—'}</td></tr>)}</tbody></table></div>}
    {entity === 'petrol_pump' && d.fills.length > 0 && <div className="card"><h3 style={{ marginTop: 0 }}>Diesel issued from this pump</h3>
      <table><thead><tr><th>Trip date</th><th>LR</th><th>Vehicle</th><th>Litres</th><th>Rate / litre</th><th>Amount</th><th>Advance</th></tr></thead><tbody>{d.fills.map((x: any, n: number) => <tr key={n}><td>{x.d}</td><td><Link href={`/trips/${x.trip_id}?tab=advances`}>{x.lr_no}</Link></td><td>{x.vehicle}</td><td>{x.litres}</td><td>{x.rate ? formatInr(x.rate) : '—'}</td><td>{formatInr(x.amount)}</td><td>{ADVANCE_LABEL[x.status] ?? x.status}</td></tr>)}</tbody></table></div>}
    {entity === 'petrol_pump' && <div className="card"><h3 style={{ marginTop: 0 }}>Dated discount per litre</h3>
      <p className="meta">Current default: {formatInr(row.discount_paise)}</p>
      {d.discounts.length > 0 && <table><thead><tr><th>From</th><th>Discount / litre</th><th>Reason</th></tr></thead><tbody>{d.discounts.map((x: any) => <tr key={x.effective_from}><td>{x.effective_from}</td><td>{formatInr(x.discount_paise)}</td><td>{x.reason ?? ''}</td></tr>)}</tbody></table>}
      {d.allowed ? <ActionForm action={pumpDiscountAction.bind(null, id)} label="Add dated discount"><Must><input name="effective_from" type="date" aria-label="Applies from" required /></Must><Must><input name="discount" inputMode="decimal" placeholder="₹ per litre" aria-label="Discount per litre" required /></Must><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm> : null}</div>}
    {entity === 'vendor' && <div className="card"><h3 style={{ marginTop: 0 }}>Beneficiary bank</h3>
      {d.files.some((x: any) => x.kind === 'bank_proof') && <p>Proof: {d.files.filter((x: any) => x.kind === 'bank_proof').map((x: any) => <a key={x.id} href={`/api/attachments/${x.id}`}>{x.original_name} </a>)}</p>}
      {d.bank ? <p>{d.bank.account_holder} · {d.bank.bank_name} · {d.bank.account_type} · IFSC {d.bank.ifsc} · A/C <code>{d.bank.account_number}</code> {d.bank.masked && <span className="badge">masked</span>} <span className="muted">(revision {d.bank.revision})</span></p> : <p className="muted">No bank details yet.</p>}
      {d.canBank ? <ActionForm action={bankAction.bind(null, id)} label={d.bank ? 'Replace bank details' : 'Save bank details'}>
        <input name="expected_revision" type="hidden" value={d.bank?.revision ?? ''} />
        <Must><input name="account_holder" placeholder="Account holder" aria-label="Account holder" required /></Must><Must><input name="account_number" placeholder="Account number" aria-label="Account number" autoComplete="off" required /></Must>
        <Must><input name="ifsc" placeholder="IFSC" aria-label="IFSC" required /></Must><Must><input name="bank_name" placeholder="Bank name" aria-label="Bank name" required /></Must>
        <Must><select name="account_type" aria-label="Account type">{['current', 'savings', 'cash_credit', 'overdraft', 'other'].map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select></Must>
        <label className="f">Cancelled cheque or bank proof<input type="file" name="file.bank_proof" accept=".pdf,.png,.jpg,.jpeg" /></label></ActionForm>
        : null}</div>}
    <h3 id="history">Change history</h3>
    <div className="scrollx"><table className="stacked cardrows"><thead><tr><th>When (IST)</th><th>Who</th><th>Action</th><th>Rev</th><th>Reason</th></tr></thead><tbody>
      {d.hist.map((h, i) => <tr key={i}><td data-label="When">{formatIst(h.at)}</td><td data-label="Who">{h.full_name ?? 'system'}</td><td data-label="Action">{h.action === 'archive' ? 'blocked' : h.action === 'restore' ? 'unblocked' : `${h.action}${h.from_state ? ` ${h.from_state}→${h.to_state}` : ''}`}</td><td data-label="Rev">{h.revision}</td><td data-label="Reason">{h.reason ?? '—'}</td></tr>)}</tbody></table></div></>);
}
