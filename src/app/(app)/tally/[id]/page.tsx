import { Must } from '@/components/Must';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isSelf } from '@/lib/access';
import { tallyAudit, tallyStatus, tallyStatusLabel } from '@/lib/tally';
import { formatIst } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { PageHead, Pill, Stats } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { tallyApproveAction, tallyCancelAction, tallyOutcomeAction } from '@/app/actions-p4c';

export default async function TallyExport({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await runOrDenied(async (db, a) => {
    const e = (await db.query('select * from tally_exports where id=$1', [id])).rows[0]; if (!e || !can(a, 'tally.view')) return null;
    return { e, rows: (await db.query('select voucher_no, voucher_type, debit_ledger, credit_ledger, amount_paise::text amt, active, outcome, tally_ref, reject_reason from tally_export_entries where export_id=$1 order by voucher_no', [id])).rows, trail: await tallyAudit(db, a, id), st: await tallyStatus(db, a, id), downloads: Number((await db.query(`select count(*)::int n from audit_events where entity_type='tally_export' and entity_id=$1 and action='download'`, [id])).rows[0].n), gen: can(a, 'tally.export'), approve: can(a, 'tally.approve') && !isSelf(a, e.generated_by) };
  });
  if (!d) return <Denied />;
  const lab = tallyStatusLabel({ status: d.e.status, approved_by: d.e.approved_by, downloads: d.downloads, accepted: d.st.accepted.n, rejected: d.st.rejected.n, voucher_count: d.e.voucher_count });
  return (<>
    <PageHead title={`Export ${d.e.export_no}`} meta={`${d.e.mapping_label}`} action={d.gen && d.e.status === 'generated' && d.e.approved_by ? <a className="btn" href={`/api/tally/${id}/download`}>Download file</a> : undefined} />
    <p role="note" className="card"><strong>Synthetic mapping.</strong> Exported means the file was generated and downloaded here. Tally acceptance is verified only by the test-company result recorded below.</p>
    <Stats items={[{ label: 'Status', value: <Pill tone={lab.tone}>{lab.label}</Pill> }, { label: 'Vouchers', value: d.e.voucher_count, hint: formatInr(d.e.total_paise) }, { label: 'File downloads', value: d.downloads }]} />
    <table className="cardrows"><thead><tr><th>Voucher</th><th>Type</th><th>Debit</th><th>Credit</th><th className="num">Amount</th><th>Outcome</th></tr></thead><tbody>
      {d.rows.map((r: any) => <tr key={r.voucher_no}><td>{r.voucher_no}</td><td>{r.voucher_type}</td><td>{r.debit_ledger}</td><td>{r.credit_ledger}</td><td className="num">{formatInr(r.amt)}</td><td>{r.outcome}{r.tally_ref ? ` · ${r.tally_ref}` : ''}{r.reject_reason ? ` · ${r.reject_reason}` : ''}</td></tr>)}</tbody></table>
    <p>Exported {d.st.exported.n} · accepted {d.st.accepted.n} ({formatInr(d.st.accepted.paise)}) · rejected {d.st.rejected.n} · {d.st.reconciled ? 'reconciled to the export total' : 'does not reconcile'}{d.st.company ? ` · test company ${d.st.company} (${d.st.evidence_ref})` : ''}</p>
    {d.e.status === 'generated' && !d.e.approved_by && (d.approve ? <ActionForm action={tallyApproveAction.bind(null, id)} label="Approve export" primary /> : <p className="next" role="status">Waiting for the Finance Head to approve this export before it can be downloaded.</p>)}
    {d.gen && d.e.approved_by && <ActionForm action={tallyOutcomeAction.bind(null, id)} label="Record import result"><label className="f"><Must>Tally test company</Must><input name="company" /></label><label className="f"><Must>Import log reference</Must><input name="evidence_ref" /></label><label className="f"><Must>One voucher per line: voucher no, accepted, Tally id  — or —  voucher no, rejected, reason</Must><textarea name="results" rows={4} /></label></ActionForm>}
    {d.gen && d.e.status === 'generated' && <ActionForm action={tallyCancelAction.bind(null, id)} label="Cancel export" danger><label className="f"><Must>Reason</Must><input name="reason" /></label></ActionForm>}
    <h3>Audit trail</h3><ul>{d.trail.map((t: any) => <li key={t.id}>{formatIst(t.at)} · {t.actor ?? 'system'} · {t.action}{t.reason ? ` — ${t.reason}` : ''}</li>)}</ul>
  </>);
}
