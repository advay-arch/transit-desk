import { Must } from '@/components/Must';
import { ActionForm } from '@/components/MasterForm';
import { Panel, Pill } from '@/components/ui';
import { formatInr, paiseToRupees } from '@/lib/money';
import { formatIst } from '@/lib/time';
import { POD_LABEL } from '@/lib/delivery';
import { ADJ_LABEL, CATEGORIES } from '@/lib/adjustments';
import { randomUUID } from 'node:crypto';
import { deliveryAction, podAction, podReviewAction, correctionRequestAction, correctionDecideAction, adjustmentProposeAction, adjustmentReviseAction, adjustmentStepAction, billingGstinAction } from '@/app/actions-p3';

/** Delivery, POD and post-delivery charges for one LR. Delivery TAT and POD TAT are shown separately. */
export function TripBilling({ part, t, g, adjustments, corrections, can, me }: { part: 'pod' | 'billing'; t: any; g: any; adjustments: any[]; corrections: any[]; me: string; can: { delivery: boolean; pod: boolean; podReview: boolean; adjPropose: boolean; adjReview: boolean; adjAdmin: boolean; adjPay: boolean; correction: boolean; correctionDecide: boolean; gstin: boolean } }) {
  const d = g.delivery, p = g.pod;
  const tone = p?.status === 'accepted' ? 'good' : p?.status === 'rejected' || p?.status === 'insufficient' ? 'bad' : 'warn';
  return (<>
    {part === 'pod' && <Panel title="Delivery & POD" sub="Actual delivery is recorded here; proof of delivery follows its own deadline.">
      {d ? <dl className="kv"><dt>Delivered</dt><dd>{formatIst(d.delivered_at)} · outcome {d.outcome}</dd>
        <dt>Delivery TAT</dt><dd>{g.deliveryTatDays} day(s) from trip date{g.commitmentDays !== null ? ` · commitment ${g.commitmentDays} day(s)${g.lateVsCommitment ? ' · late' : ' · on time'}` : ''}</dd>
        {d.exception_kind && <><dt>Exception</dt><dd><Pill tone={d.exception_cleared_at ? 'good' : 'bad'}>{d.exception_kind}</Pill> {d.exception_note}{d.exception_cleared_at ? ' (cleared)' : ' — blocks invoicing until cleared'}</dd></>}</dl>
        : <p className="muted">Not delivered yet.{p && <> Forecast: expected delivery {p.base_date}{p.base_source === 'forecast' ? ' (trip date + Delivery TAT)' : ' (no Delivery TAT)'}, POD due {p.due_date ?? '—'}.</>}</p>}
      {corrections.map((x) => <div key={x.id} className="blocker" role="status"><p><strong>{x.target === 'pod' ? 'POD' : 'Delivery'} correction waiting</strong> · asked by {x.requester}: {x.reason}{x.proposed?.delivered_at ? ` · corrected time ${String(x.proposed.delivered_at).replace('T', ' ')}` : ''}</p>
        {can.correctionDecide && x.requested_by !== me ? <div className="actions"><ActionForm action={correctionDecideAction.bind(null, t.id, x.id, 'approve')} label="Approve correction" /><ActionForm action={correctionDecideAction.bind(null, t.id, x.id, 'reject')} label="Reject correction" danger><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason for rejecting" /></Must></ActionForm></div> : <p className="muted">A different person with Finance approval decides it.</p>}</div>)}
      {can.delivery && t.status === 'issued' && !d && <details open><summary>Record delivery</summary>
        <ActionForm action={deliveryAction.bind(null, t.id)} label="Save delivery"><div className="grid2" style={{ width: '100%' }}>
          <label className="f"><Must>Delivered at (IST)</Must><input type="datetime-local" name="delivered_at" required /></label>
          <label className="f">Outcome<select name="outcome" defaultValue="delivered"><option value="delivered">Delivered</option><option value="partial">Partial</option><option value="failed">Failed</option></select></label>
          <label className="f">Exception<select name="exception_kind" defaultValue=""><option value="">None</option><option value="shortage">Shortage</option><option value="damage">Damage</option><option value="other">Other</option></select></label>
          <label className="f">Exception note<input name="exception_note" maxLength={300} /></label></div></ActionForm></details>}
      {d && (d.exception_kind || d.outcome !== 'delivered') && !d.exception_cleared_at && can.podReview && <ActionForm action={podReviewAction.bind(null, t.id, 'clear')} label="Clear exception"><Must><input name="reason" placeholder="Why it is cleared (required)" aria-label="Reason" /></Must></ActionForm>}
      {d && can.correction && <ActionForm action={correctionRequestAction.bind(null, t.id, 'delivery')} label="Request delivery correction"><Must><input name="delivered_at" type="datetime-local" aria-label="Corrected time" /></Must><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must></ActionForm>}
      {d && <>
        <h4>Proof of delivery {p && <Pill tone={tone}>{POD_LABEL[p.status]}</Pill>}</h4>
        {p ? <dl className="kv"><dt>Mode</dt><dd>{p.mode === 'hard' ? 'Hard copy' : 'Soft copy'}</dd>
          <dt>POD window</dt><dd>{p.tat_days} day(s) ({p.tat_source === 'route' ? 'standard for From and To' : p.tat_source}) from {p.base_date} ({p.base_source === 'delivery' ? 'actual delivery' : p.base_source === 'forecast' ? 'expected delivery: trip date + route Delivery TAT' : 'trip date: the no Delivery TAT'}) → due <strong>{p.due_date}</strong>{p.delivery_missing && <Pill tone="warn">Forecast: actual delivery not recorded</Pill>}{p.cutoff_date && <><br /><span className="muted">Vendor F&amp;F cutoff (45 days from actual delivery): {p.cutoff_date}, qualifying on or before this date</span></>}</dd>
          <dt>Received</dt><dd>{p.soft_copy ? `soft proof ${p.received_date ?? ''}` : 'no soft proof'} · {p.physical_received_date ? `hard copy ${p.physical_received_date} (verifier recorded)` : 'no hard copy'}</dd>
          {p.accepted_date && <><dt>Accepted</dt><dd>{p.accepted_date} · service month {p.service_month} → <strong>eligible month {p.eligible_month}</strong>{p.late ? ' (late: moved to receipt month)' : ''}{p.rolled_from_month ? ` · rolled forward from closed month ${p.rolled_from_month}` : ''}</dd></>}
          {g.forfeiture && <><dt>Vendor F&amp;F</dt><dd><Pill tone="bad">Forfeited</Pill> {g.forfeiture.reason}. Invoice eligibility is unaffected; Phase 4 applies this at final settlement.</dd></>}
          {p.review_reason && <><dt>Reviewer note</dt><dd>{p.review_reason}</dd></>}{p.follow_up_comment && <><dt>Follow-up</dt><dd>{p.follow_up_comment}</dd></>}{p.next_action && <><dt>Next action</dt><dd>{p.next_action}{p.next_action_date ? ` · ${String(p.next_action_date instanceof Date ? p.next_action_date.toLocaleDateString('en-CA') : p.next_action_date).slice(0, 10)}` : ''}</dd></>}</dl> : <p className="muted">No POD recorded.</p>}
        {can.correction && p?.status === 'accepted' && <ActionForm action={correctionRequestAction.bind(null, t.id, 'pod')} label="Request POD correction"><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason for POD correction" /></Must></ActionForm>}
        {can.pod && p?.status !== 'accepted' && <details><summary>Record POD receipt</summary>
          <ActionForm action={podAction.bind(null, t.id)} label="Save POD"><div className="grid2" style={{ width: '100%' }}>
            <label className="f"><Must>Reference</Must><input name="reference" maxLength={80} /></label><label className="f"><Must>Soft copy received on</Must><input type="date" name="received_date" /></label>
            <label className="f"><span><input type="checkbox" name="soft_copy" /> Soft proof uploaded</span></label><label className="f">Physical copy received on<input type="date" name="physical_received_date" /></label>
            <label className="f">Follow-up note<input name="follow_up_comment" /></label><label className="f">Next action<input name="next_action" /></label><label className="f">Next action date<input type="date" name="next_action_date" /></label></div></ActionForm></details>}
        {can.podReview && p && ['submitted', 'insufficient', 'rejected'].includes(p.status) && <div className="stack">
          <ActionForm action={podReviewAction.bind(null, t.id, 'accept')} label="Accept POD"><input name="accepted_date" type="date" aria-label="Accepted on (blank = today)" /></ActionForm>
          <ActionForm action={podReviewAction.bind(null, t.id, 'insufficient')} label="Mark insufficient"><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must></ActionForm>
          <ActionForm action={podReviewAction.bind(null, t.id, 'reject')} label="Reject" danger><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must></ActionForm></div>}
      </>}
    </Panel>}
    {part === 'billing' && t.status === 'issued' && can.gstin && <Panel title="Billing GSTIN" sub="An invoice carries one client and one billing GSTIN. The default is the client's GSTIN.">
      <p>{t.billing_gstin ?? 'Client default'}</p>
      <details><summary>Bill this LR under a different GSTIN</summary><ActionForm action={billingGstinAction.bind(null, t.id)} label="Save GSTIN"><Must><input name="billing_gstin" placeholder="15-character GSTIN" aria-label="Billing GSTIN" /></Must><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm></details></Panel>}
    {part === 'billing' && t.status === 'issued' && (can.adjPropose || can.adjReview || can.adjAdmin || can.adjPay) && <Panel title="Post-delivery charges and credits" sub="Billing enters them, Finance verifies against the contract or client approval, and Admin approves any extra the client will not reimburse. Quoted, actual, approved and reconciled amounts stay separate.">
      <table className="cardrows"><thead><tr><th>Item</th><th className="num">Vendor cost</th><th className="num">Expected recovery</th><th className="num">Margin impact</th><th>Status</th><th></th></tr></thead><tbody>
        {adjustments.map((a) => <tr key={a.id}><td>{CATEGORIES.find(([k]) => k === a.category)?.[1] ?? a.category}<div className="muted">{a.reason}</div>
          <div className="muted">Client: {a.client_effect === 'none' ? '—' : `${a.client_effect} ${formatInr(a.client_amount_paise)}`} · Vendor: {a.vendor_effect === 'none' ? '—' : `${a.vendor_effect} ${formatInr(a.vendor_amount_paise)}`}{a.verification_basis ? ` · verified against ${a.verification_basis.replace('_', ' ')}: ${a.verification_ref}` : ''}</div>
          {a.mismatch_paise && a.mismatch_paise !== '0' && <Pill tone="warn">Recovery mismatch {formatInr(a.mismatch_paise)}: stays open for Finance</Pill>}</td>
          <td className="num">{formatInr(a.vendor_cost_paise)}{BigInt(a.paid_paise) > 0n && <div className="muted">paid {formatInr(a.paid_paise)}</div>}</td><td className="num">{formatInr(a.expected_recovery_paise)}</td><td className="num">{formatInr(a.margin_impact_paise)}</td>
          <td><Pill tone={a.status === 'approved' && !a.awaiting_admin ? 'good' : a.status === 'rejected' ? 'bad' : 'warn'}>{a.awaiting_admin ? 'Awaiting Admin approval' : ADJ_LABEL[a.status]}</Pill>{a.review_reason && <div className="muted">{a.review_reason}</div>}</td>
          <td>{can.adjPropose && a.status === 'returned' && (!me || a.proposed_by === me) && <details><summary>Revise and resubmit</summary>
            <ActionForm action={adjustmentReviseAction.bind(null, t.id, a.id)} label="Resubmit"><div className="grid2" style={{ width: '100%' }}>
              <label className="f"><Must>Category</Must><select name="category" defaultValue={a.category}>{CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
              <label className="f">Client side<select name="client_effect" defaultValue={a.client_effect}><option value="none">None</option><option value="charge">Charge the client</option><option value="credit">Credit the client</option></select></label>
              <label className="f">Client amount ₹<input name="client_amount" inputMode="decimal" defaultValue={BigInt(a.client_amount_paise) > 0n ? paiseToRupees(a.client_amount_paise) : ''} /></label>
              <label className="f">Vendor side<select name="vendor_effect" defaultValue={a.vendor_effect}><option value="none">None</option><option value="charge">Charge by vendor</option><option value="recovery">Recover from vendor</option></select></label>
              <label className="f">Vendor amount ₹<input name="vendor_amount" inputMode="decimal" defaultValue={BigInt(a.vendor_amount_paise) > 0n ? paiseToRupees(a.vendor_amount_paise) : ''} /></label>
              <label className="f">Actual ₹ (if known)<input name="actual" inputMode="decimal" defaultValue={a.actual_paise ? paiseToRupees(a.actual_paise) : ''} /></label>
              <label className="f"><Must>Reason</Must><input name="reason" defaultValue={a.reason ?? ''} /></label><label className="f">Evidence reference<input name="evidence_ref" defaultValue={a.evidence_ref ?? ''} /></label>
              <input type="hidden" name="payer" value={a.payer ?? ''} /><input type="hidden" name="liable" value={a.liable ?? ''} />
              <label className="f"><span><input type="checkbox" name="is_additional" defaultChecked={a.is_additional} /> Separate extra amount</span></label>
              <label className="f"><span><input type="checkbox" name="advance_linked" defaultChecked={a.advance_linked} /> Pay it with the advance</span></label></div></ActionForm></details>}
            {can.adjReview && a.status === 'proposed' && a.proposed_by !== me && <div className="stack">
            <ActionForm action={adjustmentStepAction.bind(null, t.id, a.id, 'approve')} label="Verify and approve"><select name="basis" aria-label="Verified against"><option value="contract">Contract</option><option value="client_approval">Client approval</option></select><input name="ref" placeholder="Contract clause / approval ref" aria-label="Reference" /></ActionForm>
            <ActionForm action={adjustmentStepAction.bind(null, t.id, a.id, 'return')} label="Return"><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm>
            <ActionForm action={adjustmentStepAction.bind(null, t.id, a.id, 'reject')} label="Reject" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm></div>}
            {can.adjAdmin && a.awaiting_admin && a.proposed_by !== me && <ActionForm action={adjustmentStepAction.bind(null, t.id, a.id, 'admin')} label="Approve unreimbursed extra"><Must><input name="reason" placeholder="Why the company bears it" aria-label="Reason" /></Must></ActionForm>}
            {can.adjPay && a.status === 'approved' && a.vendor_effect === 'charge' && !a.awaiting_admin && BigInt(a.paid_paise) < BigInt(a.vendor_cost_paise) && <ActionForm action={adjustmentStepAction.bind(null, t.id, a.id, 'pay')} label="Record payment"><input type="hidden" name="request_key" value={`pay-${randomUUID()}`} /><Must><input name="amount" inputMode="decimal" placeholder="₹" aria-label="Amount paid" /></Must><select name="channel" aria-label="Paid with"><option value="final_settlement">Final settlement</option>{a.advance_linked && <option value="advance">With the advance</option>}</select><input name="reference" placeholder="Reference" aria-label="Reference" /></ActionForm>}
            {can.adjReview && a.status === 'approved' && a.vendor_effect === 'recovery' && a.reconciled_paise === null && <ActionForm action={adjustmentStepAction.bind(null, t.id, a.id, 'reconcile')} label="Reconcile"><Must><input name="recovered" inputMode="decimal" placeholder="Recovered ₹" aria-label="Recovered amount" /></Must></ActionForm>}</td></tr>)}
        {!adjustments.length && <tr><td colSpan={6} className="muted">None.</td></tr>}</tbody></table>
      {can.adjPropose && <details><summary>Propose a charge or credit</summary>
        <ActionForm action={adjustmentProposeAction.bind(null, t.id)} label="Send for Finance review"><div className="grid2" style={{ width: '100%' }}>
          <label className="f"><Must>Category</Must><select name="category">{CATEGORIES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
          <label className="f">Client side<select name="client_effect" defaultValue="none"><option value="none">None</option><option value="charge">Charge the client</option><option value="credit">Credit the client</option></select></label>
          <label className="f">Client amount ₹<input name="client_amount" inputMode="decimal" /></label>
          <label className="f">Vendor side<select name="vendor_effect" defaultValue="none"><option value="none">None</option><option value="charge">Charge by vendor</option><option value="recovery">Recover from vendor</option></select></label>
          <label className="f">Vendor amount ₹<input name="vendor_amount" inputMode="decimal" /></label><label className="f">Actual ₹ (if known)<input name="actual" inputMode="decimal" /></label>
          <label className="f"><Must>Reason</Must><input name="reason" /></label><label className="f">Evidence reference (needed for damage/shortage)<input name="evidence_ref" /></label>
          <label className="f"><span><input type="checkbox" name="is_additional" /> Separate extra amount (not the unloading already in the LR)</span></label>
          <label className="f"><span><input type="checkbox" name="advance_linked" /> Pay it with the advance (the advance percentage is not changed)</span></label></div></ActionForm></details>}
    </Panel>}
  </>);
}
