import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { listHistoricTrips } from '@/lib/history-import';
import { formatInr } from '@/lib/money';
import { PageHead } from '@/components/ui';

export default async function History({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const q = ((await searchParams).q ?? '').slice(0, 80);
  const rows = await runOrDenied((db, a) => listHistoricTrips(db, a, q));
  if (!rows) notFound();
  return (<><PageHead title="Old trips (imported history)" desc="Trips from before go-live, loaded from CSV. You can look at them but not change them. Shows up to 500; load more from Import data." />
    <form className="inline-form"><input name="q" defaultValue={q} placeholder="LR, client, vendor or vehicle" aria-label="Search old trips" /><button>Search</button></form>
    <table><thead><tr><th>LR</th><th>Date</th><th>Client</th><th>Vendor</th><th>Vehicle</th><th>Route</th><th>Tonnes</th><th>Freight</th><th>Vendor cost</th><th>Advance</th><th>Status</th></tr></thead><tbody>
      {rows.map((r) => <tr key={r.lr_no}><td>{r.lr_no}</td><td>{r.trip_date}</td><td>{r.client_name}</td><td>{r.vendor_name ?? '—'}</td><td>{r.vehicle_no ?? '—'}</td><td>{[r.from_place, r.to_place].filter(Boolean).join(' → ') || '—'}</td><td className="num">{r.tonnes ?? '—'}</td><td className="num">{r.freight_paise ? formatInr(r.freight_paise) : '—'}</td><td className="num">{r.vendor_cost_paise ? formatInr(r.vendor_cost_paise) : '—'}</td><td className="num">{r.advance_paise ? formatInr(r.advance_paise) : '—'}</td><td>{r.status ?? '—'}</td></tr>)}
      {!rows.length && <tr><td colSpan={11} className="muted">No old trips{q ? ' match' : ' imported yet'}.</td></tr>}</tbody></table></>);
}
