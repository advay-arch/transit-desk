import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { run } from '@/lib/server';
import { listBatches } from '@/lib/imports';
import { IMPORT_ORDER, MASTERS } from '@/lib/masters/registry';
import { canImport } from '@/lib/masters/service';
import { ImportPanel } from '@/components/ImportPanel';
import { formatIst } from '@/lib/time';
import { HISTORY, kindAbility } from '@/lib/history-import';
import { can } from '@/lib/access';
import { IMPORT_COVERAGE } from '@/lib/import-coverage';

export default async function Imports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await run(async (db, a) => ({ batches: await listBatches(db, a), masters: [...IMPORT_ORDER.filter((e) => canImport(a, e)).map((e) => ({ value: e, label: MASTERS[e].plural })), ...((Object.keys(HISTORY) as (keyof typeof HISTORY)[]).filter((k) => can(a, kindAbility(k))).map((k) => ({ value: k, label: HISTORY[k].label })))] }));
  return (<><PageHead title="Import data" desc="Add many records from Excel or CSV in three steps: download the template, fill it in, upload it here. Nothing is saved until you confirm the preview." />
    {d.masters.length ? <>
      <section className="card"><h3>1. Download template</h3>
        <ul className="templates">{d.masters.map((m) => <li key={m.value}><a href={`/api/imports/template?master=${m.value}&format=xlsx`}>{m.label}</a><a className="muted" href={`/api/imports/template?master=${m.value}&format=csv`} aria-label={`${m.label} as CSV`}>CSV</a></li>)}</ul>
        <p className="muted">Starting from nothing? Go left to right: each type can refer to the ones before it. Yellow columns are required.</p></section>
      <ImportPanel types={d.masters} initial={sp.master} />
    </> : <p className="muted">Your role cannot import anything.</p>}
    <h3>Past uploads{sp.filter && <span className="muted"> — {sp.filter === 'approval' ? 'waiting for a Finance Head' : 'with problem rows, nothing applied'} · <Link href="/imports">show all</Link></span>}</h3><div className="scrollx"><table><thead><tr><th>When (IST)</th><th>Master</th><th>File</th><th>Rows</th><th>Problems</th><th>Status</th></tr></thead><tbody>
      {d.batches.filter((b) => sp.filter === 'approval' ? b.requires_approval && b.status === 'previewed' : sp.filter === 'problems' ? b.error_rows > 0 && b.status === 'previewed' : true).map((b) => <tr key={b.id}><td><Link href={`/imports/${b.id}`}>{formatIst(b.created_at)}</Link></td><td>{b.master}</td><td>{b.filename}</td><td>{b.total_rows}</td><td>{b.error_rows}</td><td>{b.status}</td></tr>)}</tbody></table></div>
    <details className="fsec"><summary>Where CSV is supported, and where it is not<span className="count">{IMPORT_COVERAGE.length}</span></summary><div className="scrollx"><table><thead><tr><th>Screen</th><th>CSV</th><th>What it creates</th><th>Guard</th></tr></thead><tbody>{IMPORT_COVERAGE.map((c) => <tr key={c.screen}><td><Link href={c.href}>{c.screen}</Link></td><td>{c.status === 'supported' ? 'Supported' : 'Not supported'}</td><td>{c.creates}</td><td>{c.guard}</td></tr>)}</tbody></table></div></details></>);
}
