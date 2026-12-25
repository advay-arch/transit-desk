import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { listSettlements, previewSettlement, overdueVendorBalances } from '@/lib/settlements';
import { formatInr } from '@/lib/money';
import { istDate } from '@/lib/time';
import { PageHead, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { prepareAction, closeMonthAction, onboardingAction } from '@/app/actions-p4';

export default async function Settlements({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const d = await runOrDenied(async (db, a) => ({
    rows: await listSettlements(db, a, { asOf: today, history: sp.history === '1' }), overdue: can(a, 'overdue.vendor') ? await overdueVendorBalances(db, a, today) : [], prepare: can(a, 'settlement.prepare'), fin: can(a, 'settlement.month_close'),
    vendors: (await db.query(`select id, name from vendors where status='active' order by name`)).rows,
    preview: sp.vendor && sp.month ? await previewSettlement(db, a, sp.vendor, sp.month, sp.onb).catch((e) => ({ failed: String(e.message) })) : null }));
  if (!d) return <Denied />;
  const pv: any = d.preview;
  return (<>
    <PageHead title="Vendor settlement" desc="Billing prepares a vendor's month; Finance approves and pays. The non-GST amount can be paid first; GST is payable only after Finance verifies the vendor invoice in GSTR-2B." />
    {d.overdue.length > 0 && <div role="alert" className="card" style={{ borderColor: '#b42318' }}><strong>Overdue vendor balances ({d.overdue.length})</strong>
      <ul>{d.overdue.map((o) => <li key={o.id}><Link href={`/settlements/${o.id}`}>{o.settlement_no}</Link> {o.vendor}: {formatInr(o.overdue_paise)} payable, {o.days_overdue} day(s) past {o.due_date}{o.on_hold && <> · <Pill tone="warn">On hold</Pill> {o.hold_reason}</>}</li>)}</ul></div>}
    <p className="muted">{sp.history === '1' ? <>Showing the current financial year plus the previous two, and anything unresolved. <Link href="/settlements">Back to the latest 15 months</Link></> : <>Showing the latest 15 months and anything unresolved. <Link href="/settlements?history=1">Retrieve History</Link></>}</p>
    <form className="toolbar" action="/settlements" role="search"><select name="vendor" defaultValue={sp.vendor ?? ''} aria-label="Vendor"><option value="">Choose a vendor</option>{d.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
      <input name="month" type="month" defaultValue={sp.month} aria-label="Settlement month" /><input name="onb" defaultValue={sp.onb} placeholder="Onboarding recovery ₹" aria-label="Onboarding recovery" size={8} /><button>Preview</button></form>
    {pv?.failed && <p className="err">{pv.failed}</p>}
    {pv && !pv.failed && <div className="card"><h3 style={{ marginTop: 0 }}>{pv.vendor.name} · {pv.month}{pv.month_closed && <> <Pill tone="warn">Month closed</Pill></>}</h3>
      <p className="muted">GST-billing vendor: {pv.vendor.name}. Settlement beneficiary: {pv.beneficiary.name}{pv.beneficiary.mixed && ' (LRs have different advance beneficiaries; Finance chooses at approval)'}.</p>
      <table><thead><tr><th>LR</th><th>Beneficiary</th><th className="num">Vendor cost</th><th className="num">Extras</th><th className="num">Recoveries</th><th className="num">Advance bank</th><th className="num">Advance diesel</th><th className="num">Extras paid</th><th className="num">Balance</th></tr></thead><tbody>
        {pv.lines.map((l: any) => <tr key={l.trip_id}><td>{l.lr_no}</td><td>{l.beneficiary_name ?? '—'}</td><td className="num">{formatInr(l.vendor_cost_paise)}</td><td className="num">{formatInr(l.extras_paise)}</td><td className="num">{formatInr(l.recoveries_paise)}</td><td className="num">{formatInr(l.advance_bank_paise)}</td><td className="num">{formatInr(l.advance_diesel_paise)}</td><td className="num">{formatInr(l.extras_paid_paise)}</td><td className="num">{formatInr(l.balance_paise)}</td></tr>)}
        {!pv.lines.length && <tr><td colSpan={9} className="muted">No LR is eligible.</td></tr>}</tbody></table>
      <p>Gross {formatInr(pv.totals.gross_base_paise)} · balance before deductions {formatInr(pv.totals.balance_before_deductions_paise)} · TDS {pv.totals.tds_pct ?? 'not set'}% {formatInr(pv.totals.tds_paise)} · onboarding recovery {formatInr(pv.totals.onboarding_recovery_paise)} · <strong>non-GST payable {formatInr(pv.totals.base_payable_paise)}</strong> · GST {formatInr(pv.totals.gst_paise)} (payable after GSTR-2B verification)</p>
      {pv.errors.map((e: string) => <p key={e} className="err">{e}</p>)}{pv.warnings.map((e: string) => <p key={e} className="muted">{e}</p>)}
      <p className="muted">{pv.deferred[0]}</p>
      {pv.excluded.length > 0 && <><h4>Not in this settlement</h4><ul>{pv.excluded.map((x: any) => <li key={x.trip_id}><strong>{x.lr_no}</strong>: {x.reason}</li>)}</ul></>}
      {d.prepare && pv.lines.length > 0 && !pv.errors.length && <ActionForm action={prepareAction} label="Prepare settlement"><input type="hidden" name="vendor_id" value={pv.vendor.id} /><input type="hidden" name="month" value={pv.month} /><input type="hidden" name="onboarding_recovery" value={sp.onb ?? ''} /></ActionForm>}</div>}
    <table><thead><tr><th>Settlement</th><th>Vendor (GST billing)</th><th>Beneficiary</th><th>Month</th><th className="num">LRs</th><th className="num">Non-GST</th><th className="num">GST</th><th className="num">Outstanding</th><th>Due</th><th>Status</th></tr></thead><tbody>
      {d.rows.map((r) => <tr key={r.id}><td><Link href={`/settlements/${r.id}`}>{r.settlement_no}</Link></td><td>{r.vendor_name}</td><td>{r.beneficiary_name}</td><td>{r.month}</td><td className="num">{r.lr_count}</td><td className="num">{formatInr(r.base_payable_paise)}</td><td className="num">{formatInr(r.gst_paise)}</td><td className="num">{r.status === 'approved' ? formatInr(r.outstanding_paise) : '—'}</td><td>{r.due_date ? String(r.due_date).slice(0, 10) : '—'}</td><td><Pill tone={r.payment_status === 'paid' ? 'good' : r.hold_reason ? 'bad' : 'warn'}>{r.hold_reason ? 'On hold' : r.payment_status.replaceAll('_', ' ')}</Pill></td></tr>)}
      {!d.rows.length && <tr><td colSpan={10} className="muted">No settlements yet.</td></tr>}</tbody></table>
    {d.fin && <div className="card"><h3 style={{ marginTop: 0 }}>Finance</h3>
      <ActionForm action={closeMonthAction} label="Close settlement month"><label className="f">Month (ended)<input name="month" type="month" /></label></ActionForm>
      <ActionForm action={onboardingAction} label="Record onboarding advance"><label className="f">Vendor<select name="vendor_id">{d.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><label className="f">Amount ₹<input name="amount" /></label><label className="f">Reference<input name="reference" /></label></ActionForm></div>}
  </>);
}
