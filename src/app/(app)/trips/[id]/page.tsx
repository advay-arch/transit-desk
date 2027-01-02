import { Must } from '@/components/Must';
import { ReturnNote } from '@/components/ReturnNote';
import { Resubmit } from '@/components/Resubmit';
import { againFrom } from '@/lib/again';
import Link from 'next/link';
import { Panel, Pill } from '@/components/ui';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin, type Ability, canVendorLedger } from '@/lib/access';
import { advanceCleared, getTrip, tripBlockers, managersOf, tripPayments, decisionBlock, RECALLABLE, pendingReturn, STATUS_LABEL } from '@/lib/trips';
import { lrBlockers, invoiceBalance } from '@/lib/invoices';
import { blockerTab } from '@/lib/reports';
import { lrCancelBlocker } from '@/lib/trips';
import { partialBill } from '@/lib/invoices';
import { advanceContext, ADVANCE_LABEL, ADVANCE_WAITING } from '@/lib/advances';
import { listAttachments } from '@/lib/files';
import { formatInr } from '@/lib/money';
import { formatIst } from '@/lib/time';
import { MANDATORY, CHARGES } from '@/lib/masters/registry';
import { CostFields, type PumpRate } from '@/components/ChargeFields';
import { findDieselRate } from '@/lib/fuel';
import { ActionForm } from '@/components/MasterForm';
import { TripBilling } from '@/components/TripBilling';
import { getDelivery } from '@/lib/delivery';
import { listAdjustments } from '@/lib/adjustments';
import { correctTripAction } from '@/app/actions';
import { canAskEdit, liveAuthorisation } from '@/lib/work';
import { tripStep, advanceSaveAction, advanceStep, reimbursableAction } from '@/app/actions-p2';

const FIELD_LABEL: Record<string, string> = { vehicle_id: 'Vehicle', client_id: 'Client', route_id: 'From and To', driver_id: 'Driver' };
const money = (p: any) => formatInr(p ?? 0);

export default async function TripPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ back?: string; tab?: string; again?: string }> }) {
  const { id } = await params; const { back, tab: wantTab, again } = await searchParams;
  const d = await runOrDenied(async (db, a) => {
    const g = await getTrip(db, a, id); const b = await tripBlockers(db, a, id);
    const billing = g.trip.status === 'issued' || (g.trip.status === 'cancelled' && g.trip.lr_no) ? { g: await getDelivery(db, a, id), adj: await listAdjustments(db, a, id) } : null;
    const invoicing = can(a, 'invoice.view') && g.trip.lr_no && ['issued', 'trip_submitted'].includes(g.trip.status) ? await lrBlockers(db, g.trip) : null;
    const invoices = can(a, 'invoice.view') ? (await db.query(`select i.id, i.invoice_no, i.status, i.gross_paise from invoice_lrs il join invoices i on i.id=il.invoice_id where il.trip_id=$1 and il.active order by i.created_at`, [id])).rows : [];
    for (const i of invoices) i.outstanding = i.status === 'approved' ? (await invoiceBalance(db, i.id)).outstanding : null; // the customer balance is its own record: operational closure never clears it
    const settlements = can(a, 'settlement.view') ? (await db.query(`select s.id, s.settlement_no, s.status, s.month from settlement_lrs sl join vendor_settlements s on s.id=sl.settlement_id where sl.trip_id=$1 and sl.active order by s.prepared_at`, [id])).rows : [];
    const advStatus = (await db.query('select status from advances where trip_id=$1', [id])).rows[0]?.status ?? null; // status only: it is not a financial figure
    const corrections = (await db.query(`select c.id, c.target, c.proposed, c.reason, c.requested_by, e.full_name requester from corrections c join employees e on e.id=c.requested_by where c.trip_id=$1 and c.status='pending' order by c.created_at`, [id])).rows;
    const out = ['issued', 'cancelled'].includes(g.trip.status) ? [] : (await db.query(`select t.lr_no from trips t where t.vehicle_id=$1 and t.id<>$2 and t.status='issued' and not exists (select 1 from deliveries x where x.trip_id=t.id) order by t.issued_at desc limit 3`, [g.trip.vehicle_id, id])).rows.map((r) => r.lr_no as string);
    const cancelAsk = (await db.query(`select c.reason, c.requested_by, e.full_name requester from lr_cancellations c join employees e on e.id=c.requested_by where c.trip_id=$1 and c.status='pending'`, [id])).rows[0] ?? null;
    const cancelStop = g.trip.lr_no && ['issued', 'trip_submitted'].includes(g.trip.status) && (can(a, 'trip.create') || can(a, 'trip.cancel.approve')) ? await lrCancelBlocker(db, id) : null;
    const partial = g.trip.status === 'issued' && can(a, 'fixed.amount') ? await partialBill(db, g.trip) : null;
    const unlock = await liveAuthorisation(db, a, 'trip', id);
    const reviewer = g.trip.review_manager_id ? (await db.query('select full_name from employees where id=$1', [g.trip.review_manager_id])).rows[0]?.full_name as string : null;
    const drivers = unlock ? (await db.query(`select id, name from drivers where status='active' or id=$1 order by name`, [g.trip.driver_id])).rows : [];
    const pumps: PumpRate[] = [];
    if (['requisition_submitted', 'trip_submitted', 'missing_head_review'].includes(g.trip.status)) for (const p of (await db.query("select id, name, location, state from petrol_pumps where status='active' order by name")).rows) {
      const r = await findDieselRate(db, { date: g.trip.trip_date, location: p.location, state: p.state });
      pumps.push({ id: p.id, name: p.name, location: p.location, ratePaise: r.status === 'approved' || r.status === 'earlier_approved' ? r.ratePaise : null });
    }
    // the reviewer keys these costs, so they must see what is already there even without the financials view
    const keyed = can(a, 'trip.review') && can(a, 'trip.cost.view') ? (await db.query(`select charges, manual_vendor_cost_paise::text cost, (select e.full_name from trip_events v join employees e on e.id=v.actor_id where v.trip_id=t.id and v.kind='costs_keyed' order by v.id desc limit 1) by from trips t where id=$1`, [id])).rows[0] : null;
    return {
      again: await againFrom(db, a, again), cancelAsk, cancelStop, partial, out, keyed, pumps, unlock, drivers, reviewer, pay: await tripPayments(db, a, g.trip), show: { advances: ['advance.view', 'advance.request', 'invoice.view', 'settlement.view'].some((k) => can(a, k as Ability)), /* billing needs the status that blocks it */ billing: ['invoice.view', 'settlement.view', 'report.money', 'adjustment.propose'].some((k) => can(a, k as Ability)) }, block: decisionBlock(a, g.trip) ?? (isAdmin(a) && pendingReturn(g.events) ? 'it was returned, and can be approved once it is sent forward again' : null), returned: !!pendingReturn(g.events) || g.trip.status === 'requisition_returned', ...g, corrections, billing, invoices, settlements, advStatus, invoicing, blockers: b, adv: await advanceContext(db, a, id), files: await listAttachments(db, a, 'trip', id), me: isAdmin(a) ? '' : a.employeeId, managers: await managersOf(db, a.employeeId), vendors: can(a, 'advance.payee') ? (await db.query(`select id, name from vendors where status='active' order by name`)).rows : [],
      can: { cost: can(a, 'trip.cost.view'), cancelOk: can(a, 'trip.cancel.approve'), note: can(a, 'note.review'), collect: can(a, 'receipt.record'), ledgerClient: can(a, 'report.money'), ledgerVendor: canVendorLedger(a), close: can(a, 'settlement.approve'), correctionDecide: can(a, 'correction.decide'), cap: can(a, 'trip.cap.exception'), fixed: can(a, 'fixed.amount'), payee: can(a, 'advance.payee'), advFinance: can(a, 'advance.finance'), verify: can(a, 'advance.verify'), utr: can(a, 'advance.utr'), askEdit: canAskEdit(a, 'trip'), create: can(a, 'trip.create'), submit: can(a, 'trip.submit'), review: can(a, 'trip.review'), head: can(a, 'trip.missing.head'), final: can(a, 'trip.missing.final'), fin: can(a, 'trip.financials.view'), evidence: can(a, 'trip.evidence'), delivery: can(a, 'delivery.record'), pod: can(a, 'pod.record'), podReview: can(a, 'pod.review'), adjPropose: can(a, 'adjustment.propose'), adjReview: can(a, 'adjustment.review'), adjAdmin: can(a, 'adjustment.admin'), adjPay: can(a, 'adjustment.pay'), gstin: can(a, 'invoice.create'), correction: can(a, 'correction.request'), request: can(a, 'advance.request'), afin: can(a, 'advance.finance'), amgr: can(a, 'advance.manager'), aadm: can(a, 'advance.admin') }
    };
  });
  if (!d) return <Denied />;
  const { trip: t, names: n, can: c, blockers: bl, adv } = d; const q = bl.quote;
  const mine = !d.me || t.created_by === d.me;
  const step = (s: string, label: string, danger = false, reason = false) => (<ActionForm key={s} action={tripStep.bind(null, t.id, s)} label={label} danger={danger}>{reason && <Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must>}</ActionForm>);
  const advStep = (s: string, label: string, danger = false, reason = false) => (<ActionForm key={s} action={advanceStep.bind(null, adv!.advance!.id, t.id, s)} label={label} danger={danger}>{reason && <Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must>}</ActionForm>);
  const A = adv?.advance;
  const had = (p: any) => (Number(p) > 0 ? String(Number(p) / 100) : ''); // a returned advance opens with its earlier figures
  // Non-cement: the Operations Manager keys cost and charges on the approval itself
  const noDiesel = !!(q?.noDiesel ?? q?.nonCement); // quotes frozen before the rule carry only nonCement
  const noCost = !!q?.blockers.some((b) => b.code === 'vendor_cost_missing'); // until a cost is keyed there is no margin to show or to except
  const rupees = (p: string | number | bigint) => String(Number(p) / 100);
  const closed = d.keyed?.charges?.split === '1';
  const costForm = (s: string, label: string, extra?: React.ReactNode) => !c.cost ? step(s, label) : closed ? (<div key={s}><p className="muted">Costs were entered{d.keyed?.by ? ` by ${d.keyed.by}` : ''} and are closed.</p>{step(s, label)}</div>) : (<ActionForm key={s} action={tripStep.bind(null, t.id, s)} label={label}>
    {c.fin && q && BigInt(q.components.revenue) > 0n && <p className="muted">Revenue {money(q.components.revenue)}. If the vendor cost plus charges is equal to or above it, it goes to the Administrator.</p>}
    <CostFields diesel={!noDiesel} pumps={d.pumps} pct={q?.advancePct ?? null} freightFixed={!!q?.freightFixed} noAdvance={d.keyed?.charges?.no_advance === '1'} freight={d.keyed?.cost ? rupees(d.keyed.cost) : q && BigInt(q.components.vendorCost) > 0n ? rupees(q.components.vendorCost) : ''}
      charges={CHARGES.filter((x) => ['loading', 'unloading', 'fastag', 'other'].includes(x.key) || d.keyed?.charges?.[x.key]).map((x) => [x.key, x.key === 'fastag' ? 'Toll charges' : `${x.label} charges`])}
      values={Object.fromEntries(Object.entries((d.keyed?.charges ?? {}) as Record<string, string>).map(([k, v]) => [`charges.${k}`, rupees(v)]))} litres={d.keyed?.charges?.diesel_litres ?? ''} pumpId={d.keyed?.charges?.pump_id ?? ''} />
    {extra}
  </ActionForm>);
  const issued = t.status === 'issued';
  const TABS = [['overview', 'Overview', true], ['dispatch', 'Dispatch & POD', issued], ['advances', 'Advances', issued && d.show.advances], ['billing', 'Billing & Settlement', (issued || (!!d.billing && d.billing.adj.length > 0)) && d.show.billing], ['history', 'History', true]].filter((x) => x[2]) as [string, string, boolean][];
  const tab = wantTab === 'all' || TABS.some((x) => x[0] === wantTab) ? wantTab! : 'overview'; // 'all' stacks every section (reading, printing, tests)
  const on = (k: string) => TABS.some((x) => x[0] === k) && (tab === 'all' || tab === k);
  const tabHref = (k: string) => `/trips/${t.id}?${back ? `back=${encodeURIComponent(back)}&` : ''}tab=${k}`;
  return (<>
    <p className="back"><Link href={back ? decodeURIComponent(back) : '/trips'}>← Back to trips</Link></p>
    <h2>{t.lr_no ?? `Draft ${t.hard_lr_ref ?? 'requisition'}`} <span className={`badge ${t.status === 'issued' ? 'good' : t.status.includes('returned') || t.status === 'cancelled' ? 'bad' : 'warn'}`}>{STATUS_LABEL[t.status]}</span>{['requisition_submitted', 'trip_submitted', 'missing_head_review', 'missing_finance_review'].includes(t.status) && !t.lr_no && d.events.some((e: any) => e.to_status === 'requisition_returned') && <> <span className="badge">Resubmitted</span></>}</h2>
    {d.next.label === 'Trip closed' && d.invoices.some((i: any) => i.outstanding > 0n) && <div className="next" role="status"><strong>Operationally closed.</strong> The client balance of {money(d.invoices.reduce((n: bigint, i: any) => n + (i.outstanding ?? 0n), 0n))} is still outstanding and stays in Collections and Overdue. {c.collect && <Link href="/collections">Open Collections →</Link>}</div>}
    <ReturnNote events={d.events} />
    <div className="next"><strong>Next:</strong> {d.next.label}{d.next.role && <> — responsible: <strong>{d.next.role}</strong></>}{['requisition_submitted', 'trip_submitted'].includes(t.status) && c.review && !d.block && <> <Link href={`${tabHref('overview')}#decide`} className="btn sm">{t.status === 'trip_submitted' ? 'Review trip' : 'Review requisition'}</Link></>}</div>
    {issued && d.progress && (() => { const pr = d.progress; const owed = d.invoices.reduce((n: bigint, i: any) => n + (i.outstanding ?? 0n), 0n); const st = d.settlements.find((x: any) => x.status === 'approved') ?? d.settlements[0];
      const rows: [string, boolean | null, string][] = [[pr.advance === 'none' ? 'No advance needed' : 'Advance paid', advanceCleared(pr), 'advances'], ['POD accepted', pr.pod === 'accepted', 'dispatch'], ['Client invoice approved', pr.invoice === undefined ? null : pr.invoice === 'approved', 'billing'], [pr.forfeited ? 'No vendor F&F: 45-day rule' : 'Vendor settlement paid', pr.vendorPaid === undefined ? null : !!pr.vendorPaid, 'billing']];
      return <section className="card" aria-label="Trip closure"><h3 style={{ marginTop: 0 }}>Trip closure {pr.closed ? <Pill tone="good">Operationally closed</Pill> : <Pill tone="warn">Open</Pill>}</h3>
        <nav className="flow" aria-label="Closure checks"><ol>{rows.filter(([, ok, to]) => ok !== null && TABS.some((x) => x[0] === to)).map(([l, ok, to]) => <li key={l} className={ok ? 'done' : 'todo'}><Link href={tabHref(to)} scroll={false}><strong aria-hidden="true">{ok ? '✓' : '○'}</strong><span>{l}<span className="sr-only">{ok ? ': done' : ': still to do'}</span></span></Link></li>)}</ol></nav>
        <p>{pr.closed && 'Closed for operations.'}{owed > 0n ? <> <strong>The client still owes {money(owed)}</strong>.{c.collect && <> <Link href="/collections?view=open">Collections</Link></>}</> : d.invoices.length > 0 ? ' The client balance is fully collected.' : ''}</p>
        <p>{st && <><Link href={`/settlements/${st.id}`}>Vendor settlement {st.settlement_no ?? st.month}</Link> · </>}{d.can.ledgerClient && <Link href={`/ledger?party=client&id=${t.client_id}`}>Client ledger</Link>}{d.can.ledgerVendor && t.billing_vendor_id && <> · <Link href={`/ledger?party=vendor&id=${t.billing_vendor_id}`}>Vendor ledger</Link></>}</p></section>; })()}
    {d.pay && on('overview') && (d.pay.price || q) && <section className="card" aria-label="Price and payments"><h3 style={{ marginTop: 0 }}>Price and payments</h3>
      <dl className="kv"><dt>Trip price</dt><dd>{d.pay.price || q?.components.revenue ? money(d.pay.price ?? q!.components.revenue) : '—'}</dd>
        <dt>Bank references (UTR)</dt><dd>{d.pay.utrs.length ? d.pay.utrs.map((u) => <div key={u.utr}>{u.what}: {u.utr} · {u.on_date}{u.status === 'returned' ? ' · returned' : ''}</div>) : 'No payment recorded yet'}</dd>
        {c.cost && <><dt>Vendor F&F balance</dt><dd>{d.pay.fnf ? `${d.pay.fnf.paid ? 'Paid' : money(d.pay.fnf.balance)}${d.pay.fnf.paid ? '' : ' to pay'} · ${d.pay.fnf.settlement_no ?? 'settlement not yet numbered'} (${d.pay.fnf.status})` : 'F&F not prepared yet'}</dd></>}</dl></section>}
    {Object.entries(bl.fields).map(([k, m]) => <div key={k} className="blocker" role="alert"><strong>{FIELD_LABEL[k] ?? k}:</strong> {m}</div>)}
    {d.invoicing && d.invoicing.length > 0 && <div className="blocker" role="status"><strong>Billing cannot proceed:</strong> {d.invoicing[0]} <Link href={`/trips/${t.id}?${back ? `back=${encodeURIComponent(back)}&` : ''}tab=${blockerTab(d.invoicing[0])}`}>Fix it →</Link>{d.invoicing.length > 1 && <details className="later"><summary>{d.invoicing.length - 1} more reason{d.invoicing.length === 2 ? '' : 's'}</summary><ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>{d.invoicing.slice(1).map((m: string) => <li key={m}>{m}</li>)}</ul></details>}</div>}
    {t.review_level && ['requisition_submitted', 'trip_submitted'].includes(t.status) && <p className="muted">Review is with {t.review_level === 'manager' ? (d.reviewer ? `${d.reviewer} (reporting manager)` : 'any Operations Manager for this trip') : t.review_level === 'operations_head' ? 'the Operations Head' : 'the Administrator'}.</p>}
    {d.out.length > 0 && <div className="muted" role="status"><strong>Note:</strong> {n.vehicle} is still out on {d.out.join(', ')}: no delivery is recorded there yet.{t.vehicle_busy_reason && <> Reason given: “{t.vehicle_busy_reason}”</>}</div>}
    {t.status === 'cancelled' && t.lr_no && <p className="blocker" role="status"><strong>This LR is cancelled.</strong> {t.lr_no} stays used and is never given to another trip.</p>}
    {d.cancelAsk && <div className="blocker" role="status" id="cancel"><p><strong>Cancellation asked</strong> by {d.cancelAsk.requester}: {d.cancelAsk.reason}</p>
      {c.cancelOk && d.cancelAsk.requested_by !== d.me ? d.cancelStop ? <><p>{d.cancelStop}.</p>{step('cancel_reject', 'Keep the LR', false, true)}</> : <div className="actions">{step('cancel_approve', 'Approve cancellation', true)}{step('cancel_reject', 'Keep the LR', false, true)}</div> : <p className="muted">The Administrator decides.</p>}</div>}
    {q?.warnings?.map((w) => <div key={w.code} className="muted" role="status"><strong>Note:</strong> {w.message}</div>)}
    {q?.fixedNoLrPrice && <p className="muted">Fixed LR: no per-LR price. {t.fixed_vendor_amount_paise ? `Finance-approved vendor amount ${money(t.fixed_vendor_amount_paise)}.` : 'Finance must approve the vendor amount before the advance.'}</p>}
    {q && !q.ok && t.status !== 'issued' && q.blockers.map((b) => b.code === 'vendor_cost_missing' ? <p key={b.code} className="muted"><strong>Note:</strong> {b.message}.</p> : <div key={b.code} className="blocker" role="alert"><strong>Quote:</strong> {b.message}{['margin_not_positive'].includes(b.code) && !c.cap && ' Ask the Administrator: it is listed on their Approvals tab.'}</div>)}

    {d.unlock && t.status !== 'cancelled' && <section className="card" aria-label="Correct trip details"><h3 style={{ marginTop: 0 }}>Correct trip details</h3>
      <p className="muted">One saved change, until {formatIst(d.unlock.expiresAt)}.</p>
      <ActionForm action={correctTripAction.bind(null, t.id)} label="Save correction" className="stack-form" primary><div className="grid2">
        <label className="f">Driver<select name="driver_id" defaultValue={t.driver_id ?? ''}><option value="">Select…</option>{d.drivers.map((x: any) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
        <label className="f"><Must>Consignee</Must><input name="consignee" defaultValue={t.consignee} required /></label>
        {!t.lr_no && <label className="f">Hard-copy LR number<input name="hard_lr_ref" defaultValue={t.hard_lr_ref ?? ''} /></label>}</div></ActionForm></section>}
    <nav className="tabs" aria-label="Trip sections">{TABS.map(([k, label]) => <Link key={k} href={tabHref(k)} scroll={false} aria-current={tab === k ? 'page' : undefined}>{label}</Link>)}</nav>
    {on('overview') && <div className="split"><div className="main-col">
      <div className="card"><h3 style={{ marginTop: 0 }}>Trip</h3>
        <dl className="kv">
          <dt>Trip number</dt><dd>{t.trip_no ?? 'Issued after final review'}</dd><dt>LR number</dt><dd>{t.lr_no ?? '—'}</dd><dt>Hard-copy LR</dt><dd>{t.hard_lr_ref ?? '—'}</dd>
          <dt>Client</dt><dd>{n.client}</dd><dt>From</dt><dd>{n.origin}</dd><dt>To</dt><dd>{n.destination}</dd><dt>Trip date</dt><dd>{t.trip_date}</dd>
          <dt>Vehicle</dt><dd>{n.vehicle}{bl.fields.vehicle_id && <span className="err"> — {bl.fields.vehicle_id}</span>}</dd><dt>Driver</dt><dd>{n.driver ?? '—'}</dd>
          <dt>Consignee</dt><dd>{t.consignee}</dd><dt>Tonnes</dt><dd>{String(t.tonnes)}</dd>
          <dt>Primary vendor</dt><dd>{n.primary_vendor}</dd><dt>Allocating vendor</dt><dd>{n.allocating_vendor ?? '—'}</dd><dt>GST billing vendor</dt><dd>{n.billing_vendor}</dd>
          {t.missing_reason && <><dt>Missing-trip reason</dt><dd>{t.missing_reason}</dd></>}
          {Object.entries(t.extra ?? {}).map(([k, v]) => <><dt key={`k${k}`}>{MANDATORY.find((m) => m.key === k)?.label ?? k}</dt><dd key={`v${k}`}>{String(v).replace(/^(\d{4}-\d\d-\d\d)T/, '$1 ')}</dd></>)}
        </dl>
        {(t.goods as any[]).length > 0 && <table className="cardrows"><thead><tr><th>Goods</th><th>Packages</th><th>Gross kg</th><th>Net kg</th></tr></thead><tbody>{(t.goods as any[]).map((g, i) => <tr key={i}><td>{g.description}</td><td>{g.packages}</td><td>{g.gross_kg}</td><td>{g.net_kg}</td></tr>)}</tbody></table>}
        {d.block && ((['requisition_submitted', 'trip_submitted'].includes(t.status) && c.review) || (t.status === 'missing_head_review' && c.head) || (t.status === 'missing_finance_review' && c.final)) && <p className="blocker" role="status"><strong>You cannot approve this one:</strong> {d.block}.</p>}
        <div className="actions" id="decide">
          {['draft', 'requisition_returned'].includes(t.status) && c.create && mine && <><Link href={`/trips/new?id=${t.id}`} className="btn">Edit requisition</Link><ActionForm action={tripStep.bind(null, t.id, 'submit_requisition')} label={t.status === 'requisition_returned' ? 'Resubmit requisition' : 'Submit requisition'}>{d.managers.length > 1 && <label className="f">Reporting manager<select name="manager_id" defaultValue=""><option value="" disabled>Choose…</option>{d.managers.map((m: any) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}{d.out.length > 0 && <label className="f"><Must>Vehicle still out on {d.out.join(', ')}: why can it take this trip?</Must><input name="vehicle_busy_reason" maxLength={300} defaultValue={t.vehicle_busy_reason ?? ''} /></label>}</ActionForm>{step('cancel', 'Cancel draft', true)}</>}
          {t.status === 'requisition_submitted' && c.review && !d.block && <>{costForm('approve_requisition', 'Approve into trip draft')}{step('return_requisition', 'Return', true, true)}</>}
          {t.status === 'trip_draft' && c.submit && <>{step('submit_trip', 'Submit trip for final review')}</>}
          {RECALLABLE.includes(t.status) && !t.lr_no && c.create && mine && step('recall', 'Take back to correct', false, true)}
          {t.status === 'trip_submitted' && c.review && !d.block && !t.lr_no && q?.nonCement && !closed && <>{costForm('approve_trip', 'Approve and issue LR', q.candidates && <select name="rate_line_id" aria-label="Rate line">{q.candidates.map((x) => <option key={x.id} value={x.id}>{x.line_ref}</option>)}</select>)}{step('return_trip', 'Return', true, true)}</>}
          {t.status === 'trip_submitted' && c.review && !d.block && !(!t.lr_no && q?.nonCement && !closed) && <><ActionForm action={tripStep.bind(null, t.id, 'approve_trip')} label={t.lr_no ? 'Re-confirm (LR stays)' : 'Approve and issue LR'}><input type="hidden" name="quote_hash" value={q?.hash ?? ''} />{!t.lr_no && q?.candidates && <select name="rate_line_id" aria-label="Rate line">{q.candidates.map((x) => <option key={x.id} value={x.id}>{x.line_ref}</option>)}</select>}</ActionForm>{!t.lr_no && step('return_trip', 'Return', true, true)}</>}
          {t.status === 'missing_head_review' && c.head && !d.block && <>{costForm('missing_approve', 'Approve (Operations Head)')}{step('missing_return', 'Return', true, true)}</>}
          {t.status === 'missing_finance_review' && c.final && !d.block && <><ActionForm action={tripStep.bind(null, t.id, 'missing_approve')} label="Final approve and issue LR"><input type="hidden" name="quote_hash" value={q?.hash ?? ''} />{q?.candidates && <select name="rate_line_id" aria-label="Rate line">{q.candidates.map((x) => <option key={x.id} value={x.id}>{x.line_ref}</option>)}</select>}</ActionForm>{step('missing_return', 'Return', true, true)}</>}
          {['requisition_submitted', 'trip_submitted'].includes(t.status) && (mine || (c.review && !d.block)) && t.review_level !== 'administrator' && step('escalate_review', t.review_level === 'manager' ? 'Escalate to Operations Head' : 'Escalate to Administrator', false, true)}
          {c.cap && !noCost && !d.returned && !['issued', 'cancelled'].includes(t.status) && q?.blockers.some((b) => ['margin_not_positive', 'fixed_min_margin'].includes(b.code)) && <ActionForm action={tripStep.bind(null, t.id, 'cap_exception')} label="Approve cost or margin exception"><Must><input name="reason" placeholder="Why this cost is accepted" aria-label="Reason" /></Must></ActionForm>}
          {t.status === 'issued' && c.fixed && q?.fixedNoLrPrice && <ActionForm action={tripStep.bind(null, t.id, 'fixed_amount')} label="Approve vendor amount"><Must><input name="amount" inputMode="decimal" placeholder="Vendor amount ₹" aria-label="Vendor amount" /></Must><Must><input name="note" placeholder="Basis (contract, rental sheet)" aria-label="Basis" /></Must></ActionForm>}
          {t.status === 'issued' && c.close && d.next.label === 'Review trip closure' && step('close_trip', 'Close trip')}
          {t.status === 'issued' && <Link href={`/trips/${t.id}/print`} className="btn">Print LR</Link>}
          {issued && c.create && !d.billing?.g.delivery && (t.extra?.eway_bill || t.extra?.eway_valid_date) && <div id="eway"><ActionForm action={tripStep.bind(null, t.id, 'eway')} label="Save e-way bill date"><label className="f"><Must>E-way bill valid until</Must><input type="date" name="eway_valid_date" defaultValue={t.extra?.eway_valid_date ?? ''} /></label></ActionForm></div>}
          {t.lr_no && ['issued', 'trip_submitted'].includes(t.status) && c.create && !d.progress?.closed && !d.cancelAsk && (d.cancelStop ? <details><summary>Cancel this LR</summary><p className="muted">{d.cancelStop}.</p></details> : <details><summary>Cancel this LR</summary><p className="muted">The Administrator approves it. The LR number stays used and shows as Cancelled.</p><ActionForm action={tripStep.bind(null, t.id, 'request_cancel')} label="Ask to cancel this LR" danger><Resubmit again={d.again} kind="cancel" /><Must><input name="reason" placeholder="Reason (required)" aria-label="Reason" /></Must></ActionForm></details>)}
          {!d.unlock && !['draft', 'requisition_returned', 'cancelled'].includes(t.status) && c.askEdit && <Link href={`/admin/work-allocation?record=trip:${t.id}#ask`} className="btn secondary">Ask to correct details</Link>}
        </div></div>
    </div><aside className="rail" aria-label="Quote">
        {q && (c.fin || c.cost) && <div className="card"><h3 style={{ marginTop: 0 }}>{c.fin ? 'Quote' : 'Vendor cost'} {t.status === 'issued' ? '(frozen at issue)' : '(live, not yet issued)'}</h3>
          {q.rate ? <p>Rate <strong>{q.rate.line_ref}</strong> revision {q.rate.revision} · policy source: {q.policySource.rate}{!q.costHidden && <> · vendor cost: {q.policySource.vendorCostMode.replaceAll('_', ' ')} · advance %: {q.policySource.advance.replaceAll('_', ' ')}</>}</p> : <p className="muted">No rate selected.</p>}
          <table><tbody>{c.fin && <tr><td>Base freight</td><td>{money(q.components.base)}</td></tr>}
            {c.fin && Object.entries(q.components.charges).map(([k, v]) => <tr key={k}><td>{CHARGES.find((x) => x.key === k)?.label} (billed to client)</td><td>{money(v)}</td></tr>)}
            {Object.entries(q.components.recordedOnly).map(([k, v]) => <tr key={k}><td>{CHARGES.find((x) => x.key === k)?.label} (record only)</td><td>{money(v)}</td></tr>)}
            {c.fin && <tr><th>Revenue</th><th>{money(q.components.revenue)}</th></tr>}{!q.costHidden && <><tr><td>Vendor cost</td><td>{noCost ? '—' : money(q.components.vendorCost)}</td></tr>{Object.entries(q.components.extraCost ?? {}).map(([k, v]) => <tr key={k}><td>{k === 'diesel' ? `Diesel ${q.split?.litres ?? ''} L` : k === 'fastag' ? 'Toll' : CHARGES.find((x) => x.key === k)?.label} (additional cost)</td><td>{money(v)}</td></tr>)}{c.fin && <tr><th>Margin</th><th>{noCost ? '—' : money(q.components.margin)}</th></tr>}</>}
            {q.advance && <tr><td>{q.split ? `Advance payable (${q.advance.pct}% of freight${noDiesel ? '' : ', diesel'} and other; the rest in full)` : `Advance ${q.advance.pct}% of vendor cost (${q.advance.source.replaceAll('_', ' ')})`}</td><td>{money(q.advance.target)}</td></tr>}</tbody></table>
          </div>}
    </aside></div>}
    {on('dispatch') && <>
      {adv && A && A.status !== 'paid' && <p className="blocker" role="status"><strong>Advance still open:</strong> it is {ADVANCE_LABEL[A.status].toLowerCase()}. Billing stays blocked until it is paid. <Link href={tabHref('advances')}>Open the advance →</Link></p>}
      {d.partial && <Panel title="Part delivery on a fixed price"><p>{d.partial.entered === null ? <><strong>Freight to bill is not entered yet.</strong> The client is not billed until it is.</> : <>Freight to bill: <strong>{money(d.partial.entered)}</strong></>} The full freight is {money(d.partial.full)}; charges are added as saved.</p>
        <ActionForm action={tripStep.bind(null, t.id, 'partial_bill')} label="Save freight to bill"><label className="f"><Must>Freight to bill ₹</Must><input name="amount" inputMode="decimal" defaultValue={d.partial.entered === null ? '' : rupees(d.partial.entered)} /></label><label className="f"><Must>How it was worked out</Must><input name="note" maxLength={300} /></label></ActionForm></Panel>}
      {d.billing && <TripBilling again={d.again} part="pod" files={d.files} t={t} g={d.billing.g} adjustments={d.billing.adj} corrections={d.corrections} me={d.me} can={{ delivery: c.delivery, pod: c.pod, podReview: c.podReview, cost: c.cost, adjPropose: c.adjPropose, adjReview: c.adjReview, adjAdmin: c.adjAdmin, adjPay: c.adjPay, gstin: c.gstin, note: c.note, correction: c.correction, correctionDecide: c.correctionDecide }} />}
    </>}
    {on('advances') && !adv && <div className="card"><h3 style={{ marginTop: 0 }}>Advance status</h3>{d.advStatus ? <p><span className="badge">{ADVANCE_LABEL[d.advStatus]}</span> Waiting on: <strong>{ADVANCE_WAITING[d.advStatus]}</strong>. Billing stays blocked until the advance is paid or Finance confirms none is needed.</p> : t.advance_zero_at ? <p>Finance confirmed no advance is needed.</p> : <p>No advance has been recorded. Operations requests it, or Finance confirms none is needed.</p>}</div>}
    {on('advances') && !!adv && <>
      {A?.status === 'paid' && d.billing?.g.pod?.status !== 'accepted' && <p className="next"><strong>Advance cleared.</strong> Next for billing: <Link href={tabHref('dispatch')}>record delivery and the POD →</Link></p>}
      {t.status === 'issued' && !A && t.advance_zero_at && <p className="muted">Finance confirmed that no advance is needed on this LR: {t.advance_zero_reason}.</p>}
      {t.status === 'issued' && !A && !t.advance_zero_at && c.afin && <div className="card"><h3 style={{ marginTop: 0 }}>No advance needed?</h3><ActionForm action={tripStep.bind(null, t.id, 'zero_advance')} label="Confirm no advance needed"><Must><input name="reason" placeholder="Why (required)" aria-label="Reason" /></Must></ActionForm></div>}
      {t.status === 'issued' && adv && <div className="card"><h3 style={{ marginTop: 0 }}>First advance {A && <span className="badge">{ADVANCE_LABEL[A.status]}</span>}</h3>
        {adv.target && <p>Target: <strong>{money(adv.target.target)}</strong> ({adv.target.pct}% · {adv.target.source.replaceAll('_', ' ')}).</p>}
        {A && !['paid'].includes(A.status) && <p className="next" role="status"><strong>Waiting on:</strong> {ADVANCE_WAITING[A.status]}{['finance_review', 'pending_finance', 'pending_manager', 'pending_admin'].includes(A.status) && A.requested_by === d.me && '. You requested this advance, so someone else must approve it.'}</p>}
        {(() => { const e: any = adv.events.at(-1); return e && /returned$/.test(e.kind) && e.reason ? <div className="blocker" role="status"><strong>Returned by {e.actor_name}:</strong> {e.reason}</div> : null; })()}
        {adv.short && <p className="next"><strong>Paid {money(adv.short.short)} less than calculated.</strong> {adv.short.how === 'discount' ? 'Recorded as a discount from the vendor.' : 'The rest is paid with the vendor F&F.'}</p>}
        {A && <><table><tbody>
          {(!noDiesel || Number(A.diesel_litres) > 0) && <tr><td>Diesel {A.diesel_litres} L{A.diesel_rate_paise ? ` × ${money(A.diesel_rate_paise)} (${A.diesel_rate_source})` : ''}</td><td>{money(A.diesel_paise)}</td></tr>}
          {[['cash_trf', 'Cash / transfer'], ['fastag', 'FASTag / toll'], ['loading', 'Loading'], ['unloading', 'Unloading'], ['bhatta', 'Driver bhatta'], ['other', 'Other']].map(([k, l]) => <tr key={k}><td>{l}</td><td>{money(A[`${k}_paise`])}</td></tr>)}
          <tr><th>Total</th><th>{money(A.total_paise)}</th></tr><tr><td>Bank part (total − diesel)</td><td>{money(A.bank_paise)}</td></tr><tr><td>Beneficiary</td><td>{d.vendors.find((v: any) => v.id === A.vendor_id)?.name ?? (A.payee_set_by ? 'Chosen by Finance' : 'GST-billing vendor')}</td></tr><tr><td>Pump discount (tracked separately)</td><td>{money(A.diesel_discount_paise)}</td></tr></tbody></table>
          {adv.reimbursables.length > 0 && <><h4>Client-reimbursable amounts (accepted ones become a proposed extra charge under Billing)</h4><table><tbody>{adv.reimbursables.map((r: any) => <tr key={r.id}><td>{r.kind}</td><td>{money(r.amount_paise)}</td><td><span className="badge">{r.status}</span></td><td>{r.status === 'staged' && c.afin && <><ActionForm action={reimbursableAction.bind(null, r.id, t.id, 'accepted')} label="Accept" /><ActionForm action={reimbursableAction.bind(null, r.id, t.id, 'rejected')} label="Reject" danger /></>}</td></tr>)}</tbody></table></>}
          <div className="actions">
            {['draft', 'returned'].includes(A.status) && (adv.mine || !d.me) && advStep('submit', A.status === 'returned' ? 'Resubmit to Finance' : 'Submit to Finance')}
            {['finance_review', 'pending_finance'].includes(A.status) && c.afin && A.requested_by !== d.me && <>{(!d.me || A.status === 'pending_finance' || adv.routing !== 'escalate') && advStep('finance_accept', 'Accept')}{A.status === 'finance_review' && adv.routing === 'escalate' && advStep('finance_escalate', 'Escalate to Manager')}{advStep('finance_return', 'Return to Operations Manager', true, true)}{A.status === 'finance_review' && adv.routing === 'escalate' && <span className="muted">This is above the per-trip advance limit{d.me ? ', so it goes to the Operations Manager, then the Administrator.' : '. As Administrator you can still accept it now.'}</span>}</>}
            {A.status === 'pending_manager' && c.amgr && <>{advStep('manager_approve', 'Approve (Manager)')}{advStep('manager_return', 'Return to Operations Manager', true, true)}</>}
            {c.payee && (A.status !== 'approved' || c.advFinance) && ['draft', 'finance_review', 'pending_manager', 'pending_admin', 'pending_finance', 'approved', 'returned'].includes(A.status) && <ActionForm action={advanceStep.bind(null, A.id, t.id, 'set_payee')} label="Set beneficiary"><label className="f">Pay to<select name="payee_id" defaultValue={A.vendor_id}>{d.vendors.map((v: any) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label><input name="reason" placeholder="Reason if different from the GST-billing vendor" aria-label="Reason" /></ActionForm>}
            {c.utr && c.verify && t.missing_reason && A.status === 'approved' && <ActionForm action={advanceStep.bind(null, A.id, t.id, 'link_utr')} label="Link existing UTR"><Must><input name="utr" placeholder="UTR" aria-label="UTR" /></Must><Must><input type="date" name="paid_on" aria-label="Paid on" /></Must><Must><input name="amount" inputMode="decimal" placeholder="Full bank amount ₹" aria-label="Amount" /></Must></ActionForm>}
            {A.status === 'pending_admin' && c.aadm && <>{advStep('admin_approve', 'Approve (Administrator)')}{advStep('admin_return', 'Return to Operations Manager', true, true)}</>}
          </div></>}
        {c.request && (A?.status === 'returned' || !A || (A.status === 'draft' && (!t.quote?.split || t.charges?.no_advance === '1'))) && <details open={!A}><summary>{A ? 'Revise the advance' : 'Request the advance'}</summary>
          <ActionForm action={advanceSaveAction.bind(null, t.id)} label="Save draft">
            <div className="grid2" style={{ width: '100%' }}>
              {[['cash_trf', 'Cash / transfer ₹'], ['fastag', 'FASTag / toll ₹'], ['loading', 'Loading ₹'], ['unloading', 'Unloading ₹'], ['bhatta', 'Driver bhatta ₹'], ['other', 'Other ₹']].map(([k, l]) => <label className="f" key={k}>{l}<input name={k} inputMode="decimal" defaultValue={had(A?.[`${k}_paise`])} /></label>)}
              {!noDiesel && <><label className="f">Diesel litres<input name="diesel_litres" inputMode="decimal" placeholder="0.00" defaultValue={Number(A?.diesel_litres) > 0 ? String(A.diesel_litres) : ''} /></label>
              <label className="f">Petrol pump<select name="pump_id" defaultValue={A?.pump_id ?? ''}><option value="">None</option>{adv.pumps.map((p: any) => <option key={p.id} value={p.id}>{p.name} — {p.location}</option>)}</select></label></>}
              <label className="f">Reimbursable toll ₹ (staged, not part of advance)<input name="reimbursable_toll" inputMode="decimal" defaultValue={had(adv.reimbursables.find((r: any) => r.kind === 'toll' && r.status === 'staged')?.amount_paise)} /></label>
              <label className="f">Basis<select name="basis" defaultValue={A?.basis ?? 'quote'}><option value="quote">Quote vendor cost</option><option value="actual">Actual vendor amount</option></select></label>
              <label className="f">Actual amount ₹ (only for an actual vendor amount)<input name="basis_amount" inputMode="decimal" defaultValue={A?.basis === 'actual' ? had(A.basis_amount_paise) : ''} /></label><label className="f">Reason for using the actual amount<input name="basis_reason" defaultValue={A?.basis === 'actual' ? A.diesel_rate_reason ?? '' : ''} /></label>
            </div>
            <button type="submit" name="_intent" value="submit">Save and submit to Finance</button>
          </ActionForm></details>}
        {!A && !c.request && <p className="muted">No advance has been requested yet.</p>}
      </div>}
    </>}
    {on('billing') && <>
      {d.invoices.length > 0 || d.settlements.length > 0 ? <div className="card"><h3 style={{ marginTop: 0 }}>Linked records</h3><ul className="plainlist">
        {d.invoices.map((i: any) => <li key={i.id}>Client invoice <Link href={`/invoices/${i.id}`}>{i.invoice_no ?? 'draft'}</Link> <span className="badge">{i.status}</span> · {money(i.gross_paise)}{i.outstanding !== null && <> · <strong>{i.outstanding > 0n ? `${money(i.outstanding)} still outstanding` : 'fully collected'}</strong></>}</li>)}
        {d.settlements.map((s: any) => <li key={s.id}>Vendor settlement <Link href={`/settlements/${s.id}`}>{s.settlement_no ?? s.month}</Link> <span className="badge">{s.status}</span></li>)}</ul></div>
        : issued && <p className="muted">No client invoice or vendor settlement includes this LR yet.</p>}
      {d.billing && <TripBilling part="billing" t={t} g={d.billing.g} adjustments={d.billing.adj} corrections={d.corrections} me={d.me} can={{ delivery: c.delivery, pod: c.pod, podReview: c.podReview, cost: c.cost, adjPropose: c.adjPropose, adjReview: c.adjReview, adjAdmin: c.adjAdmin, adjPay: c.adjPay, gstin: c.gstin, note: c.note, correction: c.correction, correctionDecide: c.correctionDecide }} />}
    </>}
    {on('history') && <>
        <div className="card"><h3 style={{ marginTop: 0 }}>Timeline</h3>
          <ol className="timeline">{d.events.map((e: any) => <li key={e.id}><strong>{e.kind.replace(/_/g, ' ')}</strong> <span className="muted">by {e.actor_name} ({e.actor_role.replace('_', ' ')}) · {formatIst(e.at)}</span>{e.reason && <div>“{e.reason}”</div>}{e.detail?.lrNo && <div>Trip {e.detail.tripNo} · LR {e.detail.lrNo}</div>}</li>)}
            {adv?.events.map((e: any) => <li key={`a${e.id}`}><strong>Advance: {e.kind.replace(/_/g, ' ')}</strong> <span className="muted">by {e.actor_name} · {formatIst(e.at)}</span>{e.reason && <div>“{e.reason}”</div>}{e.detail?.utr && <div>UTR {e.detail.utr} · paid {e.detail.paidOn}</div>}</li>)}
            {d.next.role && <li className="pending"><span className="muted">Pending: {d.next.label} ({d.next.role})</span></li>}</ol></div>
    </>}
  </>);
}
