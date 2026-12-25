import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { getTrip, tripBlockers, managersOf, STATUS_LABEL } from '@/lib/trips';
import { advanceContext, ADVANCE_LABEL } from '@/lib/advances';
import { listAttachments } from '@/lib/files';
import { formatInr } from '@/lib/money';
import { formatIst } from '@/lib/time';
import { MANDATORY, CHARGES } from '@/lib/masters/registry';
import { ActionForm } from '@/components/MasterForm';
import { Attachments } from '@/components/Attachments';
import { TripBilling } from '@/components/TripBilling';
import { getDelivery } from '@/lib/delivery';
import { listAdjustments } from '@/lib/adjustments';
import { tripStep, advanceSaveAction, advanceStep, reimbursableAction } from '@/app/actions-p2';

const FIELD_LABEL: Record<string, string> = { vehicle_id: 'Vehicle', client_id: 'Client', route_id: 'Route', driver_id: 'Driver' };
const money = (p: any) => formatInr(p ?? 0);

export default async function TripPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ back?: string }> }) {
  const { id } = await params; const { back } = await searchParams;
  const d = await runOrDenied(async (db, a) => {
    const g = await getTrip(db, a, id); const b = await tripBlockers(db, a, id);
    const billing = g.trip.status === 'issued' ? { g: await getDelivery(db, a, id), adj: await listAdjustments(db, a, id) } : null;
    return { ...g, billing, blockers: b, adv: await advanceContext(db, a, id), files: await listAttachments(db, a, 'trip', id), me: a.employeeId, managers: await managersOf(db, a.employeeId), vendors: can(a, 'advance.payee') ? (await db.query(`select id, name from vendors where status='active' order by name`)).rows : [],
      can: { cap: can(a, 'trip.cap.exception'), fixed: can(a, 'fixed.amount'), payee: can(a, 'advance.payee'), utr: can(a, 'advance.utr'), create: can(a, 'trip.create'), submit: can(a, 'trip.submit'), review: can(a, 'trip.review'), head: can(a, 'trip.missing.head'), final: can(a, 'trip.missing.final'), fin: can(a, 'trip.financials.view'), evidence: can(a, 'trip.evidence'), delivery: can(a, 'delivery.record'), pod: can(a, 'pod.record'), podReview: can(a, 'pod.review'), adjPropose: can(a, 'adjustment.propose'), adjReview: can(a, 'adjustment.review'), adjAdmin: can(a, 'adjustment.admin'), adjPay: can(a, 'adjustment.pay'), gstin: can(a, 'invoice.create'), correction: can(a, 'correction.request'), request: can(a, 'advance.request'), afin: can(a, 'advance.finance'), amgr: can(a, 'advance.manager'), aadm: can(a, 'advance.admin') } };
  });
  if (!d) return <Denied />;
  const { trip: t, names: n, can: c, blockers: bl, adv } = d; const q = bl.quote;
  const mine = t.created_by === d.me;
  const step = (s: string, label: string, danger = false, reason = false) => (<ActionForm key={s} action={tripStep.bind(null, t.id, s)} label={label} danger={danger}>{reason && <input name="reason" placeholder="Reason (required)" aria-label="Reason" />}</ActionForm>);
  const advStep = (s: string, label: string, danger = false, reason = false) => (<ActionForm key={s} action={advanceStep.bind(null, adv!.advance!.id, t.id, s)} label={label} danger={danger}>{reason && <input name="reason" placeholder="Reason" aria-label="Reason" />}</ActionForm>);
  const A = adv?.advance;
  return (<>
    <p><Link href={back ? decodeURIComponent(back) : '/trips'}>← Back to trips</Link></p>
    <h2>{t.lr_no ?? `Draft ${t.hard_lr_ref}`} <span className={`badge ${t.status === 'issued' ? 'good' : t.status.includes('returned') ? 'bad' : 'warn'}`}>{STATUS_LABEL[t.status]}</span></h2>
    <div className="next"><strong>Next:</strong> {d.next.label}{d.next.role && <> — responsible: <strong>{d.next.role}</strong></>}</div>
    {Object.entries(bl.fields).map(([k, m]) => <div key={k} className="blocker" role="alert"><strong>{FIELD_LABEL[k] ?? k}:</strong> {m}</div>)}
    {t.review_level && ['requisition_submitted', 'trip_submitted'].includes(t.status) && <p className="muted">Review is with {t.review_level === 'manager' ? 'the reporting manager' : t.review_level === 'operations_head' ? 'the Operations Head' : 'the Administrator'}.</p>}
    {q?.warnings?.map((w) => <div key={w.code} className="muted" role="status"><strong>Note:</strong> {w.message}</div>)}
    {q?.fixedNoLrPrice && <p className="muted">Fixed LR: no per-LR price. {t.fixed_vendor_amount_paise ? `Finance-approved vendor amount ${money(t.fixed_vendor_amount_paise)}.` : 'Finance must approve the vendor amount before the advance.'}</p>}
    {q && !q.ok && t.status !== 'issued' && q.blockers.map((b) => <div key={b.code} className="blocker" role="alert"><strong>Quote:</strong> {b.message}</div>)}

    <div className="split"><div className="main-col">
    <div className="card"><h3 style={{ marginTop: 0 }}>Trip</h3>
      <dl className="kv">
        <dt>Trip number</dt><dd>{t.trip_no ?? '— (issued after final review)'}</dd><dt>LR number</dt><dd>{t.lr_no ?? '—'}</dd><dt>Hard-copy LR</dt><dd>{t.hard_lr_ref}</dd>
        <dt>Client</dt><dd>{n.client}</dd><dt>Route</dt><dd>{n.route}: {n.origin} → {n.destination}</dd><dt>Trip date</dt><dd>{t.trip_date}</dd>
        <dt>Vehicle</dt><dd>{n.vehicle}{bl.fields.vehicle_id && <span className="err"> — {bl.fields.vehicle_id}</span>}</dd><dt>Driver</dt><dd>{n.driver ?? '—'}</dd>
        <dt>Consignee</dt><dd>{t.consignee}</dd><dt>Tonnes</dt><dd>{String(t.tonnes)}</dd>
        <dt>Primary vendor</dt><dd>{n.primary_vendor}</dd><dt>Allocating vendor</dt><dd>{n.allocating_vendor ?? '—'}</dd><dt>GST billing vendor</dt><dd>{n.billing_vendor}</dd>
        {t.missing_reason && <><dt>Missing-trip reason</dt><dd>{t.missing_reason}</dd></>}
        {Object.entries(t.extra ?? {}).map(([k, v]) => <><dt key={`k${k}`}>{MANDATORY.find((m) => m.key === k)?.label ?? k}</dt><dd key={`v${k}`}>{String(v)}</dd></>)}
      </dl>
      {(t.goods as any[]).length > 0 && <table><thead><tr><th>Goods</th><th>Packages</th><th>Gross kg</th><th>Net kg</th></tr></thead><tbody>{(t.goods as any[]).map((g, i) => <tr key={i}><td>{g.description}</td><td>{g.packages}</td><td>{g.gross_kg}</td><td>{g.net_kg}</td></tr>)}</tbody></table>}
      <div className="actions">
        {['draft', 'requisition_returned'].includes(t.status) && c.create && mine && <><Link href={`/trips/new?id=${t.id}`} className="btn">Edit requisition</Link><ActionForm action={tripStep.bind(null, t.id, 'submit_requisition')} label="Submit requisition">{d.managers.length > 1 && <label className="f">Reporting manager<select name="manager_id" defaultValue=""><option value="" disabled>Choose…</option>{d.managers.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}</ActionForm>{step('cancel', 'Cancel draft', true)}</>}
        {t.status === 'requisition_submitted' && c.review && <>{step('approve_requisition', 'Approve into trip draft')}{step('return_requisition', 'Return', true, true)}</>}
        {['trip_draft', 'trip_returned'].includes(t.status) && c.submit && <>{step('submit_trip', 'Submit trip for final review')}</>}
        {t.status === 'trip_submitted' && c.review && <><ActionForm action={tripStep.bind(null, t.id, 'approve_trip')} label="Approve and issue LR"><input type="hidden" name="quote_hash" value={q?.hash ?? ''} />{q?.candidates && <select name="rate_line_id" aria-label="Rate line">{q.candidates.map((x) => <option key={x.id} value={x.id}>{x.line_ref}</option>)}</select>}</ActionForm>{step('return_trip', 'Return', true, true)}</>}
        {t.status === 'missing_head_review' && c.head && <>{step('missing_approve', 'Approve (Operations Head)')}{step('missing_return', 'Return', true, true)}</>}
        {t.status === 'missing_finance_review' && c.final && <><ActionForm action={tripStep.bind(null, t.id, 'missing_approve')} label="Final approve and issue LR"><input type="hidden" name="quote_hash" value={q?.hash ?? ''} />{q?.candidates && <select name="rate_line_id" aria-label="Rate line">{q.candidates.map((x) => <option key={x.id} value={x.id}>{x.line_ref}</option>)}</select>}</ActionForm>{step('missing_return', 'Return', true, true)}</>}
        {['requisition_submitted', 'trip_submitted'].includes(t.status) && (mine || c.review) && t.review_level !== 'administrator' && step('escalate_review', t.review_level === 'manager' ? 'Escalate to Operations Head' : 'Escalate to Administrator', false, true)}
        {c.cap && !['issued', 'cancelled'].includes(t.status) && <ActionForm action={tripStep.bind(null, t.id, 'cap_exception')} label="Approve cost-cap exception"><input name="reason" placeholder="Why the cost may exceed the cap" aria-label="Reason" /></ActionForm>}
        {t.status === 'issued' && c.fixed && q?.fixedNoLrPrice && <ActionForm action={tripStep.bind(null, t.id, 'fixed_amount')} label="Approve vendor amount"><input name="amount" inputMode="decimal" placeholder="Vendor amount ₹" aria-label="Vendor amount" /><input name="note" placeholder="Basis (contract, rental sheet)" aria-label="Basis" /></ActionForm>}
        {t.status === 'issued' && <Link href={`/trips/${t.id}/print`} className="btn">Print LR</Link>}
      </div></div>
    {t.status === 'issued' && adv && <div className="card"><h3 style={{ marginTop: 0 }}>First advance {A && <span className="badge">{ADVANCE_LABEL[A.status]}</span>}</h3>
      {adv.target && <p>Target: <strong>{money(adv.target.target)}</strong> ({adv.target.pct}% · {adv.target.source}).</p>}
      {A && <><table><tbody>
        <tr><td>Diesel {A.diesel_litres} L{A.diesel_rate_paise ? ` × ${money(A.diesel_rate_paise)} (${A.diesel_rate_source})` : ''}</td><td>{money(A.diesel_paise)}</td></tr>
        {[['cash_trf', 'Cash / transfer'], ['fastag', 'FASTag / toll'], ['loading', 'Loading'], ['unloading', 'Unloading'], ['bhatta', 'Driver bhatta'], ['other', 'Other']].map(([k, l]) => <tr key={k}><td>{l}</td><td>{money(A[`${k}_paise`])}</td></tr>)}
        <tr><th>Total</th><th>{money(A.total_paise)}</th></tr><tr><td>Bank part (total − diesel)</td><td>{money(A.bank_paise)}</td></tr><tr><td>Beneficiary</td><td>{d.vendors.find((v: any) => v.id === A.vendor_id)?.name ?? (A.payee_set_by ? 'Chosen by Finance' : 'GST-billing vendor')}</td></tr><tr><td>Pump discount (tracked separately)</td><td>{money(A.diesel_discount_paise)}</td></tr></tbody></table>
        {adv.reimbursables.length > 0 && <><h4>Client-reimbursable actuals (staged for Finance, not posted)</h4><table><tbody>{adv.reimbursables.map((r: any) => <tr key={r.id}><td>{r.kind}</td><td>{money(r.amount_paise)}</td><td><span className="badge">{r.status}</span></td><td>{r.status === 'staged' && c.afin && <><ActionForm action={reimbursableAction.bind(null, r.id, t.id, 'accepted')} label="Accept" /><ActionForm action={reimbursableAction.bind(null, r.id, t.id, 'rejected')} label="Reject" danger /></>}</td></tr>)}</tbody></table></>}
        <div className="actions">
          {['draft', 'returned'].includes(A.status) && adv.mine && advStep('submit', 'Submit to Finance')}
          {['finance_review', 'pending_finance'].includes(A.status) && c.afin && A.requested_by !== d.me && <>{advStep('finance_accept', 'Accept')}{A.status === 'finance_review' && advStep('finance_escalate', 'Escalate to Manager')}{advStep('finance_return', 'Return', true, true)}<span className="muted">Route for your limit: {adv.routing}</span></>}
          {A.status === 'pending_manager' && c.amgr && <>{advStep('manager_approve', 'Approve (Manager)')}{advStep('manager_return', 'Return', true, true)}</>}
          {c.payee && ['draft', 'finance_review', 'pending_manager', 'pending_admin', 'pending_finance', 'approved', 'returned'].includes(A.status) && <ActionForm action={advanceStep.bind(null, A.id, t.id, 'set_payee')} label="Set beneficiary"><label className="f">Pay to<select name="payee_id" defaultValue={A.vendor_id}>{d.vendors.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><input name="reason" placeholder="Reason if different from the GST-billing vendor" aria-label="Reason" /></ActionForm>}
          {c.utr && t.missing_reason && A.status === 'approved' && <ActionForm action={advanceStep.bind(null, A.id, t.id, 'link_utr')} label="Link existing UTR"><input name="utr" placeholder="UTR" aria-label="UTR" /><input type="date" name="paid_on" aria-label="Paid on" /><input name="amount" inputMode="decimal" placeholder="Full bank amount ₹" aria-label="Amount" /></ActionForm>}
          {A.status === 'pending_admin' && c.aadm && <>{advStep('admin_approve', 'Approve (Administrator)')}{advStep('admin_return', 'Return', true, true)}</>}
        </div></>}
      {c.request && (!A || ['draft', 'returned'].includes(A.status)) && <details open={!A}><summary>{A ? 'Revise the advance' : 'Request the advance'}</summary>
        <ActionForm action={advanceSaveAction.bind(null, t.id)} label="Save draft">
          <div className="grid2" style={{ width: '100%' }}>
            {[['cash_trf', 'Cash / transfer ₹'], ['fastag', 'FASTag / toll ₹'], ['loading', 'Loading ₹'], ['unloading', 'Unloading ₹'], ['bhatta', 'Driver bhatta ₹'], ['other', 'Other ₹']].map(([k, l]) => <label className="f" key={k}>{l}<input name={k} inputMode="decimal" /></label>)}
            <label className="f">Diesel litres<input name="diesel_litres" inputMode="decimal" placeholder="0.00" /></label>
            <label className="f">Petrol pump<select name="pump_id"><option value="">None</option>{adv.pumps.map((p: any) => <option key={p.id} value={p.id}>{p.name} — {p.location}</option>)}</select></label>
            <label className="f">Reimbursable toll ₹ (staged, not part of advance)<input name="reimbursable_toll" inputMode="decimal" /></label>
            <label className="f">Basis<select name="basis"><option value="quote">Quote vendor cost</option><option value="actual">Actual vendor amount</option></select></label>
            <label className="f">Actual amount ₹<input name="basis_amount" inputMode="decimal" /></label><label className="f">Reason for actual<input name="basis_reason" /></label>
          </div>
          <button type="submit" name="_intent" value="submit">Save and submit to Finance</button>
        </ActionForm></details>}
      {!A && !c.request && <p className="muted">No advance has been requested yet.</p>}
    </div>}
    {d.billing && <TripBilling t={t} g={d.billing.g} adjustments={d.billing.adj} me={d.me} can={{ delivery: c.delivery, pod: c.pod, podReview: c.podReview, adjPropose: c.adjPropose, adjReview: c.adjReview, adjAdmin: c.adjAdmin, adjPay: c.adjPay, gstin: c.gstin, correction: c.correction }} />}
    </div><aside className="rail" aria-label="Quote, timeline and files">
    {q && c.fin && <div className="card"><h3 style={{ marginTop: 0 }}>Quote {t.status === 'issued' ? '(frozen at issue)' : '(live, not yet issued)'}</h3>
      {q.rate ? <p>Rate <strong>{q.rate.line_ref}</strong> revision {q.rate.revision} · policy source: {q.policySource.rate} · vendor cost mode: {q.policySource.vendorCostMode} · advance %: {q.policySource.advance}</p> : <p className="muted">No rate selected.</p>}
      <table><tbody><tr><td>Base freight</td><td>{money(q.components.base)}</td></tr>
        {Object.entries(q.components.charges).map(([k, v]) => <tr key={k}><td>{CHARGES.find((x) => x.key === k)?.label} (billed)</td><td>{money(v)}</td></tr>)}
        {Object.entries(q.components.recordedOnly).map(([k, v]) => <tr key={k}><td>{CHARGES.find((x) => x.key === k)?.label} (record only)</td><td>{money(v)}</td></tr>)}
        <tr><th>Revenue</th><th>{money(q.components.revenue)}</th></tr><tr><td>Vendor cost</td><td>{money(q.components.vendorCost)}</td></tr><tr><th>Margin</th><th>{money(q.components.margin)}</th></tr>
        {q.advance && <tr><td>Advance {q.advance.pct}% ({q.advance.source})</td><td>{money(q.advance.target)}</td></tr>}</tbody></table>
      <p className="muted">Quote reference {q.hash}. A rate or charge change after review makes it stale and approval will ask you to review it again.</p></div>}
    <div className="card"><h3 style={{ marginTop: 0 }}>Timeline</h3>
      <ol className="timeline">{d.events.map((e: any) => <li key={e.id}><strong>{e.kind.replace(/_/g, ' ')}</strong> <span className="muted">by {e.actor_name} ({e.actor_role.replace('_', ' ')}) · {formatIst(e.at)}</span>{e.reason && <div>“{e.reason}”</div>}{e.detail?.lrNo && <div>Trip {e.detail.tripNo} · LR {e.detail.lrNo}</div>}</li>)}
        {adv?.events.map((e: any) => <li key={`a${e.id}`}><strong>Advance: {e.kind.replace(/_/g, ' ')}</strong> <span className="muted">by {e.actor_name} · {formatIst(e.at)}</span>{e.reason && <div>“{e.reason}”</div>}{e.detail?.utr && <div>UTR {e.detail.utr} · paid {e.detail.paidOn}</div>}</li>)}
        {d.next.role && <li className="pending"><span className="muted">Pending: {d.next.label} ({d.next.role})</span></li>}</ol></div>
    <Attachments ownerType="trip" ownerId={t.id} items={d.files} kinds={[{ value: 'pod', label: 'POD / delivery evidence' }, { value: 'other', label: 'Other' }]} canUpload={c.evidence && t.status !== 'cancelled'} />
    </aside></div>
  </>);
}
