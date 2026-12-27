import Link from 'next/link';
import { run } from '@/lib/server';
import { listBatches } from '@/lib/imports';
import { IMPORT_ORDER, MASTERS } from '@/lib/masters/registry';
import { canWrite } from '@/lib/masters/service';
import { ImportPanel } from '@/components/ImportPanel';
import { formatIst } from '@/lib/time';
import { HISTORY, kindAbility } from '@/lib/history-import';
import { can } from '@/lib/access';
import { IMPORT_COVERAGE } from '@/lib/import-coverage';

export default async function Imports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await run(async (db, a) => ({ batches: await listBatches(db, a), masters: [...IMPORT_ORDER.filter((e) => canWrite(a, e)).map((e) => ({ value: e, label: MASTERS[e].plural })), ...((Object.keys(HISTORY) as (keyof typeof HISTORY)[]).filter((k) => can(a, kindAbility(k))).map((k) => ({ value: k, label: HISTORY[k].label })))] }));
  return (<><h2>Import (CSV or Excel)</h2>
    <p className="muted">Load parents before dependants: {IMPORT_ORDER.map((e) => MASTERS[e].plural).join(' → ')}. Old trips and opening balances are in the list too: old trips become read-only history (see <Link href="/history">Old trips</Link>); opening balances post one ledger entry per client or vendor and are committed by a Finance Head. Daily trips create requisition drafts for you, exactly as if typed in; submit and approve them as usual and the LR is issued only at final approval. Vendor placement approval, bank details, employee roles and rate approval are never imported — they stay in their own screens.</p>
    <div className="card"><h3 style={{ marginTop: 0 }}>Templates</h3>{d.masters.length ? <ul>{d.masters.map((m) => <li key={m.value}>{m.label}: <a href={`/api/imports/template?master=${m.value}&format=xlsx`}>Excel</a> · <a href={`/api/imports/template?master=${m.value}&format=csv`}>CSV</a></li>)}</ul> : <p className="muted">Your role cannot import any master.</p>}</div>
    <ol className="steps" aria-label="Import steps"><li><strong>1 Download template</strong><span className="state">above</span></li><li><strong>2 Upload</strong><span className="state">choose the file</span></li><li><strong>3 Preview</strong><span className="state">new, update, unchanged, blocked</span></li><li><strong>4 Submit</strong><span className="state">apply, or wait for approval</span></li><li><strong>5 Review outcome</strong><span className="state">batch page</span></li></ol>
    {d.masters.length > 0 && <ImportPanel masters={d.masters} initial={sp.master} />}
    <h3>Batches{sp.filter && <span className="muted"> — {sp.filter === 'approval' ? 'waiting for a Finance Head' : 'with problem rows, nothing applied'} · <Link href="/imports">show all</Link></span>}</h3><div className="scrollx"><table><thead><tr><th>When (IST)</th><th>Master</th><th>File</th><th>Rows</th><th>Problems</th><th>Status</th><th>Source hash</th></tr></thead><tbody>
      {d.batches.filter((b) => sp.filter === 'approval' ? b.requires_approval && b.status === 'previewed' : sp.filter === 'problems' ? b.error_rows > 0 && b.status === 'previewed' : true).map((b) => <tr key={b.id}><td><Link href={`/imports/${b.id}`}>{formatIst(b.created_at)}</Link></td><td>{b.master}</td><td>{b.filename}</td><td>{b.total_rows}</td><td>{b.error_rows}</td><td>{b.status}</td><td title={b.source_hash}>{b.source_hash.slice(0, 12)}…</td></tr>)}</tbody></table></div>
    <details className="fsec"><summary>Where CSV is supported, and where it is not<span className="count">{IMPORT_COVERAGE.length}</span></summary><div className="scrollx"><table><thead><tr><th>Screen</th><th>CSV</th><th>What it creates</th><th>Guard</th></tr></thead><tbody>{IMPORT_COVERAGE.map((c) => <tr key={c.screen}><td><Link href={c.href}>{c.screen}</Link></td><td>{c.status === 'supported' ? 'Supported' : 'Not supported'}</td><td>{c.creates}</td><td>{c.guard}</td></tr>)}</tbody></table></div></details></>);
}
