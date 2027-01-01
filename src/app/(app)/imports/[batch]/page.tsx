import { canImport } from '@/lib/masters/service';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { run } from '@/lib/server';
import { can, requireAbility, isAdmin } from '@/lib/access';
import { ApproveBatch } from '@/components/ImportPanel';
import { MASTERS } from '@/lib/masters/registry';
import { formatIst } from '@/lib/time';
import { AppError } from '@/lib/errors';
import { HISTORY, isHistoryKind, kindAbility } from '@/lib/history-import';
import { Pager, pageOf } from '@/components/Pager';

/** Where a committed row's record can be opened; history kinds that create no screen record link nowhere. */
const recordHref = (master: string, id: string) => master === 'daily_trips' ? `/trips/${id}` : isHistoryKind(master) ? '/history' : `/masters/${master}/${id}`;

export default async function Batch({ params, searchParams }: { params: Promise<{ batch: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const { batch } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(batch)) notFound();
  let d;
  try {
    d = await run(async (db, a) => {
      const b = (await db.query('select b.*, c.full_name creator, k.full_name committer from import_batches b left join employees c on c.id=b.created_by left join employees k on k.id=b.committed_by where b.id=$1', [batch])).rows[0];
      if (!b) throw new AppError('not_found', 'Batch not found');
      if (!(b.requires_approval && can(a, 'import.approve'))) { if (isHistoryKind(b.master)) requireAbility(a, kindAbility(b.master)); else if (!canImport(a, b.master)) requireAbility(a, MASTERS[b.master].writeAbility); }
      if (b.master === 'daily_trips' && b.created_by !== a.employeeId && a.role !== 'administrator') throw new AppError('not_found', 'Batch not found'); // a daily sheet is its uploader's work
      const rows = (await db.query('select row_no, ok, errors, action, legacy_id, entity_id from import_rows where batch_id=$1 order by row_no', [batch])).rows;
      const src = (await db.query(`select id from attachments where owner_type='import_batch' and owner_id=$1 and kind='import_source' limit 1`, [batch])).rows[0];
      const linked = rows.filter((r) => r.entity_id).length;
      return { b, rows, src, linked, canApprove: can(a, 'import.approve'), me: isAdmin(a) ? '' : a.employeeId };
    });
  } catch (e) { if (e instanceof AppError && (e.code === 'not_found' || e.code === 'forbidden')) notFound(); throw e; }
  const n = (a: string) => d.rows.filter((r) => r.action === a).length;
  const committed = d.b.status === 'committed';
  const expected = n('create') + n('update');
  const pg = pageOf(d.rows, sp.page);
  return (<><h2>Import batch — {(HISTORY as Record<string, { label: string }>)[d.b.master]?.label ?? MASTERS[d.b.master].plural}</h2>
    <p className="back"><Link href="/imports">← All batches</Link></p>
    <div className="card"><table><tbody>
      <tr><th>File</th><td>{d.b.filename} {d.src && <a href={`/api/attachments/${d.src.id}`}>Download source file</a>}</td></tr>
      <tr><th>Uploaded</th><td>{formatIst(d.b.created_at)} by {d.b.creator}</td></tr>
      <tr><th>Status</th><td>{d.b.status}{committed && <> — committed {formatIst(d.b.committed_at)} by {d.b.committer}</>}</td></tr>
      <tr><th>Source hash</th><td><code>{d.b.source_hash}</code></td></tr>
      <tr><th>Approval</th><td>{d.b.status === 'rejected' ? <span className="err">Rejected: {d.b.reject_reason}. Nothing was written.</span> : d.b.requires_approval ? (committed ? <>Approved by Finance and applied {formatIst(d.b.committed_at)}</> : d.canApprove && d.b.created_by !== d.me ? <ApproveBatch batchId={d.b.id} ready={d.b.valid_rows} blocked={d.b.error_rows} /> : 'Waiting for a Finance Head or the Administrator to approve it. Nothing is written until then.') : 'Not required for this uploader'}</td></tr>
      <tr><th>Rows</th><td>{d.b.total_rows}: {n('create')} new · {n('update')} update · {n('unchanged')} unchanged · {d.b.error_rows} blocked</td></tr>
      <tr><th>Reconciliation</th><td>{committed ? (d.linked === expected ? <span className="badge good">{d.linked} of {expected} changed rows linked to a record</span> : <span className="badge bad">{d.linked} linked, {expected} expected — investigate</span>) : 'Not committed yet: nothing has been written.'}</td></tr></tbody></table></div>
    <h3>Row mapping</h3>
    {d.b.error_rows > 0 && <p><a className="btn secondary sm" download="import_row_errors.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent('\uFEFFrow,problem\n' + d.rows.filter((r) => !r.ok).map((r) => `${r.row_no},"${(r.errors as string[]).join('; ').replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`).join('\n'))}`}>Download row errors (CSV)</a></p>}
    <table className="cardrows"><thead><tr><th>Row</th><th>Source key</th><th>Outcome</th><th>Record</th><th>Problems (column: reason)</th></tr></thead><tbody>
      {pg.rows.map((r) => <tr key={r.row_no}><td>{r.row_no}</td><td>{r.legacy_id ?? '—'}</td><td>{r.ok ? <span className="badge good">{({ create: 'new', update: 'updated', unchanged: 'unchanged (duplicate of the existing record)' } as Record<string, string>)[r.action ?? ''] ?? r.action}</span> : <span className="badge bad">blocked</span>}</td><td>{r.entity_id && committed ? <Link href={recordHref(d.b.master, r.entity_id)}>Open record →</Link> : '—'}</td><td className="err">{(r.errors as string[]).join('; ')}</td></tr>)}</tbody></table><Pager of={pg} path={`/imports/${batch}`} sp={sp} /></>);
}
