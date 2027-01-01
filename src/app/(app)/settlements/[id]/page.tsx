import { Must } from '@/components/Must';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { getSettlement, CARRY_LABEL, type CarryKind } from '@/lib/settlements';
import { formatInr } from '@/lib/money';
import { istDate } from '@/lib/time';
import { PageHead, Pill, Stats, Panel } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { settlementStep, paymentReturnStep } from '@/app/actions-p4';

export default async function SettlementPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { id } = await params; const { tab: wantTab } = await searchParams;
  const d = await runOrDenied(async (db, a) => ({ me: isAdmin(a) ? '' : a.employeeId, s: await getSettlement(db, a, id), approve: can(a, 'settlement.approve'), prepare: can(a, 'settlement.prepare'), pay: can(a, 'settlement.pay'), hold: can(a, 'settlement.hold'),
    vendors: can(a, 'settlement.approve') ? (await db.query(`select id, name from vendors where status='active' order by name`)).rows : [] }));
  if (d === null) return <Denied />; if (!d) notFound();
  const tab = ['overview', 'calculation', 'lrs', 'payments', 'all'].includes(wantTab ?? '') ? wantTab! : 'overview'; const on = (k: string) => tab === 'all' || tab === k;
  const { s } = d; const today = istDate(new Date()); const step = (k: string) => settlementStep.bind(null, id, k); const iso = (x: unknown) => (x ? String(x).slice(0, 10) : '—');
  const pay = (k: string, label: string, amt: string) => <ActionForm action={step(k)} label={label}><label className="f"><Must>UTR</Must><input name="utr" /></label><label className="f"><Must>Paid on</Must><input name="paid_on" type="date" defaultValue={today} max={today} /></label><label className="f"><Must>Amount ₹ (full: {(Number(amt) / 100).toFixed(2)})</Must><input name="amount" /></label></ActionForm>;
  const baseDue = big(s.base_outstanding_paise); const gstTotal = big(s.gst_paise); const gstDue = big(s.gst_outstanding_paise);
  const steps: [string, boolean, string][] = [
    ['Prepared (Billing)', true, `${s.lines.length} LR(s) frozen`],
    ['Approved (Finance)', s.status !== 'prepared' && s.status !== 'cancelled', s.status === 'prepared' ? 'Waiting for Finance' : 'Frozen'],
    ['Non-GST paid', s.status === 'approved' && baseDue === 0n, baseDue === 0n ? 'Paid' : `${formatInr(baseDue)} to pay`],
    ['GSTR-2B verified', !!s.gst_verification || gstTotal === 0n, gstTotal === 0n ? 'No GST' : s.gst_verification ? `Period ${s.gst_verification.gstr2b_period}` : 'Finance verifies the vendor invoice'],
    ['GST paid', s.status === 'approved' && gstTotal > 0n && !!s.gst_verification && gstDue === 0n || gstTotal === 0n && s.status === 'approved', gstDue === 0n ? 'Paid' : `${formatInr(gstDue)} to pay`],
  ];
  const current = steps.findIndex((x) => !x[1]);
  const next = s.status === 'cancelled' ? 'Cancelled: nothing to do' : s.hold_reason ? 'On hold: Finance releases the hold before paying' : s.status === 'prepared' ? (d.approve && s.prepared_by !== d.me ? 'Approve and freeze, or cancel the draft' : 'Waiting for Finance approval') : baseDue > 0n ? 'Pay the non-GST amount' : gstTotal > 0n && !s.gst_verification ? 'Verify the vendor invoice in GSTR-2B' : gstDue > 0n ? 'Pay GST' : 'Nothing: fully paid';
  return (<>
    <p className="back"><Link href="/settlements">← All settlements</Link></p>
    <PageHead title={`Settlement ${s.settlement_no}`} meta={`${s.vendor_name} · ${s.month} · ${s.status}`} />
    {s.hold_reason && <p role="alert" className="err">On hold: {s.hold_reason}</p>}
    <Stats items={[{ label: 'Non-GST payable', value: formatInr(s.base_payable_paise), hint: `outstanding ${formatInr(baseDue)}` }, { label: 'GST payable', value: formatInr(gstTotal), hint: s.gst_verification ? `outstanding ${formatInr(gstDue)}` : 'after GSTR-2B verification' }, { label: 'Due', value: iso(s.due_date) }, { label: 'Status', value: <Pill tone={s.payment_status === 'paid' ? 'good' : s.hold_reason ? 'bad' : 'warn'}>{s.hold_reason ? 'On hold' : String(s.payment_status).replaceAll('_', ' ').replace('gst', 'GST')}</Pill> }]} />
    <div className="next" role="status"><strong>Next:</strong> {next}</div>
    <ol className="steps" aria-label="Settlement trail">{steps.map(([label, done, note], n) => <li key={label} className={done ? 'done' : n === current ? 'current' : ''} aria-current={n === current ? 'step' : undefined}><strong>{label}</strong><span className="state">{done ? 'Done' : n === current ? 'Next' : 'Later'}</span><span className="muted">{note}</span></li>)}</ol>
    <nav className="tabs" aria-label="Settlement sections">{[['overview', 'Actions'], ['calculation', 'Calculation'], ['lrs', 'Source LRs'], ['payments', 'Payments and UTRs']].map(([k, l]) => <Link key={k} href={`/settlements/${s.id}?tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}</Link>)}</nav>
    {on('overview') && <>
    {s.status === 'prepared' && d.approve && s.prepared_by === d.me && <p className="note">You prepared this settlement, so someone else must approve it.</p>}
    {s.status === 'prepared' && d.approve && s.prepared_by !== d.me && <ActionForm action={step('approve')} label="Approve and freeze"><label className="f">Beneficiary (only if different)<select name="beneficiary_id"><option value="">Keep {s.beneficiary_name}</option>{d.vendors.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><label className="f">Reason for a different beneficiary<input name="reason" /></label></ActionForm>}
    {s.status === 'prepared' && (d.approve || d.prepare && s.prepared_by === d.me) && <ActionForm action={step('cancel')} label="Cancel draft" danger><label className="f"><Must>Reason</Must><input name="reason" /></label></ActionForm>}
    {s.status === 'approved' && d.pay && (baseDue > 0n || gstTotal > 0n && gstDue > 0n || (gstTotal > 0n && !s.gst_verification)) && <div className="card">
      {big(s.base_outstanding_paise) > 0n && pay('pay_base', 'Record non-GST payment', s.base_outstanding_paise)}
      {big(s.gst_paise) > 0n && !s.gst_verification && !d.approve && <p className="muted">The Finance Head verifies the vendor invoice in GSTR-2B before GST is paid.</p>}
      {big(s.gst_paise) > 0n && !s.gst_verification && d.approve && <ActionForm action={step('verify_gst')} label="Verify vendor invoice in GSTR-2B"><label className="f"><Must>Vendor invoice no.</Must><input name="vendor_invoice_no" /></label><label className="f"><Must>Invoice date</Must><input name="vendor_invoice_date" type="date" max={today} /></label><label className="f"><Must>Vendor GSTIN</Must><input name="vendor_gstin" /></label><label className="f"><Must>GSTR-2B period</Must><input name="gstr2b_period" type="month" /></label><label className="f"><Must>GST on invoice ₹</Must><input name="gst_amount" /></label></ActionForm>}
      {s.gst_verification && big(s.gst_outstanding_paise) > 0n && pay('pay_gst', 'Record GST payment', s.gst_outstanding_paise)}</div>}
    {s.status === 'approved' && d.hold && s.payment_status !== 'paid' && (s.hold_reason ? <ActionForm action={step('release')} label="Release hold" /> : <ActionForm action={step('hold')} label="Place hold"><label className="f"><Must>Reason</Must><input name="reason" /></label></ActionForm>)}
    {s.status === 'approved' && s.payment_status === 'paid' && <p className="ok">Fully paid. Nothing is left to do here; see Payments and UTRs for the record.</p>}
    {(s.status === 'cancelled' || (s.status === 'approved' && !d.pay && !d.hold) || (s.status === 'prepared' && !d.approve && !(d.prepare && s.prepared_by === d.me))) && <p className="muted">No action is available to your role on this settlement.</p>}
    </>}
    {on('calculation') && <Panel title="Calculation">
    <div><p>GST-billing vendor: <strong>{s.vendor_name}</strong> · Beneficiary (Finance-selected payee): <strong>{s.beneficiary_name}</strong>{s.beneficiary_reason && ` (${s.beneficiary_reason})`} · Due {iso(s.due_date)} · Payment status: <Pill tone={s.payment_status === 'paid' ? 'good' : 'warn'}>{String(s.payment_status).replaceAll('_', ' ')}</Pill></p>
      <div className="scrollx"><table><tbody>
        <tr><td>Approved vendor cost</td><td className="num">{formatInr(s.cost_paise)}</td></tr><tr><td>Approved extras</td><td className="num">{formatInr(s.extras_paise)}</td></tr><tr><td>Recoveries</td><td className="num">−{formatInr(s.recoveries_paise)}</td></tr>
        <tr><td>Advance paid: bank</td><td className="num">−{formatInr(s.advance_bank_paise)}</td></tr><tr><td>Advance paid: diesel</td><td className="num">−{formatInr(s.advance_diesel_paise)}</td></tr><tr><td>Extras already paid</td><td className="num">−{formatInr(s.extras_paid_paise)}</td></tr>
        <tr><td><strong>Balance before other deductions</strong></td><td className="num"><strong>{formatInr(s.balance_before_deductions_paise)}</strong></td></tr>
        <tr><td>TDS ({s.tds_pct ?? '—'}% from Vendor Master)</td><td className="num">−{formatInr(s.tds_paise)}</td></tr><tr><td>Onboarding advance recovery</td><td className="num">−{formatInr(s.onboarding_recovery_paise)}</td></tr>
        {s.carries.map((x: any) => <tr key={`${x.trip_id}${x.kind}`}><td>Brought forward from <Link href={`/trips/${x.trip_id}`}>{x.lr_no}</Link><div className="muted">{big(x.amount_paise) < 0n ? 'Given back: taken earlier, no longer owed' : CARRY_LABEL[x.kind as CarryKind]}</div></td><td className="num">{big(x.amount_paise) < 0n ? `+${formatInr(-big(x.amount_paise))}` : `−${formatInr(x.amount_paise)}`}</td></tr>)}
        <tr><td><strong>Non-GST payable</strong></td><td className="num"><strong>{formatInr(s.base_payable_paise)}</strong> (outstanding {formatInr(s.base_outstanding_paise)})</td></tr>
        <tr><td>GST payable ({s.gst_pct ?? '—'}%) {s.gst_verification ? `· verified in GSTR-2B ${s.gst_verification.gstr2b_period}` : '· not yet verified'}</td><td className="num">{formatInr(s.gst_paise)} (outstanding {formatInr(s.gst_outstanding_paise)})</td></tr></tbody></table></div>
      </div>
    </Panel>}
    {on('lrs') && <>
    <Panel title="Source LRs" sub="Each LR passed the issued-and-posted invoice gate, the POD gate and the month rules before it was frozen into this settlement."><div className="scrollx"><table className="cardrows"><thead><tr><th>LR</th><th className="num">Cost</th><th className="num">Extras</th><th className="num">Recoveries</th><th className="num">Bank</th><th className="num">Diesel</th></tr></thead><tbody>
      {s.lines.map((l: any) => <tr key={l.id}><td><Link href={`/trips/${l.trip_id}`}>{l.lr_no}</Link></td><td className="num">{formatInr(l.vendor_cost_paise)}</td><td className="num">{formatInr(l.extras_paise)}</td><td className="num">{formatInr(l.recoveries_paise)}{Number(l.shortage_paise) > 0 && <div className="muted">shortage or damage {formatInr(l.shortage_paise)}</div>}{Number(l.advance_discount_paise) > 0 && <div className="muted">advance discount {formatInr(l.advance_discount_paise)}</div>}</td><td className="num">{formatInr(l.advance_bank_paise)}</td><td className="num">{formatInr(l.advance_diesel_paise)}</td></tr>)}</tbody></table></div></Panel>
    </>}
    {on('payments') && <>
    <Panel title="Payments and UTRs"><div className="scrollx"><table className="cardrows"><thead><tr><th>Part</th><th>UTR</th><th>Paid on</th><th className="num">Amount</th><th>Status</th></tr></thead><tbody>{s.payments.map((p: any) => <tr key={p.id}><td>{p.leg === 'base' ? 'Non-GST' : 'GST'}</td><td>{p.utr}</td><td>{iso(p.paid_on)}</td><td className="num">{formatInr(p.amount_paise)}</td><td>
      {p.status === 'returned' ? <><Pill tone="bad">Returned</Pill><div className="muted">{p.return_reason}</div></> : p.return_requested_by ? <><Pill tone="warn">Return reported</Pill><div className="muted">{p.return_reason}</div>
        {d.approve && p.return_requested_by !== d.me ? <div className="actions"><ActionForm action={paymentReturnStep.bind(null, s.id, p.id, 'approve')} label="Confirm return" danger /><ActionForm action={paymentReturnStep.bind(null, s.id, p.id, 'reject')} label="Keep as paid" /></div> : <div className="muted">A different person confirms it with the bank.</div>}</>
        : <><Pill tone="good">Paid</Pill>{d.pay && <details><summary>The bank returned it</summary><ActionForm action={paymentReturnStep.bind(null, s.id, p.id, 'report')} label="Report return" danger><Must><input name="reason" placeholder="Reason from the bank" aria-label="Reason" /></Must></ActionForm></details>}</>}</td></tr>)}{!s.payments.length && <tr><td colSpan={5} className="muted">None recorded.</td></tr>}</tbody></table></div></Panel>
    </>}
  </>);
}
const big = (v: unknown) => BigInt(String(v ?? 0));
