import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { previewBankBatch, listBankBatches, bankAttention, BANK_PAYMENT_TYPES, BATCH_LABEL } from '@/lib/bank';
import { formatInr } from '@/lib/money';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { bankPrepareAction } from '@/app/actions-p4c';

const KIND: Record<string, [string, 'good' | 'warn' | 'bad' | 'due']> = { hold: ['On hold', 'bad'], invalid: ['Invalid details', 'bad'], mismatch: ['Payment mismatch', 'bad'], awaiting: ['Awaiting payment', 'warn'], gst_wait: ['GST not verified', 'due'], approval: ['Needs approval', 'warn'] };

export default async function Bank({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const tab = sp.tab === 'batches' || sp.tab === 'types' ? sp.tab : 'lines';
  const d = await runOrDenied(async (db, a) => { const ok = (x: string) => can(a, x as never); return { pv: await previewBankBatch(db, a), batches: await listBankBatches(db, a), attn: await bankAttention(db, a, ok), gen: can(a, 'bank.prepare') }; });
  if (!d) return <Denied />;
  const n = (k: string) => d.attn.filter((x) => x.kind === k).length; const sum = (k: string[]) => d.attn.filter((x) => k.includes(x.kind)).reduce((s, x) => s + BigInt(x.amount_paise ?? 0), 0n);
  const urgent = d.attn.filter((x) => x.kind !== 'gst_wait'); const tabs: [string, string, number | null][] = [['lines', 'Payable lines', d.pv.lines.length], ['batches', 'Batches', d.batches.length], ['types', 'What a batch supports', null]];
  const lineTable = (<table className="stacked"><thead><tr>{d.gen && <th>Select</th>}<th>Settlement</th><th>Leg</th><th>Beneficiary</th><th>IFSC</th><th>A/c</th><th className="num">Amount</th><th>Check</th></tr></thead><tbody>
    {d.pv.lines.map((l) => <tr key={l.key}>{d.gen && <td data-label="Select"><input type="checkbox" name="line" value={l.key} defaultChecked={l.ok} disabled={!l.ok} aria-label={`Select ${l.ref} ${l.leg}`} /></td>}<td data-label="Source">{l.settlement_id ? <Link href={`/settlements/${l.settlement_id}`}>{l.ref}</Link> : <Link href={`/advances/${l.advance_batch_id}`}>{l.ref}</Link>}</td><td data-label="Leg">{l.leg === 'gst' ? 'GST' : l.leg === 'advance' ? `Advance (${l.lrs.length} LR)` : 'Freight'}{l.kind === 'advance' && BigInt(l.diesel_paise) > 0n && <small className="muted"> · diesel {formatInr(l.diesel_paise)} not in bank total</small>}</td><td data-label="Beneficiary">{l.beneficiary}</td><td data-label="IFSC">{l.ifsc}</td><td data-label="A/c">••••{l.account_last4}</td><td data-label="Amount" className="num">{formatInr(l.amount_paise)}</td>
      <td data-label="Check">{l.ok ? <Pill tone="good">Valid</Pill> : <Pill tone="bad">{l.problems.join('; ')}</Pill>}</td></tr>)}
    {!d.pv.lines.length && <tr><td colSpan={8} className="muted">No approved payable lines.</td></tr>}</tbody></table>);
  return (<>
    <PageHead title="Bank payments" desc="Approved payables become a batch file for HDFC. Generating or downloading the file records no payment: each payment is recorded with its UTR in Vendor settlement or on the advance sheet, and only then does the line show as paid." />
    <p role="note" className="card"><strong>{d.pv.template_label}</strong> Output stays synthetic until Finance supplies and validates the official HDFC template.</p>
    <Stats items={[{ label: 'Ready to batch', value: d.pv.ok_count, hint: formatInr(d.pv.ok_total_paise) }, { label: 'Need attention', value: urgent.length, hint: `${n('hold')} hold · ${n('invalid')} invalid` }, { label: 'File generated, awaiting UTR', value: n('awaiting'), hint: formatInr(sum(['awaiting'])) }, { label: 'Payment mismatches', value: n('mismatch'), hint: n('mismatch') ? formatInr(sum(['mismatch'])) : 'none' }]} />
    <Panel title="What needs your attention" sub="Each item gives the reason and the record where it is resolved.">
      {urgent.length || n('gst_wait') ? <table className="stacked"><thead><tr><th>Issue</th><th>Reference</th><th>Beneficiary</th><th>Reason</th><th className="num">Amount</th><th>Next step</th></tr></thead><tbody>
        {d.attn.map((x, i) => <tr key={i}><td data-label="Issue"><Pill tone={KIND[x.kind][1]}>{KIND[x.kind][0]}</Pill></td><td data-label="Reference">{x.ref}</td><td data-label="Beneficiary">{x.who}</td><td data-label="Reason">{x.reason}</td><td data-label="Amount" className="num">{x.amount_paise ? formatInr(x.amount_paise) : '—'}</td>
          <td data-label="Next step">{x.href ? <Link href={x.href} className="btn secondary sm" aria-label={`${x.fix}: ${x.ref}`}>{x.fix} →</Link> : <span className="muted">{x.fix} (not available to your role)</span>}</td></tr>)}</tbody></table> : <p className="muted">Nothing is blocked, on hold or waiting for a payment record.</p>}
    </Panel>
    <nav className="tabs" aria-label="Bank views">{tabs.map(([k, l, c]) => <Link key={k} href={`/bank?tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}{c !== null && <small>{c}</small>}</Link>)}</nav>
    {tab === 'lines' && <Panel title={`Payable lines (${d.pv.lines.length})`} sub={`Valid ${d.pv.ok_count} · ${formatInr(d.pv.ok_total_paise)} · blocked ${d.pv.blocked_count}. Only valid lines can be selected.`}>
      {d.gen && d.pv.lines.length ? <ActionForm action={bankPrepareAction} label="Prepare batch for approval">{lineTable}</ActionForm> : lineTable}</Panel>}
    {tab === 'batches' && <Panel title="Batches" sub="A different Finance user approves a batch the maker prepared."><table className="stacked"><thead><tr><th>Batch</th><th>Status</th><th>Lines</th><th className="num">Total</th><th>Prepared</th></tr></thead><tbody>
      {d.batches.map((b: any) => <tr key={b.id}><td data-label="Batch"><Link href={`/bank/${b.id}`}>{b.batch_no}</Link></td><td data-label="Status">{BATCH_LABEL[b.status] ?? b.status}</td><td data-label="Lines">{b.line_count}</td><td data-label="Total" className="num">{formatInr(b.total_paise)}</td><td data-label="Prepared">{String(b.prepared_at).slice(0, 10)}</td></tr>)}
      {!d.batches.length && <tr><td colSpan={5} className="muted">No batch yet.</td></tr>}</tbody></table></Panel>}
    {tab === 'types' && <Panel title="Payment types a batch supports today" sub="Anything marked not supported has to be paid outside a batch for now."><table className="stacked"><thead><tr><th>Payment type</th><th>Supported</th><th>Rule</th></tr></thead><tbody>
      {BANK_PAYMENT_TYPES.map((t) => <tr key={t.type}><td data-label="Type">{t.type}</td><td data-label="Supported"><Pill tone={t.supported ? 'good' : 'bad'}>{t.supported ? 'Yes' : 'Not supported'}</Pill></td><td data-label="Rule">{t.note}</td></tr>)}</tbody></table></Panel>}
  </>);
}
