import { Must } from '@/components/Must';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { previewTally, listTallyExports, tallyStatusLabel, type TallyBlocker } from '@/lib/tally';
import { formatInr } from '@/lib/money';
import { formatIst, istDate, isValidDate } from '@/lib/time';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { tallyGenerateAction } from '@/app/actions-p4c';
import { Pager, pageOf } from '@/components/Pager';

const sourceHref = (b: TallyBlocker) => b.settlement_id ? `/settlements/${b.settlement_id}` : b.invoice_id ? `/invoices/${b.invoice_id}` : `/ledger?party=${b.party_type}&id=${b.party_id}`;

export default async function Tally({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const today = istDate(new Date()); const from = sp.from && isValidDate(sp.from) ? sp.from : today.slice(0, 8) + '01'; const to = sp.to && isValidDate(sp.to) ? sp.to : today;
  const tab = sp.tab === 'exports' || sp.tab === 'cancelled' ? sp.tab : 'preview'; const q = `from=${from}&to=${to}`;
  const d = await runOrDenied(async (db, a) => ({ pv: await previewTally(db, a, from, to).catch(() => null), exports: await listTallyExports(db, a), gen: can(a, 'tally.export') }));
  if (!d) return <Denied />;
  const pv = d.pv; const live = d.exports.filter((e: any) => e.status !== 'cancelled'); const gone = d.exports.filter((e: any) => e.status === 'cancelled');
  const tabs: [string, string, number | null][] = [['preview', 'Voucher preview', pv?.vouchers.length ?? null], ['exports', 'Past exports', live.length], ['cancelled', 'Cancellation history', gone.length]];
  const pg = pageOf(pv?.vouchers ?? [], sp.page);
  const exportsPg = pageOf(live, sp.pl);
  const gonePg = pageOf(gone, sp.pc);
  const blockersPg = pageOf(pv?.blockers ?? [], sp.pk);
  return (<>
    <PageHead title="Tally export" desc="Accounting entries ready for Tally. Each entry is exported once. A downloaded file shows as exported; it is marked accepted only after Finance records the Tally result." />
    <p role="note" className="card"><strong>SYNTHETIC mapping and file layout</strong> until Finance supplies the Tally import format and ledger mapping. Do not import this file into a live company.</p>
    <form className="toolbar" action="/tally" aria-label="Reporting period"><label><Must>From </Must><input type="date" name="from" defaultValue={from} /></label><label><Must>To </Must><input type="date" name="to" defaultValue={to} /></label><button>Preview</button></form>
    {pv ? <>
      <Stats items={[{ label: 'Reporting period', value: `${from} → ${to}`, hint: `${pv.entries_in_period} ledger entr${pv.entries_in_period === 1 ? 'y' : 'ies'} posted` }, { label: 'Exportable now', value: pv.vouchers.length, hint: formatInr(pv.total_paise) }, { label: 'Blockers', value: pv.blockers.length }, { label: 'Already exported', value: pv.exported.length }, { label: 'Balanced', value: pv.vouchers.length ? 'Dr = Cr' : '—', hint: `Dr ${formatInr(pv.debit_total_paise)} · Cr ${formatInr(pv.credit_total_paise)}` }]} />
      {pv.blockers.length > 0 && <div role="alert" className="blocker"><strong>Fix before exporting: {pv.blockers.length} entr{pv.blockers.length === 1 ? 'y' : 'ies'} cannot be mapped.</strong> The whole period is held until they are fixed.
        <table className="stacked cardrows"><thead><tr><th>Entry</th><th>Party</th><th className="num">Amount</th><th>Reason</th><th>Source</th></tr></thead><tbody>{blockersPg.rows.map((b) => <tr key={b.source_key}><td data-label="Entry">{b.source_key}</td><td data-label="Party">{b.party ?? '—'}</td><td data-label="Amount" className="num">{formatInr(b.amount_paise)}</td><td data-label="Reason">{b.reason}</td><td data-label="Source"><Link href={sourceHref(b)} aria-label={`Open source of ${b.source_key}`}>Open source →</Link></td></tr>)}</tbody></table><Pager of={blockersPg} path="/tally" sp={sp} param="pk" /></div>}
      {d.gen && !pv.blockers.length && pv.vouchers.length > 0 && <ActionForm action={tallyGenerateAction} label="Generate synthetic export"><input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} /></ActionForm>}
    </> : <p className="muted">Enter a valid period.</p>}
    <nav className="tabs" aria-label="Tally views">{tabs.map(([k, l, c]) => <Link key={k} href={`/tally?${q}&tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}{c !== null && <small>{c}</small>}</Link>)}</nav>
    {tab === 'preview' && pv && <Panel title="Voucher preview" sub="Each voucher is one balanced debit and credit pair. Nothing here is written until you generate the export."><table className="stacked cardrows"><thead><tr><th>Date</th><th>Type</th><th>Debit</th><th>Credit</th><th className="num">Amount</th><th>Source</th></tr></thead><tbody>
      {pg.rows.map((v) => <tr key={v.entry_id}><td data-label="Date">{v.date}</td><td data-label="Type">{v.voucher_type}</td><td data-label="Debit">{v.debit}</td><td data-label="Credit">{v.credit}</td><td data-label="Amount" className="num">{formatInr(v.amount_paise)}</td><td data-label="Source" className="muted"><span className="srckey" title={v.source_key}>{v.source_key}</span></td></tr>)}
      {!pv.vouchers.length && <tr><td colSpan={6} className="muted">Nothing new to export in this period.</td></tr>}</tbody></table><Pager of={pg} path="/tally" sp={sp} /></Panel>}
    {tab === 'exports' && <Panel title="Past exports" sub="Status is what TripPe can verify."><table className="stacked cardrows"><thead><tr><th>Export</th><th>Period</th><th>Status</th><th>Vouchers</th><th className="num">Total</th></tr></thead><tbody>
      {exportsPg.rows.map((e: any) => { const s = tallyStatusLabel(e); return <tr key={e.id}><td data-label="Export"><Link href={`/tally/${e.id}`}>{e.export_no}</Link></td><td data-label="Period">{e.period_from} to {e.period_to}</td><td data-label="Status"><Pill tone={s.tone}>{s.label}</Pill></td><td data-label="Vouchers">{e.voucher_count}</td><td data-label="Total" className="num">{formatInr(e.total_paise)}</td></tr>; })}
      {!live.length && <tr><td colSpan={5} className="muted">No export yet.</td></tr>}</tbody></table><Pager of={exportsPg} path="/tally" sp={sp} param="pl" /></Panel>}
    {tab === 'cancelled' && <Panel title="Cancellation history" sub="A cancelled export frees its vouchers to be exported again."><table className="stacked cardrows"><thead><tr><th>Export</th><th>Period</th><th>Cancelled</th><th>By</th><th>Reason</th></tr></thead><tbody>
      {gonePg.rows.map((e: any) => <tr key={e.id}><td data-label="Export"><Link href={`/tally/${e.id}`}>{e.export_no}</Link></td><td data-label="Period">{e.period_from} to {e.period_to}</td><td data-label="Cancelled">{e.cancelled_at ? formatIst(e.cancelled_at).slice(0, 10) : '—'}</td><td data-label="By">{e.cancelled_by_name ?? '—'}</td><td data-label="Reason">{e.cancel_reason ?? '—'}</td></tr>)}
      {!gone.length && <tr><td colSpan={5} className="muted">No export has been cancelled.</td></tr>}</tbody></table><Pager of={gonePg} path="/tally" sp={sp} param="pc" /></Panel>}
  </>);
}
