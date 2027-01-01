import { Must } from '@/components/Must';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { reconcileBatch, bankAudit, BATCH_LABEL } from '@/lib/bank';
import { formatIst } from '@/lib/time';
import { formatInr } from '@/lib/money';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { bankCancelAction, bankApproveAction } from '@/app/actions-p4c';

const STEPS = [['prepared', 'Prepared'], ['approved', 'Approved by a second Finance user'], ['released', 'File generated'], ['paid', 'Payments recorded with UTR']] as const;

export default async function BankBatch({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params; const sp = await searchParams; const tab = ['lines', 'utr', 'history'].includes(sp.tab ?? '') ? sp.tab! : 'summary';
  const d = await runOrDenied(async (db, a) => ({ rec: await reconcileBatch(db, a, id), trail: await bankAudit(db, a, id), gen: can(a, 'bank.prepare'), approve: can(a, 'bank.approve'), me: isAdmin(a) ? '' : a.employeeId, dl: can(a, 'bank.download'), stl: can(a, 'settlement.view'), adv: can(a, 'advance.view') }));
  if (!d) return <Denied />;
  const { rec } = d; const b = rec.batch; const paidN = rec.rows.filter((r) => r.state === 'paid').length;
  const reached = (k: string) => k === 'paid' ? rec.rows.length > 0 && paidN === rec.rows.length : k === 'prepared' || (k === 'approved' && ['approved', 'released'].includes(b.status)) || (k === 'released' && b.status === 'released');
  const tabs: [string, string][] = [['summary', 'Summary'], ['lines', 'Lines'], ['utr', 'UTR reconciliation'], ['history', 'History']];
  const target = (r: (typeof rec.rows)[number]) => r.settlement_id ? (d.stl ? `/settlements/${r.settlement_id}` : null) : r.advance_batch_id && d.adv ? `/advances/${r.advance_batch_id}` : null;
  return (<>
    <PageHead title={`Batch ${b.batch_no}`} desc="Generating the file and recording a payment are different events. The file is an instruction for the bank; a line is paid only when its UTR is recorded in Vendor settlement or on the advance sheet." action={d.dl && ['approved', 'released'].includes(b.status) ? <a className="btn" href={`/api/bank/${id}/download`}>{b.status === 'approved' ? 'Generate file and download' : 'Download file again'}</a> : undefined} />
    <p role="note" className="card">{b.template_label}</p>
    <Stats items={[{ label: 'Status', value: BATCH_LABEL[b.status] ?? b.status }, { label: 'Batch total', value: formatInr(b.total_paise), hint: rec.total_matches ? 'matches the lines' : 'DOES NOT match the lines' }, { label: 'Payment recorded', value: formatInr(rec.paid_paise), hint: `${paidN} of ${rec.rows.length} lines` }, { label: 'Awaiting payment', value: formatInr(rec.awaiting_paise), hint: `${rec.mismatches} mismatch · ${rec.warnings} warning` }]} />
    <nav className="tabs" aria-label="Batch sections">{tabs.map(([k, l]) => <Link key={k} href={`/bank/${id}?tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}</Link>)}</nav>
    {tab === 'summary' && <>
      <Panel title="Where this batch stands"><ol className="steps">{STEPS.map(([k, l]) => <li key={k} aria-current={!reached(k) && STEPS.findIndex(([x]) => !reached(x)) === STEPS.findIndex(([x]) => x === k) ? 'step' : undefined} className={reached(k) ? 'done' : ''}>{l}{reached(k) ? ' — done' : ''}</li>)}</ol>
        <p>{rec.total_matches ? <Pill tone="good">Total matches the lines</Pill> : <Pill tone="bad">Total does not match the lines</Pill>} Status <strong>{b.status}</strong> · {rec.rows.length} line(s) · awaiting payment {formatInr(rec.awaiting_paise)} · paid {formatInr(rec.paid_paise)} · mismatches {rec.mismatches} · warnings {rec.warnings}</p></Panel>
      {d.approve && b.status === 'prepared' && (b.prepared_by === d.me ? <p className="muted">You prepared this batch; a different Finance user must approve it.</p> : <ActionForm action={bankApproveAction.bind(null, id)} label="Approve batch" />)}
      {d.gen && b.status !== 'cancelled' && (b.status === 'prepared' || d.approve) && <ActionForm action={bankCancelAction.bind(null, id)} label="Cancel batch" danger><label className="f"><Must>Reason</Must><input name="reason" /></label></ActionForm>}
    </>}
    {tab === 'lines' && <Panel title="Lines in this batch" sub="Frozen when the batch was prepared. Account numbers are never shown here."><div className="scrollx"><table className="cardrows"><thead><tr><th>Ref</th><th>Source</th><th>Leg</th><th>Beneficiary</th><th className="num">Amount</th></tr></thead><tbody>
      {rec.rows.map((r) => <tr key={r.ref}><td>{r.ref}</td><td>{target(r) ? <Link href={target(r)!}>{r.source}</Link> : r.source}</td><td>{r.leg}{r.lrs.length > 0 && <details><summary>{r.lrs.length} LR</summary><ul>{r.lrs.map((x: any) => <li key={x.trip_id + String(x.advance_id)}>{x.lr_no} · {formatInr(x.amount_paise)}</li>)}</ul></details>}</td><td>{r.beneficiary}</td><td className="num">{formatInr(r.amount_paise)}</td></tr>)}</tbody></table></div></Panel>}
    {tab === 'utr' && <Panel title="UTR reconciliation" sub="Each line against the payment recorded for it. A payment that differs in amount or payee shows as a mismatch."><div className="scrollx"><table className="cardrows"><thead><tr><th>Ref</th><th>Beneficiary</th><th className="num">Batch amount</th><th>State</th><th>UTR</th><th>Next step</th></tr></thead><tbody>
      {rec.rows.map((r) => <tr key={r.ref}><td>{r.ref}</td><td>{r.beneficiary}</td><td className="num">{formatInr(r.amount_paise)}</td><td><Pill tone={r.state === 'paid' ? 'good' : r.state === 'mismatch' ? 'bad' : 'warn'}>{r.state.replace('_', ' ')}</Pill></td><td>{r.utr ?? '—'}{r.warning && <small className="badge bad"> {r.warning}</small>}</td>
        <td>{r.state === 'paid' ? '—' : target(r) ? <Link href={target(r)!} aria-label={`${r.state === 'mismatch' ? 'Check payment' : 'Record payment'}: ${r.ref}`}>{r.state === 'mismatch' ? 'Check payment' : 'Record payment'} →</Link> : <span className="muted">Finance records this</span>}</td></tr>)}</tbody></table></div></Panel>}
    {tab === 'history' && <Panel title="History"><ul className="plainlist">{d.trail.map((t: any) => <li key={t.id}>{formatIst(t.at)} · {t.actor ?? 'system'} · {t.action}{t.reason ? ` — ${t.reason}` : ''}</li>)}</ul></Panel>}
  </>);
}
