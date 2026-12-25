import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { ledgerView } from '@/lib/history';
import { formatInr } from '@/lib/money';
import { istDate, isValidDate } from '@/lib/time';
import { PageHead } from '@/components/ui';

export default async function Ledger({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams; const asOf = istDate(new Date());
  const party = sp.party === 'vendor' ? 'vendor' : 'client';
  const d = await runOrDenied(async (db, a) => {
    const table = party === 'vendor' ? 'vendors' : 'clients'; const ok = party === 'vendor' ? can(a, 'report.vendor_payments') : can(a, 'report.money');
    if (!ok) return null;
    const parties = (await db.query(`select id, name from ${table} order by name`)).rows.filter((p: any) => party === 'vendor' || !a.assignedClientIds.length || a.assignedClientIds.includes(p.id));
    const from = sp.from && isValidDate(sp.from) ? sp.from : undefined; const to = sp.to && isValidDate(sp.to) ? sp.to : undefined;
    return { parties, view: sp.id ? await ledgerView(db, a, party, sp.id, { window: { asOf, history: sp.history === '1' }, from, to }) : null, vendor: can(a, 'report.vendor_payments'), client: can(a, 'report.money') };
  });
  if (!d) return <Denied />;
  const v = d.view;
  return (<>
    <PageHead title="Ledger" desc="Signed entries per client or vendor. Adjustments are separate entry types. A date range always returns the complete period." />
    <form className="toolbar" action="/ledger"><select name="party" defaultValue={party} aria-label="Party type">{d.client && <option value="client">Client</option>}{d.vendor && <option value="vendor">Vendor</option>}</select>
      <select name="id" defaultValue={sp.id ?? ''} aria-label="Party"><option value="">Choose</option>{d.parties.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <label>From <input type="date" name="from" defaultValue={sp.from} /></label><label>To <input type="date" name="to" defaultValue={sp.to} /></label><button>Show</button></form>
    {v && <><p className="muted">{v.mode === 'period' ? 'Complete period selected.' : sp.history === '1' ? <>Current financial year plus the previous two, and anything unresolved. <Link href={`/ledger?party=${party}&id=${sp.id}`}>Latest 15 months</Link></> : <>Latest 15 months and anything unresolved. <Link href={`/ledger?party=${party}&id=${sp.id}&history=1`}>Retrieve History</Link></>}</p>
      <p>Opening balance carried from {v.hidden_entries} earlier settled entr{v.hidden_entries === 1 ? 'y' : 'ies'}: <strong>{formatInr(v.opening_balance_paise)}</strong> · Balance: <strong>{formatInr(v.balance_paise)}</strong></p>
      <table><thead><tr><th>Posted</th><th>Entry</th><th className="num">Amount</th><th>Source</th></tr></thead><tbody>
        {v.entries.map((e) => <tr key={e.id}><td>{e.posted_on}</td><td>{String(e.entry_type).replaceAll('_', ' ')}{e.entry_type === 'balance_adjustment' && <span className="badge warn">Adjustment</span>} {e.unresolved && <span className="badge bad">Unresolved</span>}</td><td className="num">{formatInr(e.amount)}</td><td className="muted">{e.source_key}</td></tr>)}
        {!v.entries.length && <tr><td colSpan={4} className="muted">No entries.</td></tr>}</tbody></table></>}
  </>);
}
