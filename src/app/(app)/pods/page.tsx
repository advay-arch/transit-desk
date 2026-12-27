import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { listPods } from '@/lib/history';
import { istDate } from '@/lib/time';
import { PageHead, Pill } from '@/components/ui';

export default async function Pods({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const rows = await runOrDenied((db, a) => listPods(db, a, { asOf: istDate(new Date()), history: sp.history === '1' }));
  if (!rows) return <Denied />;
  return (<>
    <PageHead title="POD register" desc="Every delivered LR and where its proof of delivery stands. Click an LR to see the delivery and the proof files." />
    <p className="muted">{sp.history === '1' ? <>Showing the current financial year plus the previous two, and anything unresolved. <Link href="/pods">Back to the latest 15 months</Link></> : <>Showing the latest 15 months and anything unresolved. <Link href="/pods?history=1">Retrieve History</Link></>}</p>
    <table><thead><tr><th>LR</th><th>Client</th><th>Service month</th><th>Status</th><th>Eligible month</th><th>Accepted</th><th>Flags</th></tr></thead><tbody>
      {rows.map((r) => <tr key={r.id}><td><Link href={`/trips/${r.trip_id}`}>{r.lr_no ?? r.hard_lr_ref}</Link></td><td>{r.client_name}</td><td>{r.service_month}</td><td><Pill tone={r.status === 'accepted' ? 'good' : 'warn'}>{r.status}</Pill></td><td>{r.eligible_month ?? '—'}</td><td>{r.accepted_date ?? '—'}</td>
        <td>{r.late && <span className="badge warn">Late</span>} {r.forfeited && <span className="badge bad">Day-46 forfeiture</span>} {r.proofs > 0 && `${r.proofs} proof file(s)`}</td></tr>)}
      {!rows.length && <tr><td colSpan={7} className="muted">No PODs in this view.</td></tr>}</tbody></table>
  </>);
}
