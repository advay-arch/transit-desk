import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { INVOICE_LABEL, listInvoices } from '@/lib/invoices';
import { formatInr } from '@/lib/money';
import { PageHead, Pill, Stats } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { closeFyAction } from '@/app/actions-p3';
import { fyOf, istDate, isValidDate } from '@/lib/time';

export default async function Invoices({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => ({ rows: await listInvoices(db, a, { status: sp.status || undefined, clientId: sp.client || undefined, q: sp.q, from: sp.from && isValidDate(sp.from) ? sp.from : undefined, to: sp.to && isValidDate(sp.to) ? sp.to : undefined, window: { asOf: istDate(new Date()), history: sp.history === '1' } }), create: can(a, 'invoice.create'), close: can(a, 'fy.close'), open: (await db.query(`select min(fy) fy from (select fy from invoices where fy is not null union select fy from notes where fy is not null) x where fy < $1 and not exists (select 1 from fy_closures c where c.fy = x.fy)`, [fyOf(istDate(new Date()))])).rows[0].fy as string | null,
    clients: (await db.query(`select id, name from clients where status='active' ${a.assignedClientIds.length ? 'and id = any($1)' : ''} order by name`, a.assignedClientIds.length ? [a.assignedClientIds] : [])).rows }));
  if (!d) return <Denied />;
  const nextOf = (i: (typeof d.rows)[number]) => i.status === 'pending_approval' ? 'Finance approval' : i.status !== 'approved' ? '—' : !i.submitted_on ? 'Send to client' : !i.client_recorded_on ? 'Enter client-booked date' : BigInt(i.balance.outstanding) > 0n ? 'Collect' : 'Settled';
  const cnt = (n: string) => d.rows.filter((i) => nextOf(i) === n).length;
  return (<>
    <PageHead title="Client invoicing" desc="Invoices sent to clients. Each invoice covers one client's LRs. One person prepares it, another approves it, then it is sent." action={d.create ? <Link href="/invoices/new" className="btn">Create invoice</Link> : null} />
    <Stats items={[{ label: 'Awaiting Finance approval', value: cnt('Finance approval') }, { label: 'To send', value: cnt('Send to client') }, { label: 'Awaiting client-booked date', value: cnt('Enter client-booked date') }, { label: 'To collect', value: cnt('Collect') }]} />
    <p className="muted">{sp.history === '1' ? <>Showing the current financial year plus the previous two, and anything unresolved. Older records are in the company-local archive. <Link href="/invoices">Back to the latest 15 months</Link></> : <>Showing the latest 15 months and anything unresolved. <Link href="/invoices?history=1">Retrieve History</Link></>}</p>
    {(sp.from || sp.to) && <p role="note" className="card">Invoice date {sp.from ?? 'start'} to {sp.to ?? 'today'} (the complete period). <Link href="/invoices">Clear period</Link></p>}
    <form className="toolbar" role="search" action="/invoices">{sp.from && <input type="hidden" name="from" value={sp.from} />}{sp.to && <input type="hidden" name="to" value={sp.to} />}<input name="q" defaultValue={sp.q} placeholder="Invoice number or client" aria-label="Search invoices" />
      <select name="status" defaultValue={sp.status ?? ''} aria-label="Status"><option value="">Any status</option>{Object.entries(INVOICE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <select name="client" defaultValue={sp.client ?? ''} aria-label="Client"><option value="">All clients</option>{d.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><button>Apply</button>{(sp.q || sp.status || sp.client) && <Link href="/invoices">Clear</Link>}</form>
    <table><thead><tr><th>Invoice</th><th>Client</th><th>Date</th><th className="num">LRs</th><th className="num">Pre-GST</th><th className="num">Gross</th><th className="num">Outstanding</th><th>Status</th><th>Next step</th><th>Submitted / due</th></tr></thead><tbody>
      {d.rows.map((i) => <tr key={i.id}><td><Link href={`/invoices/${i.id}`}>{i.invoice_no}</Link></td><td>{i.client_name}</td><td>{i.invoice_date}</td><td className="num">{i.lr_count}</td><td className="num">{formatInr(i.base_paise)}</td><td className="num">{formatInr(i.gross_paise)}</td>
        <td className="num">{i.status === 'approved' ? formatInr(i.balance.outstanding) : '—'}</td><td><Pill tone={i.status === 'approved' ? 'good' : i.status === 'rejected' ? 'bad' : 'warn'}>{INVOICE_LABEL[i.status]}</Pill></td><td>{nextOf(i)}</td><td>{i.submitted_on ? <>{i.submitted_on}<div className="muted">due {i.due_date ?? '—'}</div></> : i.status === 'approved' ? <Pill tone="warn">Not submitted</Pill> : '—'}</td></tr>)}
      {!d.rows.length && <tr><td colSpan={10} className="muted">No invoices match.</td></tr>}</tbody></table>
    {d.close && d.open && <div className="card"><h3 style={{ marginTop: 0 }}>Close financial year {d.open}</h3><p className="muted">The year has ended but is still open, so new invoices and notes keep its numbering series. Close it to start the new year's series at the configured first number.</p>
      <ActionForm action={closeFyAction} label="Close year"><input type="hidden" name="fy" value={d.open} /><input name="note" placeholder="Note (optional)" aria-label="Note" /></ActionForm></div>}</>);
}
