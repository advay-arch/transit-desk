import { Must } from '@/components/Must';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { getBatch, SHEET_LABEL } from '@/lib/advances';
import { formatInr } from '@/lib/money';
import { formatIst, istDate } from '@/lib/time';
import { ActionForm } from '@/components/MasterForm';
import { Stats } from '@/components/ui';
import { batchStep, paymentAction, paymentReturnAction, returnDecisionAction } from '@/app/actions-p2';

export default async function BatchPage({ params, searchParams }: { params: Promise<{ batch: string }>; searchParams: Promise<{ tab?: string }> }) {
  const { batch: id } = await params; const { tab: wantTab } = await searchParams;
  const d = await runOrDenied(async (db, a) => ({ ...(await getBatch(db, a, id)), me: isAdmin(a) ? '' : a.employeeId, verify: can(a, 'advance.verify'), utr: can(a, 'advance.utr'), names: Object.fromEntries((await db.query('select id, full_name from employees')).rows.map((r) => [r.id, r.full_name])) as Record<string, string> }));
  if (!d) return <Denied />;
  const b = d.batch; const paidBy = new Map(d.payments.filter((p) => p.status === 'recorded').map((p) => [p.vendor_id, p]));
  const tab = ['overview', 'allocations', 'history', 'all'].includes(wantTab ?? '') ? wantTab! : 'overview'; const on = (k: string) => tab === 'all' || tab === k;
  const groups = d.groups; const sum = (f: (g: (typeof groups)[number]) => bigint) => groups.reduce((n, g) => n + f(g), 0n);
  const unpaid = d.groups.filter((g) => !paidBy.has(g.vendorId)).length;
  const next = b.status === 'draft' ? (d.verify ? (b.prepared_by === d.me ? 'A different Finance checker must verify this sheet.' : 'Verify the sheet or return it.') : 'Waiting for a Finance checker.')
    : b.status === 'verified' ? (unpaid ? `${unpaid} vendor payment${unpaid === 1 ? '' : 's'} still to record${d.utr ? '' : ' by Finance'}.` : 'All payments recorded.') : 'Nothing further on this sheet.';
  return (<><p className="back"><Link href="/advances?view=sheets">← Advances</Link></p>
    <h2>Sheet {b.batch_no} <span className="badge">{SHEET_LABEL[b.status] ?? b.status}</span></h2>
    <div className="next"><strong>Next:</strong> {next}</div>
    <Stats items={[{ label: 'Bank total', value: formatInr(sum((g) => g.bank)) }, { label: 'Diesel total', value: formatInr(sum((g) => g.diesel)) }, { label: 'Sheet total', value: formatInr(sum((g) => g.total)) }, { label: 'Vendors paid', value: `${d.groups.length - unpaid} of ${d.groups.length}` }]} />
    <div className="actions noprint"><a className="btn secondary" href={`/api/advances/${b.id}/export`}>Export Excel (internal)</a>
      {b.status === 'draft' && d.verify && (b.prepared_by === d.me ? <span className="muted">You prepared this sheet; a different Finance checker must verify it.</span> : <><ActionForm action={batchStep.bind(null, b.id, 'verify')} label="Verify sheet" primary /><ActionForm action={batchStep.bind(null, b.id, 'return')} label="Return" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm></>)}
      {b.status === 'verified' && d.verify && b.prepared_by !== d.me && <ActionForm action={batchStep.bind(null, b.id, 'return')} label="Return sheet" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm>}</div>
    <nav className="tabs" aria-label="Sheet sections">{[['overview', 'Vendors & payments'], ['allocations', 'LR allocations'], ['history', 'History']].map(([k, l]) => <Link key={k} href={`/advances/${b.id}?tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}</Link>)}</nav>
    {on('overview') && d.groups.map((g) => { const p = paidBy.get(g.vendorId); return (<div className="card" key={g.vendorId}><h3 style={{ marginTop: 0 }}>{g.vendor}</h3>
      <dl className="kv"><dt>Bank</dt><dd>{formatInr(g.bank)}</dd><dt>Diesel</dt><dd>{formatInr(g.diesel)}</dd><dt>Total</dt><dd>{formatInr(g.total)} across {g.rows.length} LR{g.rows.length === 1 ? '' : 's'}</dd></dl>
      {p ? <div className="paid"><span className="badge good">{p.kind === 'diesel_only' ? 'Diesel-only receipt recorded' : `UTR ${p.utr}`}</span> paid {p.paid_on} · {formatInr(p.amount_paise)}{Number(p.short_paise) > 0 && ` · ${formatInr(p.short_paise)} short, ${p.short_treatment === 'discount' ? 'taken as discount' : 'to be paid in F&F'}`} · recorded {formatIst(p.recorded_at)} by {d.names[p.recorded_by]}
        {p.return_requested_by && <p className="next" role="status">Return reported ({p.return_reason}). {d.verify && p.return_requested_by !== d.me ? 'Check it with the bank, then decide.' : 'Waiting for the Finance Head.'}</p>}
        {p.return_requested_by && d.verify && p.return_requested_by !== d.me && <><ActionForm action={returnDecisionAction.bind(null, b.id, p.id, 'approve')} label="Approve return" danger /><ActionForm action={returnDecisionAction.bind(null, b.id, p.id, 'reject')} label="Keep as paid" /></>}
        {!p.return_requested_by && d.utr && p.kind === 'bank' && <ActionForm action={paymentReturnAction.bind(null, b.id, p.id)} label="Mark returned" danger><Must><input name="reason" placeholder="Reason" aria-label="Reason" /></Must></ActionForm>}</div>
        : b.status === 'verified' && d.utr ? <ActionForm action={paymentAction.bind(null, b.id, g.vendorId)} label={g.bank === 0n ? 'Record diesel-only receipt' : 'Record payment'} primary>
          <Must><input type="date" name="paid_on" defaultValue={istDate(new Date())} aria-label="Payment date" /></Must>{g.bank > 0n && <><Must><input name="utr" placeholder="UTR" aria-label="UTR" size={18} /></Must><Must><input name="amount" placeholder={`Amount ₹ (${(Number(g.bank) / 100).toFixed(2)})`} aria-label="Amount paid" inputMode="decimal" /></Must>
            <select name="short_treatment" aria-label="If paying less" defaultValue=""><option value="">If paying less: choose…</option><option value="discount">Difference is a discount</option><option value="later">Difference to be paid later (in F&amp;F)</option></select></>}</ActionForm> : <p className="muted">Not paid yet.</p>}
    </div>); })}
    {on('allocations') && d.groups.map((g) => (<div className="card" key={g.vendorId}><h3 style={{ marginTop: 0 }}>{g.vendor}</h3>
      <table className="cardrows"><thead><tr><th>LR</th><th>Hard-copy</th><th>Date</th><th>Vehicle</th><th>Diesel L</th><th>Diesel ₹</th><th>Bank ₹</th><th>Total ₹</th><th>Payee (frozen at verification)</th></tr></thead><tbody>
        {g.rows.map((r) => <tr key={r.id}><td><Link href={`/trips/${r.trip_id}?tab=advances`}>{r.lr_no}</Link></td><td>{r.hard_lr_ref}</td><td>{r.trip_date}</td><td>{r.vehicle_number}</td><td>{r.diesel_litres}</td><td>{formatInr(r.diesel_paise)}</td><td>{formatInr(r.bank_paise)}</td><td>{formatInr(r.total_paise)}</td><td>{r.payee ? `${r.payee.bankName} ****${r.payee.accountLast4}` : b.status === 'draft' ? 'frozen on verification' : '—'}</td></tr>)}
        <tr><th colSpan={6}>Vendor total</th><th>{formatInr(g.diesel)}</th><th>{formatInr(g.bank)}</th><th>{formatInr(g.total)}</th><th></th></tr></tbody></table></div>))}
    {on('history') && <div className="card"><h3 style={{ marginTop: 0 }}>History</h3><ol className="timeline">
      <li><strong>Prepared</strong> <span className="muted">by {d.names[b.prepared_by]} · sheet date {b.sheet_date}</span></li>
      {b.verified_by && <li><strong>Verified</strong> <span className="muted">by {d.names[b.verified_by]} · {formatIst(b.verified_at)}</span></li>}
      {b.return_reason && <li><strong>Returned</strong> <span className="muted">{b.return_reason}</span></li>}
      {d.payments.map((p) => <li key={p.id}><strong>{p.status === 'recorded' ? 'Payment recorded' : 'Payment returned'}</strong> <span className="muted">{p.kind === 'diesel_only' ? 'diesel-only' : `UTR ${p.utr}`} · {formatInr(p.amount_paise)} · {formatIst(p.recorded_at)} by {d.names[p.recorded_by]}</span></li>)}</ol>
      </div>}
  </>);
}
