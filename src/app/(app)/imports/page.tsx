import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { run } from '@/lib/server';
import { listBatches } from '@/lib/imports';
import { IMPORT_ORDER, MASTERS } from '@/lib/masters/registry';
import { canImport } from '@/lib/masters/service';
import { ImportPanel } from '@/components/ImportPanel';
import { formatIst } from '@/lib/time';
import { HISTORY, kindAbility } from '@/lib/history-import';
import { can, isAdmin } from '@/lib/access';
import { Pager, pageOf } from '@/components/Pager';
import { SavedStep, savedStep } from '@/components/SavedStep';

export default async function Imports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await run(async (db, a) => ({ step: savedStep(a, sp),
    // the same rules the batch page applies, so a row is a link only when it opens
    opens: (await listBatches(db, a)).filter((b) => (b.requires_approval && can(a, 'import.approve')) || (b.master in HISTORY ? can(a, kindAbility(b.master)) : canImport(a, b.master) || can(a, MASTERS[b.master as keyof typeof MASTERS].writeAbility))).map((b) => b.id as string),
    hidden: ([['/pods', 'report.counts'], ['/fleet/readings', 'reading.view'], ['/advances', 'advance.view'], ['/collections', 'receipt.record'], ['/admin/access', 'employee.manage']] as const).filter(([, x]) => !can(a, x)).map(([h]) => h as string),
    batches: await listBatches(db, a), me: a.employeeId, mine: isAdmin(a) ? '' : a.employeeId, masters: [...IMPORT_ORDER.filter((e) => canImport(a, e)).map((e) => ({ value: e, label: MASTERS[e].plural })), ...((Object.keys(HISTORY) as (keyof typeof HISTORY)[]).filter((k) => can(a, kindAbility(k))).map((k) => ({ value: k, label: HISTORY[k].label })))] }));
  const pg = pageOf(d.batches.filter((b) => d.opens.includes(b.id) || b.created_by === d.me).filter((b) => sp.filter === 'approval' ? b.requires_approval && b.status === 'previewed' && b.valid_rows > 0 && d.mine !== b.created_by : sp.filter === 'problems' ? b.error_rows > 0 && b.status === 'previewed' : true), sp.page);
  return (<><SavedStep step={d.step} /><PageHead title="Import data" desc="Add many records from Excel or CSV in three steps: download the template, fill it in, upload it here. Nothing is saved until you confirm the preview." />
    {d.masters.length ? <>
      <section className="card"><h3>1. Download template</h3>
        <ul className="templates">{d.masters.map((m) => <li key={m.value}><strong>{m.label}</strong><a className="btn secondary sm" href={`/api/imports/template?master=${m.value}&format=xlsx`} aria-label={`${m.label} as Excel`}>Excel</a><a className="btn secondary sm" href={`/api/imports/template?master=${m.value}&format=csv`} aria-label={`${m.label} as CSV`}>CSV</a></li>)}</ul>
        </section>
      <ImportPanel types={d.masters} initial={sp.master} />
    </> : <p className="muted">Your role cannot import anything.</p>}
    <h3>Past uploads{sp.filter && <span className="muted"> — {sp.filter === 'approval' ? 'waiting for a Finance Head' : 'with problem rows, nothing applied'} · <Link href="/imports">show all</Link></span>}</h3><div className="scrollx"><table className="cardrows"><thead><tr><th>When (IST)</th><th>Master</th><th>File</th><th>Rows</th><th>Problems</th><th>Status</th></tr></thead><tbody>
      {pg.rows.map((b) => <tr key={b.id}><td>{d.opens.includes(b.id) ? <Link href={`/imports/${b.id}`}>{formatIst(b.created_at)}</Link> : formatIst(b.created_at)}</td><td>{b.master in HISTORY ? HISTORY[b.master as keyof typeof HISTORY].label : MASTERS[b.master]?.plural ?? b.master}</td><td>{b.filename}</td><td>{b.total_rows}</td><td>{b.error_rows}</td><td><span className={`badge ${b.status === 'committed' ? 'good' : b.status === 'rejected' ? 'bad' : 'warn'}`}>{b.status === 'previewed' ? 'checked, not imported' : b.status === 'committed' ? 'imported' : b.status}</span></td></tr>)}</tbody></table></div><Pager of={pg} path="/imports" sp={sp} />
    </>);
}
