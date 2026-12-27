import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { listArchives, archivePrompt } from '@/lib/archive';
import { istDate } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { PageHead, Panel, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { archiveStep, archiveRetrieveAction } from '@/app/actions-p4';
import Link from 'next/link';

export default async function Archive() {
  const d = await runOrDenied(async (db, a) => { const t = istDate(new Date()); return { rows: await listArchives(db, a), prompt: await archivePrompt(db, a, t), verify: can(a, 'archive.verify'), approve: can(a, 'archive.approve_removal'),
    reports: (await db.query('select id, dry_run_report r from archive_runs where dry_run_report is not null')).rows,
    carried: (await db.query('select c.original_fy, c.item_type, c.item_id, c.outstanding_paise, r.fy archive_fy from archive_carry_forward c join archive_runs r on r.id = c.archive_id order by c.original_fy, c.item_type')).rows,
    backups: (await db.query('select id, backup_dir from archive_runs where backup_dir is not null')).rowCount }; });
  if (!d) return <Denied />;
  const rep = (id: string) => d.reports.find((x: any) => x.id === id)?.r;
  return (<>
    <PageHead title="Archive the financial year" desc="Package the outgoing year on this company's own storage. Finance verifies the archive and backup; the Administrator approves removal. Removal itself is disabled: only a dry run is available." />
    <Panel title="How long records stay online" sub="Default view is the last 15 months; the online window is three financial years. Older records are found here, not deleted from view.">
      <ol className="steps"><li>Records from the last 15 months show in normal lists and reports.</li><li>Up to three financial years stay searchable online.</li><li>An older year is packaged below, verified against a company-local backup, and then retrieved from the archive or the backup: one LR or one ledger at a time, inside your own client scope.</li><li>Unresolved invoices and settlements stay online with their original FY (below).</li></ol>
      <p className="muted">Real removal is disabled in this build. Approving removal and the dry run only show what would be removed.</p></Panel>
    {d.prompt.map((p) => <div key={p.fy} role="status" className="card"><strong>{p.fy}</strong>: due before {p.deadline}. {p.next}.</div>)}
    <ActionForm action={archiveStep.bind(null, '', 'prepare')} label="Package financial year"><label className="f">Financial year<input name="fy" placeholder="2026-27" /></label></ActionForm>
    <table><thead><tr><th>FY</th><th>Status</th><th>Packaged</th><th>Backup</th><th>Manifest</th><th>Actions</th></tr></thead><tbody>
      {d.rows.map((r: any) => <tr key={r.id}><td>{r.fy}</td><td><Pill tone={r.status === 'removal_approved' ? 'good' : r.status === 'incomplete' ? 'bad' : 'warn'}>{String(r.status).replace('_', ' ')}</Pill></td><td>{String(r.prepared_at).slice(0, 10)}</td><td>{r.backup_ref ?? '—'}</td><td><code>{String(r.manifest_hash).slice(0, 12)}</code>{r.problems?.length > 0 && <div className="err">{r.problems.join('; ')}</div>}</td>
        <td>{r.status === 'prepared' && d.verify && <ActionForm action={archiveStep.bind(null, r.id, 'verify')} label="Verify archive and backup"><label className="f">Backup reference<input name="backup_ref" /></label><label className="f">Backup folder (company-local copy of the package)<input name="backup_dir" /></label><label><input type="checkbox" name="backup_confirmed" /> I checked the company-local archive and backup</label></ActionForm>}
          {r.status === 'verified' && d.approve && <ActionForm action={archiveStep.bind(null, r.id, 'approve')} label="Approve removal"><label className="f">Reason<input name="note" /></label><label className="f">Type REMOVE {r.fy}<input name="confirm" /></label></ActionForm>}
          {r.status === 'removal_approved' && <ActionForm action={archiveStep.bind(null, r.id, 'dryrun')} label="Run cleanup dry run" />}
          {rep(r.id) && <p className="muted">Dry run: would remove {Object.entries(rep(r.id).would_remove).map(([k, v]) => `${v} ${k}`).join(', ')}; {rep(r.id).carried_forward.length} carried-forward balance(s) stay online with their original FY and archive reference.</p>}</td></tr>)}
      {!d.rows.length && <tr><td colSpan={6} className="muted">No archive has been packaged yet.</td></tr>}</tbody></table>
    {d.rows.map((r: any) => <Panel key={`p${r.id}`} title={`${r.fy}: package and checks`}>
      <ol className="steps"><li aria-current={r.status === 'prepared' || r.status === 'incomplete' ? 'step' : undefined}>1 Prepare{r.status === 'incomplete' ? ' (incomplete)' : ' ✓'}</li><li aria-current={r.status === 'prepared' ? 'step' : undefined}>2 Verify archive and backup{r.verified_at ? ' ✓' : ''}</li><li>3 Retrieve a record{r.status === 'verified' || r.status === 'removal_approved' ? ' (open)' : ' (after verification)'}</li><li aria-current={r.status === 'verified' ? 'step' : undefined}>4 Approve removal and dry run{r.dry_run_at ? ' ✓' : ''}</li></ol>
      <p>Package holds: {Object.entries(r.counts ?? {}).map(([k, v]) => `${v} ${k.replace(/_/g, ' ')}`).join(', ') || 'nothing'}.</p>
      <p>Verified copies: {r.verified_at ? <>the archive package and its backup (<code>{r.backup_ref}</code>) matched the manifest checksums.</> : <span className="muted">not verified yet.</span>}</p>
      {Array.isArray(r.problems) && r.problems.length > 0 && <div className="blocker" role="alert"><strong>Reconciliation exceptions</strong><ul>{r.problems.map((x: string) => <li key={x}>{x}</li>)}</ul></div>}
      {(r.status === 'verified' || r.status === 'removal_approved') && <ActionForm action={archiveRetrieveAction.bind(null, r.id)} label="Retrieve LR (read only)"><label className="f">LR number<input name="lr" required /></label><label className="f">Read from<select name="source"><option value="archive">Archive copy</option><option value="backup">Backup copy</option></select></label></ActionForm>}</Panel>)}
    <Panel title="Balances that stay online" sub="Unresolved items keep their original financial year and point to the archive that holds their history.">
      {d.carried.length ? <div className="scrollx"><table className="stacked"><thead><tr><th>Original FY</th><th>Type</th><th>Outstanding</th><th>History in archive</th><th>Open</th></tr></thead><tbody>{d.carried.map((c: any) => <tr key={c.item_id}><td data-label="Original FY">{c.original_fy}</td><td data-label="Type">{c.item_type}</td><td data-label="Outstanding">{formatInr(c.outstanding_paise)}</td><td data-label="History in archive">FY {c.archive_fy}</td><td data-label="Open"><Link href={c.item_type === 'invoice' ? `/invoices/${c.item_id}` : `/settlements/${c.item_id}`}>Open →</Link></td></tr>)}</tbody></table></div> : <p className="muted">None: nothing carried forward yet.</p>}</Panel>
  </>);
}
