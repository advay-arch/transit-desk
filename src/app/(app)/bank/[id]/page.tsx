import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { reconcileBatch, bankAudit } from '@/lib/bank';
import { formatInr } from '@/lib/money';
import { PageHead, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { bankCancelAction, bankApproveAction } from '@/app/actions-p4c';

export default async function BankBatch({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await runOrDenied(async (db, a) => ({ rec: await reconcileBatch(db, a, id), trail: await bankAudit(db, a, id), gen: can(a, 'bank.prepare'), approve: can(a, 'bank.approve'), me: a.employeeId, dl: can(a, 'bank.download') }));
  if (!d) return <Denied />;
  const { rec } = d; const b = rec.batch;
  return (<>
    <PageHead title={`Batch ${b.batch_no}`} desc="Reconciliation of the batch file against the payments recorded in Vendor settlement." action={d.dl && ['approved', 'released'].includes(b.status) ? <a className="btn" href={`/api/bank/${id}/download`}>{b.status === 'approved' ? 'Release and download file' : 'Download file'}</a> : undefined} />
    <p role="note" className="card">{b.template_label}</p>
    <p>Status <strong>{b.status}</strong> · batch total <strong>{formatInr(b.total_paise)}</strong> · line total {formatInr(rec.line_total_paise)} {rec.total_matches ? <Pill tone="good">Matches</Pill> : <Pill tone="bad">Does not match</Pill>} · paid {formatInr(rec.paid_paise)} · awaiting {formatInr(rec.awaiting_paise)} · mismatches {rec.mismatches} · warnings {rec.warnings}</p>
    <table><thead><tr><th>Ref</th><th>Settlement</th><th>Leg</th><th>Beneficiary</th><th className="num">Amount</th><th>State</th><th>UTR</th></tr></thead><tbody>
      {rec.rows.map((r) => <tr key={r.ref}><td>{r.ref}</td><td>{r.source}</td><td>{r.leg}{r.lrs.length > 0 && <details><summary>{r.lrs.length} LR</summary><ul>{r.lrs.map((x: any) => <li key={x.trip_id + String(x.advance_id)}>{x.lr_no} · {formatInr(x.amount_paise)}</li>)}</ul></details>}</td><td>{r.beneficiary}</td><td className="num">{formatInr(r.amount_paise)}</td><td><Pill tone={r.state === 'paid' ? 'good' : r.state === 'mismatch' ? 'bad' : 'warn'}>{r.state.replace('_', ' ')}</Pill></td><td>{r.utr ?? '—'}{r.warning && <small className="badge bad"> {r.warning}</small>}</td></tr>)}</tbody></table>
    {d.approve && b.status === 'prepared' && (b.prepared_by === d.me ? <p className="muted">You prepared this batch; a different Finance user must approve it.</p> : <ActionForm action={bankApproveAction.bind(null, id)} label="Approve batch" />)}
    {d.gen && b.status !== 'cancelled' && <ActionForm action={bankCancelAction.bind(null, id)} label="Cancel batch" danger><label className="f">Reason<input name="reason" /></label></ActionForm>}
    <h3>Audit trail</h3><ul>{d.trail.map((t: any) => <li key={t.id}>{String(t.at).slice(0, 16)} · {t.actor ?? 'system'} · {t.action}{t.reason ? ` — ${t.reason}` : ''}</li>)}</ul>
  </>);
}
