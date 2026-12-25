import { notFound } from 'next/navigation';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { getSettlement } from '@/lib/settlements';
import { formatInr } from '@/lib/money';
import { PageHead, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { settlementStep } from '@/app/actions-p4';

export default async function SettlementPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await runOrDenied(async (db, a) => ({ s: await getSettlement(db, a, id), approve: can(a, 'settlement.approve'), prepare: can(a, 'settlement.prepare'), pay: can(a, 'settlement.pay'), hold: can(a, 'settlement.hold'),
    vendors: can(a, 'settlement.approve') ? (await db.query(`select id, name from vendors where status='active' order by name`)).rows : [] }));
  if (d === null) return <Denied />; if (!d) notFound();
  const { s } = d; const step = (k: string) => settlementStep.bind(null, id, k); const iso = (x: unknown) => (x ? String(x).slice(0, 10) : '—');
  const pay = (k: string, label: string, amt: string) => <ActionForm action={step(k)} label={label}><label className="f">UTR<input name="utr" /></label><label className="f">Paid on<input name="paid_on" type="date" /></label><label className="f">Amount ₹ (full: {(Number(amt) / 100).toFixed(2)})<input name="amount" /></label></ActionForm>;
  return (<>
    <PageHead title={`Settlement ${s.settlement_no}`} desc={`${s.vendor_name} · ${s.month} · ${s.status}`} action={<Link href="/settlements" className="btn">All settlements</Link>} />
    {s.hold_reason && <p role="alert" className="err">On hold: {s.hold_reason}</p>}
    <div className="card"><p>GST-billing vendor: <strong>{s.vendor_name}</strong> · Beneficiary (Finance-selected payee): <strong>{s.beneficiary_name}</strong>{s.beneficiary_reason && ` (${s.beneficiary_reason})`} · Due {iso(s.due_date)} · Payment status: <Pill tone={s.payment_status === 'paid' ? 'good' : 'warn'}>{String(s.payment_status).replaceAll('_', ' ')}</Pill></p>
      <table><tbody>
        <tr><td>Approved vendor cost</td><td className="num">{formatInr(s.cost_paise)}</td></tr><tr><td>Approved extras</td><td className="num">{formatInr(s.extras_paise)}</td></tr><tr><td>Recoveries</td><td className="num">−{formatInr(s.recoveries_paise)}</td></tr>
        <tr><td>Advance paid: bank</td><td className="num">−{formatInr(s.advance_bank_paise)}</td></tr><tr><td>Advance paid: diesel</td><td className="num">−{formatInr(s.advance_diesel_paise)}</td></tr><tr><td>Extras already paid</td><td className="num">−{formatInr(s.extras_paid_paise)}</td></tr>
        <tr><td><strong>Balance before other deductions</strong></td><td className="num"><strong>{formatInr(s.balance_before_deductions_paise)}</strong></td></tr>
        <tr><td>TDS ({s.tds_pct ?? '—'}% from Vendor Master)</td><td className="num">−{formatInr(s.tds_paise)}</td></tr><tr><td>Onboarding advance recovery</td><td className="num">−{formatInr(s.onboarding_recovery_paise)}</td></tr>
        <tr><td><strong>Non-GST payable</strong></td><td className="num"><strong>{formatInr(s.base_payable_paise)}</strong> (outstanding {formatInr(s.base_outstanding_paise)})</td></tr>
        <tr><td>GST payable ({s.gst_pct ?? '—'}%) {s.gst_verification ? `· verified in GSTR-2B ${s.gst_verification.gstr2b_period}` : '· not yet verified'}</td><td className="num">{formatInr(s.gst_paise)} (outstanding {formatInr(s.gst_outstanding_paise)})</td></tr></tbody></table>
      <p className="muted">Maintenance and performance bonuses are deferred and are not part of this settlement.</p></div>
    <h3>LRs</h3><table><thead><tr><th>LR</th><th className="num">Cost</th><th className="num">Extras</th><th className="num">Recoveries</th><th className="num">Bank</th><th className="num">Diesel</th></tr></thead><tbody>
      {s.lines.map((l: any) => <tr key={l.id}><td>{l.lr_no}</td><td className="num">{formatInr(l.vendor_cost_paise)}</td><td className="num">{formatInr(l.extras_paise)}</td><td className="num">{formatInr(l.recoveries_paise)}</td><td className="num">{formatInr(l.advance_bank_paise)}</td><td className="num">{formatInr(l.advance_diesel_paise)}</td></tr>)}</tbody></table>
    <h3>Payments</h3><table><thead><tr><th>Part</th><th>UTR</th><th>Paid on</th><th className="num">Amount</th></tr></thead><tbody>{s.payments.map((p: any) => <tr key={p.id}><td>{p.leg === 'base' ? 'Non-GST' : 'GST'}</td><td>{p.utr}</td><td>{iso(p.paid_on)}</td><td className="num">{formatInr(p.amount_paise)}</td></tr>)}{!s.payments.length && <tr><td colSpan={4} className="muted">None recorded.</td></tr>}</tbody></table>
    {s.status === 'prepared' && d.approve && <ActionForm action={step('approve')} label="Approve and freeze"><label className="f">Beneficiary (only if different)<select name="beneficiary_id"><option value="">Keep {s.beneficiary_name}</option>{d.vendors.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><label className="f">Reason for a different beneficiary<input name="reason" /></label></ActionForm>}
    {s.status === 'prepared' && (d.prepare || d.approve) && <ActionForm action={step('cancel')} label="Cancel draft" danger><label className="f">Reason<input name="reason" /></label></ActionForm>}
    {s.status === 'approved' && d.pay && <div className="card">
      {big(s.base_outstanding_paise) > 0n && pay('pay_base', 'Record non-GST payment', s.base_outstanding_paise)}
      {big(s.gst_paise) > 0n && !s.gst_verification && <ActionForm action={step('verify_gst')} label="Verify vendor invoice in GSTR-2B"><label className="f">Vendor invoice no.<input name="vendor_invoice_no" /></label><label className="f">Invoice date<input name="vendor_invoice_date" type="date" /></label><label className="f">Vendor GSTIN<input name="vendor_gstin" /></label><label className="f">GSTR-2B period<input name="gstr2b_period" type="month" /></label><label className="f">GST on invoice ₹<input name="gst_amount" /></label></ActionForm>}
      {s.gst_verification && big(s.gst_outstanding_paise) > 0n && pay('pay_gst', 'Record GST payment', s.gst_outstanding_paise)}</div>}
    {s.status === 'approved' && d.hold && (s.hold_reason ? <ActionForm action={step('release')} label="Release hold" /> : <ActionForm action={step('hold')} label="Place hold"><label className="f">Reason<input name="reason" /></label></ActionForm>)}
  </>);
}
const big = (v: unknown) => BigInt(String(v ?? 0));
