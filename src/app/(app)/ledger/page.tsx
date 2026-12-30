import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { ledgerView } from '@/lib/history';
import { ledgerEntryDetails } from '@/lib/ledger-detail';
import { fyStart } from '@/lib/reports';
import { formatInr } from '@/lib/money';
import { istDate, isValidDate } from '@/lib/time';
import { PageHead, Panel, Pill, Stats } from '@/components/ui';
import { Pager, pageOf } from '@/components/Pager';

export default async function Ledger({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const asOf = istDate(new Date());
  const party = sp.party === 'vendor' ? 'vendor' : 'client'; const find = (sp.find ?? '').trim().toLowerCase();
  const d = await runOrDenied(async (db, a) => {
    const table = party === 'vendor' ? 'vendors' : 'clients'; const ok = party === 'vendor' ? can(a, 'report.vendor_payments') : can(a, 'report.money');
    if (!ok) return null;
    const all = (await db.query(`select id, name from ${table} order by name`)).rows.filter((p: any) => party === 'vendor' || !a.assignedClientIds.length || a.assignedClientIds.includes(p.id));
    const parties = find ? all.filter((p: any) => p.name.toLowerCase().includes(find) || p.id === sp.id) : all;
    const from = sp.from && isValidDate(sp.from) ? sp.from : undefined; const to = sp.to && isValidDate(sp.to) ? sp.to : undefined;
    const view = sp.id ? await ledgerView(db, a, party, sp.id, { window: { asOf, history: sp.history === '1' }, from, to }) : null;
    const abil = (x: string) => can(a, x as never);
    return { parties, view, name: all.find((p: any) => p.id === sp.id)?.name as string | undefined, detail: view ? await ledgerEntryDetails(db, view.entries, abil) : null, vendor: can(a, 'report.vendor_payments'), client: can(a, 'report.money') };
  });
  if (!d) return <Denied />;
  const v = d.view; const base = `/ledger?party=${party}&id=${sp.id ?? ''}`;
  const movements = v ? v.entries.reduce((s, e) => s + BigInt(e.amount), 0n) : 0n;
  let run = BigInt(v?.opening_balance_paise ?? 0);
  const rows = v ? v.entries.map((e) => { run += BigInt(e.amount); return { e, run }; }) : [];
  const pg = pageOf(rows, sp.page, 'last'); // oldest first, so the newest entries are on the last page
  const period = v ? (v.mode === 'period' ? `Period ${v.from ?? 'start'} to ${v.to ?? 'today'}: every entry in it is shown.` : sp.history === '1' ? 'Current financial year plus the previous two, and anything unresolved.' : 'Latest 15 months and anything unresolved.') : '';
  return (<>
    <PageHead title={party === 'vendor' ? 'Vendor and advance ledger' : 'Client ledger'} desc="Choose a client or vendor and a period. Opening balance plus movements gives the closing balance. Click any line to see the invoice, receipt, TDS certificate or settlement behind it." />
    <form className="toolbar" action="/ledger" role="search" aria-label="Find a ledger">
      <select name="party" defaultValue={party} aria-label="Party type">{d.client && <option value="client">Client</option>}{d.vendor && <option value="vendor">Vendor</option>}</select>
      <input name="find" defaultValue={sp.find} placeholder="Search name" aria-label="Search party name" />
      <select name="id" defaultValue={sp.id ?? ''} aria-label="Party"><option value="">Choose ({d.parties.length})</option>{d.parties.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <label>From <input type="date" name="from" defaultValue={sp.from} /></label><label>To <input type="date" name="to" defaultValue={sp.to} /></label><button>Show ledger</button></form>
    {!v && <p className="allclear">Choose a {party} to see its ledger.</p>}
    {v && <>
      <p role="note" className="card"><strong>{d.name ?? 'Party'}</strong> · {period} {v.mode === 'window' && (sp.history === '1' ? <Link href={base}>Latest 15 months</Link> : <Link href={`${base}&history=1`}>Retrieve History</Link>)}
        {' '}<span className="muted">Quick periods: <Link href={`${base}&from=${fyStart(asOf)}&to=${asOf}`}>this financial year</Link> · <Link href={`${base}&from=${asOf.slice(0, 8)}01&to=${asOf}`}>this month</Link></span></p>
      <Stats items={[{ label: 'Opening balance', value: formatInr(v.opening_balance_paise), hint: `${v.hidden_entries} earlier settled entr${v.hidden_entries === 1 ? 'y' : 'ies'}` }, { label: 'Movements', value: formatInr(movements), hint: `${v.entries.length} entr${v.entries.length === 1 ? 'y' : 'ies'}` }, { label: 'Closing balance', value: formatInr(v.balance_paise), hint: BigInt(v.opening_balance_paise) + movements === BigInt(v.balance_paise) ? 'opening + movements' : 'does not add up' }]} />
      <Panel title="Entries" sub={party === 'client' ? 'Positive: the client owes more. Negative: a receipt, note or reversal reduces it.' : 'Positive: we owe the vendor more. Negative: a payment or recovery reduces it.'}>
        <div className="scrollx"><table className="cardrows"><thead><tr><th>Posted</th><th>Entry</th><th className="num">Amount</th><th className="num">Balance</th></tr></thead><tbody>
          {pg.rows.map(({ e, run: r }) => { const x = d.detail?.get(e.id); return <tr key={e.id}><td>{e.posted_on}</td>
            <td><details><summary>{String(e.entry_type).replaceAll('_', ' ')}{e.entry_type === 'balance_adjustment' && <> <Pill tone="warn">Adjustment</Pill></>}{e.source_key.endsWith(':rev') && <> <Pill tone="warn">Reversal</Pill></>}{e.unresolved && <> <Pill tone="bad">Unresolved</Pill></>}</summary>
              <dl className="facts">{x?.facts.map(([k, val]) => <div key={k}><dt>{k}</dt><dd>{val}</dd></div>)}<div><dt>Entry key</dt><dd className="muted">{e.source_key}</dd></div></dl>
              {x?.href ? <Link href={x.href}>{x.linkLabel} →</Link> : <small className="muted">The source record is not available to your role.</small>}</details></td>
            <td className="num">{formatInr(e.amount)}</td><td className="num">{formatInr(r)}</td></tr>; })}
          {!v.entries.length && <tr><td colSpan={4} className="muted">No entries in this view.</td></tr>}</tbody></table></div><Pager of={pg} path="/ledger" sp={sp} /></Panel></>}
  </>);
}
