import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { previewBankBatch, listBankBatches } from '@/lib/bank';
import { formatInr } from '@/lib/money';
import { PageHead, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { bankPrepareAction } from '@/app/actions-p4c';

export default async function Bank() {
  const d = await runOrDenied(async (db, a) => ({ pv: await previewBankBatch(db, a), batches: await listBankBatches(db, a), gen: can(a, 'bank.prepare') }));
  if (!d) return <Denied />;
  return (<>
    <PageHead title="HDFC payment batch" desc="Approved payable lines, validated and totalled. The file is a SYNTHETIC placeholder until Finance supplies the redacted HDFC template. Preparing, approving and downloading record no payment: record each payment with its UTR in Vendor settlement or on the advance sheet. A different Finance user approves." />
    <p role="note" className="card"><strong>{d.pv.template_label}</strong></p>
    <h3>Payable lines ({d.pv.lines.length}) · valid {d.pv.ok_count} · {formatInr(d.pv.ok_total_paise)} · blocked {d.pv.blocked_count}</h3>
    {(() => { const table = (<table><thead><tr>{d.gen && <th>Select</th>}<th>Settlement</th><th>Leg</th><th>Beneficiary</th><th>IFSC</th><th>A/c</th><th className="num">Amount</th><th>Check</th></tr></thead><tbody>
      {d.pv.lines.map((l) => <tr key={l.key}>{d.gen && <td><input type="checkbox" name="line" value={l.key} defaultChecked={l.ok} disabled={!l.ok} aria-label={`Select ${l.ref} ${l.leg}`} /></td>}<td>{l.settlement_id ? <Link href={`/settlements/${l.settlement_id}`}>{l.ref}</Link> : <Link href={`/advances/${l.advance_batch_id}`}>{l.ref}</Link>}</td><td>{l.leg === 'gst' ? 'GST' : l.leg === 'advance' ? `Advance (${l.lrs.length} LR)` : 'Freight'}{l.kind === 'advance' && BigInt(l.diesel_paise) > 0n && <small className="muted"> · diesel {formatInr(l.diesel_paise)} not in bank total</small>}</td><td>{l.beneficiary}</td><td>{l.ifsc}</td><td>••••{l.account_last4}</td><td className="num">{formatInr(l.amount_paise)}</td>
        <td>{l.ok ? <Pill tone="good">Valid</Pill> : <Pill tone="bad">{l.problems.join('; ')}</Pill>}</td></tr>)}
      {!d.pv.lines.length && <tr><td colSpan={8} className="muted">No approved payable lines.</td></tr>}</tbody></table>);
      return d.gen ? <ActionForm action={bankPrepareAction} label="Prepare batch for approval">{table}</ActionForm> : table; })()}
    <h3>Batches</h3>
    <table><thead><tr><th>Batch</th><th>Status</th><th>Lines</th><th className="num">Total</th><th>Prepared</th></tr></thead><tbody>
      {d.batches.map((b: any) => <tr key={b.id}><td><Link href={`/bank/${b.id}`}>{b.batch_no}</Link></td><td>{b.status}</td><td>{b.line_count}</td><td className="num">{formatInr(b.total_paise)}</td><td>{String(b.prepared_at).slice(0, 10)}</td></tr>)}
      {!d.batches.length && <tr><td colSpan={5} className="muted">No batch yet.</td></tr>}</tbody></table>
  </>);
}
