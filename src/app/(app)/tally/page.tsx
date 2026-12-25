import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { previewTally, listTallyExports } from '@/lib/tally';
import { formatInr } from '@/lib/money';
import { istDate, isValidDate } from '@/lib/time';
import { PageHead } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { tallyGenerateAction } from '@/app/actions-p4c';

export default async function Tally({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date()); const from = sp.from && isValidDate(sp.from) ? sp.from : today.slice(0, 8) + '01'; const to = sp.to && isValidDate(sp.to) ? sp.to : today;
  const d = await runOrDenied(async (db, a) => ({ pv: await previewTally(db, a, from, to).catch(() => null), exports: await listTallyExports(db, a), gen: can(a, 'tally.export') }));
  if (!d) return <Denied />;
  const pv = d.pv;
  return (<>
    <PageHead title="Tally export" desc="Posted ledger entries mapped to vouchers. SYNTHETIC mapping and file layout until Finance supplies the Tally import format and ledger mapping. An entry is exported once." />
    <form className="toolbar" action="/tally"><label>From <input type="date" name="from" defaultValue={from} /></label><label>To <input type="date" name="to" defaultValue={to} /></label><button>Preview</button></form>
    {pv ? <>
      <p>{pv.vouchers.length} voucher(s) · Dr {formatInr(pv.debit_total_paise)} = Cr {formatInr(pv.credit_total_paise)} · already exported {pv.exported.length}</p>
      {pv.problems.length > 0 && <div role="alert" className="card"><strong>Fix before exporting</strong><ul>{pv.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>}
      <table><thead><tr><th>Date</th><th>Type</th><th>Debit</th><th>Credit</th><th className="num">Amount</th><th>Source</th></tr></thead><tbody>
        {pv.vouchers.map((v) => <tr key={v.entry_id}><td>{v.date}</td><td>{v.voucher_type}</td><td>{v.debit}</td><td>{v.credit}</td><td className="num">{formatInr(v.amount_paise)}</td><td className="muted">{v.source_key}</td></tr>)}
        {!pv.vouchers.length && <tr><td colSpan={6} className="muted">Nothing new to export in this period.</td></tr>}</tbody></table>
      {d.gen && <ActionForm action={tallyGenerateAction} label="Generate synthetic export"><input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} /></ActionForm>}
    </> : <p className="muted">Enter a valid period.</p>}
    <h3>Exports</h3>
    <table><thead><tr><th>Export</th><th>Period</th><th>Status</th><th>Vouchers</th><th className="num">Total</th></tr></thead><tbody>
      {d.exports.map((e: any) => <tr key={e.id}><td><Link href={`/tally/${e.id}`}>{e.export_no}</Link></td><td>{e.period_from} to {e.period_to}</td><td>{e.status}</td><td>{e.voucher_count}</td><td className="num">{formatInr(e.total_paise)}</td></tr>)}
      {!d.exports.length && <tr><td colSpan={5} className="muted">No export yet.</td></tr>}</tbody></table>
  </>);
}
