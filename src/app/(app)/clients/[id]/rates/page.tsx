import Link from 'next/link';
import { notFound } from 'next/navigation';
import { run } from '@/lib/server';
import { getRecord } from '@/lib/masters/service';
import { ratesForClient, selectRate } from '@/lib/rates';
import { can } from '@/lib/access';
import { formatInr } from '@/lib/money';
import { formatIst, istDate } from '@/lib/time';
import { AppError } from '@/lib/errors';

export default async function ClientRates({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { id } = await params; const sp = await searchParams;
  let d;
  try {
    d = await run(async (db, actor) => {
      const client = await getRecord(db, actor, 'client', id);
      const rates = await ratesForClient(db, actor, id, true);
      const today = istDate(new Date());
      const current = await selectRate(db, actor, { clientId: id, tripDate: today }).catch(() => null);
      return { client, rates, current, today, canWrite: can(actor, 'rate.write') };
    });
  } catch (e) { if (e instanceof AppError && e.code === 'not_found') notFound(); throw e; }
  const now = new Date();
  return (<>
    <h2>Rates — {d.client.name}</h2>
    {sp.new && <div className="ok">Client saved. Add the first rate line below.</div>}
    <p>{d.rates.filter((r) => r.status === 'active' && r.approval_status === 'approved').length === 0 ? <span className="badge warn">No configured rate</span> : d.current?.status === 'selected' ? <span className="badge good">Current rate today: {d.current.rate.line_ref}</span> : <span className="badge warn">No current rate for {d.today} (unrestricted lookup)</span>}</p>
    {d.canWrite && !d.client.status.includes('archived') && <p><Link href={`/masters/rate_line/new?client=${id}`}><button>Add rate line</button></Link></p>}
    <table><thead><tr><th>Line</th><th>Model</th><th>Applies</th><th>Activates (IST)</th><th>Revenue / trip</th><th>Vendor / trip</th><th>Advance</th><th>State</th><th>Approval</th></tr></thead><tbody>
      {d.rates.map((r) => { const live = new Date(r.activation_at) <= now; return <tr key={r.id}>
        <td><Link href={`/masters/rate_line/${r.id}`}>{r.line_ref}</Link></td><td>{r.business_model.replace(/_/g, ' ')}</td><td>{r.applicable_from} → {r.applicable_to ?? 'open'}</td><td>{formatIst(r.activation_at)}</td>
        <td>{r.revenue_paise ? formatInr(r.revenue_paise) : '—'}</td><td>{r.vendor_payable_paise ? formatInr(r.vendor_payable_paise) : '—'}</td><td>{r.advance_override_pct ? `${r.advance_override_pct}%` : '—'}</td>
        <td><span className={`badge ${r.status === 'archived' ? 'bad' : live ? 'good' : 'warn'}`}>{r.status === 'archived' ? 'archived' : live ? 'active' : 'scheduled'}</span></td><td><span className={`badge ${r.approval_status === 'approved' ? 'good' : r.approval_status === 'rejected' ? 'bad' : 'warn'}`}>{r.approval_status}</span></td></tr>; })}</tbody></table></>);
}
