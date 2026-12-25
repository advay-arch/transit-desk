import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { getTrip } from '@/lib/trips';
import { notFound } from 'next/navigation';

// Internal sample layout: the company's consignment-note format was not supplied with the pack, so this is clearly labelled and not for customer use.
export default async function PrintLr({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await runOrDenied((db, a) => getTrip(db, a, id));
  if (!d) return <Denied />;
  const t = d.trip; const n = d.names;
  if (t.status !== 'issued') notFound();
  return (<div className="lr-print"><div className="sample">SAMPLE FORMAT — internal print, not the supplied consignment-note layout</div>
    <h2 style={{ margin: 0 }}>Advay Corporation (synthetic) — Lorry Receipt</h2>
    <table><tbody>
      <tr><th>LR No. (system)</th><td>{t.lr_no}</td><th>Hard-copy LR ref (portal id)</th><td>{t.hard_lr_ref}</td></tr>
      <tr><th>Trip No.</th><td>{t.trip_no}</td><th>Trip date</th><td>{t.trip_date}</td></tr>
      <tr><th>Client</th><td>{n.client}</td><th>Consignee</th><td>{t.consignee}</td></tr>
      <tr><th>From</th><td>{n.origin}</td><th>To</th><td>{n.destination}</td></tr>
      <tr><th>Vehicle</th><td>{n.vehicle}</td><th>Driver</th><td>{n.driver ?? '—'}</td></tr>
      <tr><th>Primary vendor</th><td>{n.primary_vendor}</td><th>Billing vendor</th><td>{n.billing_vendor}</td></tr>
      <tr><th>Tonnes</th><td>{String(t.tonnes)}</td><th>Issued</th><td>{new Date(t.issued_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</td></tr>
    </tbody></table>
    <table><thead><tr><th>Description of goods</th><th>Packages</th><th>Gross kg</th><th>Net kg</th></tr></thead><tbody>
      {(t.goods as any[]).map((g, i) => <tr key={i}><td>{g.description}</td><td>{g.packages}</td><td>{g.gross_kg}</td><td>{g.net_kg}</td></tr>)}</tbody></table>
    {Object.keys(t.extra ?? {}).length > 0 && <p>{Object.entries(t.extra).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(' · ')}</p>}
    <p className="noprint muted">Print with your browser (Ctrl/Cmd+P).</p></div>);
}
