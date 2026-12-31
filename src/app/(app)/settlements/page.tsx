import { Must } from '@/components/Must';
import Link from 'next/link';
import { RangeSwitch } from '@/components/List';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { listSettlements, previewSettlement, overdueVendorBalances } from '@/lib/settlements';
import { formatInr } from '@/lib/money';
import { istDate } from '@/lib/time';
import { Flow, PageHead, Pill, Stats, Panel } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { prepareAction, closeMonthAction, onboardingAction, onboardingDecisionAction } from '@/app/actions-p4';
import { Pager, pageOf } from '@/components/Pager';

const FIX: Record<string, string> = { pod_pending: 'Open Dispatch & POD →', invoice_pending: 'Open Billing →', already_settled: 'Open that settlement →', earlier_month: 'Preview that month →', moved_later: 'Preview that month →', forfeited: 'Open trip →', no_cost: 'Open trip →' };
const fixHref = (x: { trip_id: string; code: string; reason: string; settlement_id?: string | null }, pv: any) => x.code === 'pod_pending' ? `/trips/${x.trip_id}?tab=dispatch` : x.code === 'invoice_pending' ? `/trips/${x.trip_id}?tab=billing` : x.code === 'already_settled' ? (x.settlement_id ? `/settlements/${x.settlement_id}` : '/settlements') : x.code === 'earlier_month' || x.code === 'moved_later' ? `/settlements?vendor=${pv.vendor.id}&month=${(x.reason.match(/\d{4}-\d{2}/g) ?? [pv.month]).at(-1)}` : `/trips/${x.trip_id}`;
const STEPS: [string, string, string[]][] = [['approval', 'Awaiting approval', ['prepared']], ['base', 'Pay freight (non-GST)', ['unpaid', 'part_paid']], ['gstr', 'Verify in GSTR-2B', ['gst_awaiting_verification']], ['gst', 'Pay GST', ['gst_payable']], ['paid', 'Paid', ['paid']]];
export default async function Settlements({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const d = await runOrDenied(async (db, a) => ({
    rows: await listSettlements(db, a, { asOf: today, history: sp.history === '1' }), overdue: can(a, 'overdue.vendor') ? await overdueVendorBalances(db, a, today) : [], view: can(a, 'settlement.view'), prepare: can(a, 'settlement.prepare'), fin: can(a, 'settlement.month_close'), onboard: can(a, 'vendor.onboarding_advance'), onbOk: can(a, 'vendor.onboarding_advance.approve'),
    pendingOnb: (await db.query(`select o.id, o.amount_paise::text amount_paise, o.reference, v.name from vendor_onboarding_advances o join vendors v on v.id=o.vendor_id where o.status='pending' order by o.created_at`)).rows,
    vendors: (await db.query(`select id, name from vendors where status='active' order by name`)).rows,
    preview: sp.vendor && sp.month ? await previewSettlement(db, a, sp.vendor, sp.month, sp.onb).catch((e) => ({ failed: String(e.message) })) : null }));
  if (!d) return <Denied />;
  const pv: any = d.preview; const holds = sp.view === 'holds'; const step = STEPS.find(([k]) => k === sp.step); const rows = holds ? d.rows.filter((r) => r.hold_reason && r.payment_status !== 'paid') : step ? d.rows.filter((r) => step[2].includes(r.payment_status)) : d.rows;
  const pg = pageOf(rows, sp.page);
  return (<>
    <PageHead title="Vendor F&F (full and final)" desc="Final payment to each vendor for a month. Billing prepares it, Finance approves and pays. The amount without GST can be paid first; GST is paid after Finance checks the vendor invoice in GSTR-2B." />
    <Flow label="Settlement stages" steps={STEPS.map(([k, label, st]) => ({ label, n: d.rows.filter((r) => st.includes(r.payment_status)).length, on: sp.step === k, info: k === 'paid', href: sp.step === k ? '/settlements' : `/settlements?step=${k}` }))} />
    {d.overdue.length > 0 && <div role="alert" className="blocker"><strong>Overdue vendor balances ({d.overdue.length})</strong>
      <ul>{d.overdue.map((o) => <li key={o.id}><Link href={`/settlements/${o.id}`}>{o.settlement_no}</Link> {o.vendor}: {formatInr(o.overdue_paise)} payable, {o.days_overdue} day(s) past {o.due_date}{o.on_hold && <> · <Pill tone="warn">On hold</Pill> {o.hold_reason}</>}</li>)}</ul></div>}
    <div className="listbar"><span /><RangeSwitch path="/settlements" full={sp.history === '1'} /></div>
    <form className="toolbar" action="/settlements" role="search"><Must><select name="vendor" defaultValue={sp.vendor ?? ''} aria-label="Vendor"><option value="">Choose a vendor</option>{d.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Must>
      <Must><input name="month" type="month" defaultValue={sp.month} required aria-label="Settlement month" /></Must><input name="onb" defaultValue={sp.onb} placeholder="Onboarding recovery ₹" aria-label="Onboarding recovery" size={8} /><button>Preview</button></form>
    {pv?.failed && <p className="err">{pv.failed}</p>}
    {pv && !pv.failed && <Panel title={`Preview · ${pv.vendor.name} · ${pv.month}`} sub="Step 1 of 5. A preview changes nothing. Billing prepares it, Finance approves it, then the net amount and GST are paid separately.">
      {pv.month_closed && <p><Pill tone="warn">Month closed</Pill></p>}
      <Stats items={[{ label: 'Eligible LRs', value: pv.lines.length }, { label: 'Blocked LRs', value: pv.excluded.length }, { label: 'Non-GST payable', value: formatInr(pv.totals.base_payable_paise) }, { label: 'GST (after GSTR-2B)', value: formatInr(pv.totals.gst_paise) }]} />
      <p className="muted">GST-billing vendor: {pv.vendor.name}. Settlement beneficiary: {pv.beneficiary.name}{pv.beneficiary.mixed && ' (LRs have different advance beneficiaries; Finance chooses at approval)'}.</p>
      {pv.errors.map((e: string) => <p key={e} className="err">{e}</p>)}{pv.warnings.map((e: string) => <p key={e} className="muted">{e}</p>)}
      {d.prepare && pv.lines.length > 0 && !pv.errors.length ? <ActionForm action={prepareAction} label="Prepare settlement"><input type="hidden" name="vendor_id" value={pv.vendor.id} /><input type="hidden" name="month" value={pv.month} /><input type="hidden" name="onboarding_recovery" value={sp.onb ?? ''} /></ActionForm> : <p className="next" role="status"><strong>Next:</strong> {!pv.lines.length ? 'No LR is eligible. Resolve a blocked LR below, then preview again.' : pv.errors.length ? 'Fix the error above, then preview again.' : 'Billing prepares this settlement.'}</p>}
      <h4>Each LR: eligible or blocked</h4>
      <table className="stacked cardrows"><thead><tr><th>LR</th><th>Status</th><th>Reason and what resolves it</th><th className="num">Balance</th></tr></thead><tbody>
        {pv.lines.map((l: any) => <tr key={l.trip_id}><td data-label="LR"><Link href={`/trips/${l.trip_id}`}>{l.lr_no}</Link></td><td data-label="Status"><Pill tone="good">Eligible</Pill></td><td data-label="Reason">Issued and posted invoice, POD accepted. Beneficiary {l.beneficiary_name ?? '—'}.</td><td data-label="Balance" className="num">{formatInr(l.balance_paise)}</td></tr>)}
        {pv.excluded.map((x: any) => <tr key={x.trip_id}><td data-label="LR"><Link href={`/trips/${x.trip_id}`}>{x.lr_no}</Link></td><td data-label="Status"><Pill tone="bad">Blocked</Pill></td><td data-label="Reason">{x.code === 'already_settled' && !d.view ? 'Already settled' : x.reason} {!(x.code === 'already_settled' && !d.view) && <Link href={fixHref(x, pv)}>{FIX[x.code] ?? 'Open trip →'}</Link>}</td><td data-label="Balance" className="num">—</td></tr>)}
        {!pv.lines.length && !pv.excluded.length && <tr><td colSpan={4} className="muted">No issued LR for this vendor and month.</td></tr>}</tbody></table>
      <details><summary>Calculation by LR and totals</summary><div className="scrollx"><table className="cardrows"><thead><tr><th>LR</th><th>Beneficiary</th><th className="num">Vendor cost</th><th className="num">Extras</th><th className="num">Recoveries</th><th className="num">Advance bank</th><th className="num">Advance diesel</th><th className="num">Extras paid</th><th className="num">Balance</th></tr></thead><tbody>
        {pv.lines.map((l: any) => <tr key={l.trip_id}><td>{l.lr_no}</td><td>{l.beneficiary_name ?? '—'}</td><td className="num">{formatInr(l.vendor_cost_paise)}</td><td className="num">{formatInr(l.extras_paise)}</td><td className="num">{formatInr(l.recoveries_paise)}</td><td className="num">{formatInr(l.advance_bank_paise)}</td><td className="num">{formatInr(l.advance_diesel_paise)}</td><td className="num">{formatInr(l.extras_paid_paise)}</td><td className="num">{formatInr(l.balance_paise)}</td></tr>)}</tbody></table></div>
        <p>Gross {formatInr(pv.totals.gross_base_paise)} · balance before deductions {formatInr(pv.totals.balance_before_deductions_paise)} · TDS {pv.totals.tds_pct ?? 'not set'}% {formatInr(pv.totals.tds_paise)} · onboarding recovery {formatInr(pv.totals.onboarding_recovery_paise)} · <strong>non-GST payable {formatInr(pv.totals.base_payable_paise)}</strong> · GST {formatInr(pv.totals.gst_paise)} (payable after GSTR-2B verification)</p>
        </details></Panel>}
    <Panel title={holds ? 'Settlements on hold' : 'Settlements'} sub={holds ? 'Finance placed a hold; no payment is released until it is lifted. ' : 'Prepared by Billing → approved by Finance → non-GST paid → GSTR-2B verified → GST paid.'}><div className="scrollx"><table className="stacked cardrows"><thead><tr><th>Settlement</th><th>Vendor (GST billing)</th><th>Beneficiary</th><th>Month</th><th className="num">LRs</th><th className="num">Non-GST</th><th className="num">GST</th><th className="num">Outstanding</th><th>Due</th><th>Status</th></tr></thead><tbody>
      {pg.rows.map((r) => <tr key={r.id}><td data-label="Settlement"><Link href={`/settlements/${r.id}`}>{r.settlement_no}</Link></td><td data-label="Vendor">{r.vendor_name}</td><td data-label="Beneficiary">{r.beneficiary_name}</td><td data-label="Month">{r.month}</td><td data-label="LRs" className="num">{r.lr_count}</td><td data-label="Non-GST" className="num">{formatInr(r.base_payable_paise)}</td><td data-label="GST" className="num">{formatInr(r.gst_paise)}</td><td data-label="Outstanding" className="num">{r.status === 'approved' ? formatInr(r.outstanding_paise) : '—'}</td><td data-label="Due">{r.due_date ? String(r.due_date).slice(0, 10) : '—'}</td><td data-label="Status"><Pill tone={r.payment_status === 'paid' ? 'good' : r.hold_reason ? 'bad' : 'warn'}>{r.hold_reason ? 'On hold' : r.payment_status.replaceAll('_', ' ').replace('gst', 'GST')}</Pill></td></tr>)}
      {!rows.length && <tr><td colSpan={10} className="muted">{holds ? 'No settlement is on hold.' : step ? 'Nothing at this stage.' : 'No settlements yet.'}</td></tr>}</tbody></table></div><Pager of={pg} path="/settlements" sp={sp} /></Panel>
    {(d.fin || d.onboard || d.onbOk) && <div className="card"><h3 style={{ marginTop: 0 }}>Finance</h3>
      {d.fin && <ActionForm action={closeMonthAction} label="Close settlement month"><label className="f"><Must>Month (ended)</Must><input name="month" type="month" /></label></ActionForm>}
      {(d.onboard || d.onbOk) && d.pendingOnb.map((o: any) => <div key={o.id}><p className="next" role="status">{o.name}: onboarding advance {formatInr(o.amount_paise)} ({o.reference}) is waiting for the Finance Head or Administrator. It is not recovered from settlements until approved.</p>
        {d.onbOk && <><ActionForm action={onboardingDecisionAction.bind(null, o.id, 'approve')} label="Approve advance" primary /><ActionForm action={onboardingDecisionAction.bind(null, o.id, 'reject')} label="Reject advance" danger /></>}</div>)}
      {d.onboard && <ActionForm action={onboardingAction} label="Record onboarding advance"><label className="f"><Must>Vendor</Must><select name="vendor_id">{d.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><label className="f"><Must>Amount ₹</Must><input name="amount" /></label><label className="f"><Must>Reference</Must><input name="reference" /></label></ActionForm>}</div>}
  </>);
}
