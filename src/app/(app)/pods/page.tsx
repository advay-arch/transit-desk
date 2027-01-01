import Link from 'next/link';
import { RangeSwitch } from '@/components/List';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { listPods } from '@/lib/history';
import { istDate } from '@/lib/time';
import { Flow, PageHead, Pill } from '@/components/ui';
import { POD_LABEL } from '@/lib/delivery';
import { Pager, pageOf } from '@/components/Pager';

export default async function Pods({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const rows = await runOrDenied((db, a) => listPods(db, a, { asOf: istDate(new Date()), history: sp.history === '1' }));
  if (!rows) return <Denied />;
  const keep = sp.history === '1' ? 'history=1' : '';
  const shown = sp.status ? rows.filter((r) => r.status === sp.status) : rows;
  const pg = pageOf(shown, sp.page);
  return (<>
    <PageHead title="POD register" desc="Every delivered LR and where its proof of delivery stands. Click an LR to see the delivery and the proof files." />
    <div className="listbar"><span /><RangeSwitch path="/pods" full={sp.history === '1'} sp={sp} /></div>
    <Flow label="POD stages" steps={['missing', 'submitted', 'insufficient', 'rejected', 'accepted'].map((k) => ({ label: POD_LABEL[k], n: rows.filter((r) => r.status === k).length, on: sp.status === k, info: k === 'accepted', href: `/pods?${[keep, sp.status === k ? '' : `status=${k}`].filter(Boolean).join('&')}` }))} />
    <table className="stacked cardrows"><thead><tr><th>LR</th><th>Client</th><th>Service month</th><th>Status</th><th>Eligible month</th><th>Accepted</th><th>Flags</th></tr></thead><tbody>
      {pg.rows.map((r) => <tr key={r.id}><td data-label="LR"><Link href={`/trips/${r.trip_id}?tab=dispatch`}>{r.lr_no ?? r.hard_lr_ref ?? 'Draft'}</Link></td><td data-label="Client">{r.client_name}</td><td data-label="Service month">{r.service_month}</td><td data-label="Status"><Pill tone={r.status === 'accepted' ? 'good' : r.status === 'rejected' || r.status === 'insufficient' ? 'bad' : 'warn'}>{POD_LABEL[r.status] ?? r.status}</Pill></td><td data-label="Eligible month">{r.eligible_month ?? '—'}</td><td data-label="Accepted">{r.accepted_date ?? '—'}</td>
        <td data-label="Flags">{r.late && <span className="badge warn">Late</span>} {r.forfeited && <span className="badge bad">Day-46 forfeiture</span>} {r.proofs > 0 && `${r.proofs} proof file(s)`}</td></tr>)}
      {!shown.length && <tr><td colSpan={7} className="muted">No PODs in this view.</td></tr>}</tbody></table><Pager of={pg} path="/pods" sp={sp} />
  </>);
}
