import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { getBatch } from '@/lib/advances';
import { formatInr } from '@/lib/money';
import { formatIst, istDate } from '@/lib/time';
import { ActionForm } from '@/components/MasterForm';
import { batchStep, paymentAction, paymentReturnAction } from '@/app/actions-p2';

export default async function BatchPage({ params }: { params: Promise<{ batch: string }> }) {
  const { batch: id } = await params;
  const d = await runOrDenied(async (db, a) => ({ ...(await getBatch(db, a, id)), me: a.employeeId, verify: can(a, 'advance.verify'), utr: can(a, 'advance.utr'), names: Object.fromEntries((await db.query('select id, full_name from employees')).rows.map((r) => [r.id, r.full_name])) as Record<string, string> }));
  if (!d) return <Denied />;
  const b = d.batch; const paidBy = new Map(d.payments.filter((p) => p.status === 'recorded').map((p) => [p.vendor_id, p]));
  return (<><p><Link href="/advances">← Advances</Link></p>
    <h2>Sheet {b.batch_no} <span className="badge">{b.status}</span></h2>
    <p className="muted">Sheet date {b.sheet_date} · prepared by {d.names[b.prepared_by]}{b.verified_by && ` · checked by ${d.names[b.verified_by]} ${formatIst(b.verified_at)}`}{b.return_reason && ` · returned: ${b.return_reason}`}. Bank details are masked. Payments here are synthetic records; no money moves.</p>
    <div className="actions noprint"><a className="btn" href={`/api/advances/${b.id}/export`}>Export Excel (internal)</a>
      {b.status === 'draft' && d.verify && (b.prepared_by === d.me ? <span className="muted">You prepared this sheet; a different Finance checker must verify it.</span> : <><ActionForm action={batchStep.bind(null, b.id, 'verify')} label="Verify sheet" /><ActionForm action={batchStep.bind(null, b.id, 'return')} label="Return" danger><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm></>)}
      {b.status === 'verified' && d.verify && b.prepared_by !== d.me && <ActionForm action={batchStep.bind(null, b.id, 'return')} label="Return sheet" danger><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm>}</div>
    {d.groups.map((g) => { const p = paidBy.get(g.vendorId); return (<div className="card" key={g.vendorId}><h3 style={{ marginTop: 0 }}>{g.vendor}</h3>
      <table><thead><tr><th>LR</th><th>Hard-copy</th><th>Date</th><th>Vehicle</th><th>Route</th><th>Diesel L</th><th>Diesel ₹</th><th>Bank ₹</th><th>Total ₹</th><th>Payee (frozen at verification)</th></tr></thead><tbody>
        {g.rows.map((r) => <tr key={r.id}><td>{r.lr_no}</td><td>{r.hard_lr_ref}</td><td>{r.trip_date}</td><td>{r.vehicle_number}</td><td>{r.route_name}</td><td>{r.diesel_litres}</td><td>{formatInr(r.diesel_paise)}</td><td>{formatInr(r.bank_paise)}</td><td>{formatInr(r.total_paise)}</td><td>{r.payee ? `${r.payee.bankName} ****${r.payee.accountLast4}` : b.status === 'draft' ? 'frozen on verification' : '—'}</td></tr>)}
        <tr><th colSpan={6}>Vendor total</th><th>{formatInr(g.diesel)}</th><th>{formatInr(g.bank)}</th><th>{formatInr(g.total)}</th><th></th></tr></tbody></table>
      {p ? <p><span className="badge good">{p.kind === 'diesel_only' ? 'Diesel-only receipt recorded' : `UTR ${p.utr}`}</span> paid {p.paid_on} · {formatInr(p.amount_paise)} · recorded {formatIst(p.recorded_at)} by {d.names[p.recorded_by]}
        {d.utr && p.kind === 'bank' && <ActionForm action={paymentReturnAction.bind(null, b.id, p.id)} label="Mark returned" danger><input name="reason" placeholder="Reason" aria-label="Reason" /></ActionForm>}</p>
        : b.status === 'verified' && d.utr ? <ActionForm action={paymentAction.bind(null, b.id, g.vendorId)} label={g.bank === 0n ? 'Record diesel-only receipt' : 'Record payment (synthetic)'}>
          <input type="date" name="paid_on" defaultValue={istDate(new Date())} aria-label="Payment date" />{g.bank > 0n && <><input name="utr" placeholder="UTR (synthetic)" aria-label="UTR" size={18} /><input name="amount" placeholder={`Amount ₹ (${(Number(g.bank) / 100).toFixed(2)})`} aria-label="Amount paid" inputMode="decimal" /></>}</ActionForm> : null}
    </div>); })}</>);
}
