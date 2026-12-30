import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { listHistoricTrips } from '@/lib/history-import';
import { formatInr } from '@/lib/money';
import { PageHead } from '@/components/ui';
import { Pager, pageOf } from '@/components/Pager';

export default async function History({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const sp = await searchParams; const q = (sp.q ?? '').slice(0, 80);
  const rows = await runOrDenied((db, a) => listHistoricTrips(db, a, q));
  if (!rows) notFound();
  const pg = pageOf(rows, sp.page);
  return (<><PageHead title="Old trips (imported history)" desc="Trips from before go-live, loaded from CSV. You can look at them but not change them. Shows up to 500; load more from Import data." />
    <form className="toolbar" role="search"><input name="q" defaultValue={q} placeholder="LR, client, vendor or vehicle" aria-label="Search old trips" /><button>Search</button></form><div className="scrollx">
    <table className="cardrows"><thead><tr><th>LR</th><th>Date</th><th>Client</th><th>Vendor</th><th>Vehicle</th><th>Tonnes</th><th>Freight</th><th>Vendor cost</th><th>Advance</th><th>Status</th></tr></thead><tbody>
      {pg.rows.map((r) => <tr key={r.lr_no}><td>{r.lr_no}</td><td>{r.trip_date}</td><td>{r.client_name}</td><td>{r.vendor_name ?? '—'}</td><td>{r.vehicle_no ?? '—'}</td><td className="num">{r.tonnes ?? '—'}</td><td className="num">{r.freight_paise ? formatInr(r.freight_paise) : '—'}</td><td className="num">{r.vendor_cost_paise ? formatInr(r.vendor_cost_paise) : '—'}</td><td className="num">{r.advance_paise ? formatInr(r.advance_paise) : '—'}</td><td>{r.status ?? '—'}</td></tr>)}
      {!rows.length && <tr><td colSpan={10} className="muted">No old trips{q ? ' match' : ' imported yet'}.</td></tr>}</tbody></table></div><Pager of={pg} path="/history" sp={sp} /></>);
}
