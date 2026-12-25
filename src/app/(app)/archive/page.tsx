import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { listArchives, archivePrompt } from '@/lib/archive';
import { istDate } from '@/lib/time';
import { PageHead, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { archiveStep } from '@/app/actions-p4';

export default async function Archive() {
  const d = await runOrDenied(async (db, a) => { const t = istDate(new Date()); return { rows: await listArchives(db, a), prompt: await archivePrompt(db, a, t), verify: can(a, 'archive.verify'), approve: can(a, 'archive.approve_removal'),
    reports: (await db.query('select id, dry_run_report r from archive_runs where dry_run_report is not null')).rows }; });
  if (!d) return <Denied />;
  const rep = (id: string) => d.reports.find((x: any) => x.id === id)?.r;
  return (<>
    <PageHead title="Archive the financial year" desc="Package the outgoing year on this company's own storage. Finance verifies the archive and backup; the Administrator approves removal. Removal itself is disabled: only a dry run is available." />
    {d.prompt.map((p) => <div key={p.fy} role="status" className="card"><strong>{p.fy}</strong>: due before {p.deadline}. {p.next}.</div>)}
    <ActionForm action={archiveStep.bind(null, '', 'prepare')} label="Package financial year"><label className="f">Financial year<input name="fy" placeholder="2026-27" /></label></ActionForm>
    <table><thead><tr><th>FY</th><th>Status</th><th>Packaged</th><th>Backup</th><th>Manifest</th><th>Actions</th></tr></thead><tbody>
      {d.rows.map((r: any) => <tr key={r.id}><td>{r.fy}</td><td><Pill tone={r.status === 'removal_approved' ? 'good' : r.status === 'incomplete' ? 'bad' : 'warn'}>{String(r.status).replace('_', ' ')}</Pill></td><td>{String(r.prepared_at).slice(0, 10)}</td><td>{r.backup_ref ?? '—'}</td><td><code>{String(r.manifest_hash).slice(0, 12)}</code>{r.problems?.length > 0 && <div className="err">{r.problems.join('; ')}</div>}</td>
        <td>{r.status === 'prepared' && d.verify && <ActionForm action={archiveStep.bind(null, r.id, 'verify')} label="Verify archive and backup"><label className="f">Backup reference<input name="backup_ref" /></label><label className="f">Backup folder (company-local copy of the package)<input name="backup_dir" /></label><label><input type="checkbox" name="backup_confirmed" /> I checked the company-local archive and backup</label></ActionForm>}
          {r.status === 'verified' && d.approve && <ActionForm action={archiveStep.bind(null, r.id, 'approve')} label="Approve removal"><label className="f">Reason<input name="note" /></label><label className="f">Type REMOVE {r.fy}<input name="confirm" /></label></ActionForm>}
          {r.status === 'removal_approved' && <ActionForm action={archiveStep.bind(null, r.id, 'dryrun')} label="Run cleanup dry run" />}
          {rep(r.id) && <p className="muted">Dry run: would remove {Object.entries(rep(r.id).would_remove).map(([k, v]) => `${v} ${k}`).join(', ')}; {rep(r.id).carried_forward.length} carried-forward balance(s) stay online with their original FY and archive reference.</p>}</td></tr>)}
      {!d.rows.length && <tr><td colSpan={6} className="muted">No archive has been packaged yet.</td></tr>}</tbody></table>
  </>);
}
