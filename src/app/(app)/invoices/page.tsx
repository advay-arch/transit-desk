import Link from 'next/link';
import { RangeSwitch, FilterChips } from '@/components/List';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { eligibleLrs, INVOICE_LABEL, listInvoices } from '@/lib/invoices';
import { formatInr } from '@/lib/money';
import { Flow, PageHead, Pill } from '@/components/ui';
import { ActionForm } from '@/components/MasterForm';
import { closeFyAction } from '@/app/actions-p3';
import { fyOf, istDate, isValidDate } from '@/lib/time';
import { Pager, pageOf } from '@/components/Pager';

export default async function Invoices({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const d = await runOrDenied(async (db, a) => ({ rows: await listInvoices(db, a, { status: sp.status || undefined, clientId: sp.client || undefined, q: sp.q, from: sp.from && isValidDate(sp.from) ? sp.from : undefined, to: sp.to && isValidDate(sp.to) ? sp.to : undefined, window: { asOf: istDate(new Date()), history: sp.history === '1' } }), create: can(a, 'invoice.create'), ready: can(a, 'invoice.create') ? (await eligibleLrs(db, a)).length : 0, close: can(a, 'fy.close'), open: (await db.query(`select min(fy) fy from (select fy from invoices where fy is not null union select fy from notes where fy is not null) x where fy < $1 and not exists (select 1 from fy_closures c where c.fy = x.fy)`, [fyOf(istDate(new Date()))])).rows[0].fy as string | null,
    clients: (await db.query(`select id, name from clients where status='active' ${a.assignedClientIds.length ? 'and id = any($1)' : ''} order by name`, a.assignedClientIds.length ? [a.assignedClientIds] : [])).rows }));
  if (!d) return <Denied />;
  const nextOf = (i: (typeof d.rows)[number]) => i.status === 'pending_approval' ? 'Finance approval' : i.status !== 'approved' ? '—' : !i.submitted_on ? 'Send to client' : !i.client_recorded_on ? 'Enter client-booked date' : BigInt(i.balance.outstanding) > 0n ? 'Collect' : 'Settled';
  const STEPS: [string, string][] = [['Finance approval', 'Awaiting approval'], ['Send to client', 'To send'], ['Enter client-booked date', 'Awaiting booked date'], ['Collect', 'To collect'], ['Settled', 'Settled']];
  const rows = sp.next ? d.rows.filter((i) => nextOf(i) === sp.next) : d.rows;
  const flow = [...(d.create ? [{ label: 'LRs ready to bill', n: d.ready, href: '/invoices/new' }] : []),
    ...STEPS.map(([k, label]) => ({ label, n: d.rows.filter((i) => nextOf(i) === k).length, on: sp.next === k, info: k === 'Settled', href: sp.next === k ? '/invoices' : `/invoices?next=${encodeURIComponent(k)}` }))];
  const pg = pageOf(rows, sp.page);
  return (<>
    <PageHead title="Client invoicing" desc="Invoices sent to clients. Each invoice covers one client's LRs. One person prepares it, another approves it, then it is sent." action={d.create ? <Link href="/invoices/new" className="btn">Create invoice</Link> : null} />
    <Flow label="Invoice stages" steps={flow} />
    <div className="listbar"><span /><RangeSwitch path="/invoices" full={sp.history === '1'} sp={sp} /></div>
    <FilterChips clear="/invoices" chips={[(sp.from || sp.to) && `Invoice date ${sp.from ?? 'start'} to ${sp.to ?? 'today'} (the complete period)`]} />
    <form className="toolbar" role="search" action="/invoices">{sp.from && <input type="hidden" name="from" value={sp.from} />}{sp.to && <input type="hidden" name="to" value={sp.to} />}<input name="q" defaultValue={sp.q} placeholder="Invoice number or client" aria-label="Search invoices" />
      <select name="status" defaultValue={sp.status ?? ''} aria-label="Status"><option value="">Any status</option>{Object.entries(INVOICE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
      <select name="client" defaultValue={sp.client ?? ''} aria-label="Client"><option value="">All clients</option>{d.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><button>Apply</button>{(sp.q || sp.status || sp.client || sp.next) && <Link className="btn secondary" href="/invoices">Clear</Link>}</form>
    <table className="stacked cardrows"><thead><tr><th>Invoice</th><th>Client</th><th>Date</th><th className="num">LRs</th><th className="num">Pre-GST</th><th className="num">Gross</th><th className="num">Outstanding</th><th>Status</th><th>Next step</th><th>Submitted / due</th></tr></thead><tbody>
      {pg.rows.map((i) => <tr key={i.id}><td data-label="Invoice"><Link href={`/invoices/${i.id}`}>{i.invoice_no}</Link></td><td data-label="Client">{i.client_name}</td><td data-label="Date">{i.invoice_date}</td><td data-label="LRs" className="num">{i.incentive_month ? <Pill>Incentive {i.incentive_month}</Pill> : i.lr_count}</td><td data-label="Pre-GST" className="num">{formatInr(i.base_paise)}</td><td data-label="Gross" className="num">{formatInr(i.gross_paise)}</td>
        <td data-label="Outstanding" className="num">{i.status === 'approved' ? formatInr(i.balance.outstanding) : '—'}</td><td data-label="Status"><Pill tone={i.status === 'approved' ? 'good' : i.status === 'rejected' ? 'bad' : 'warn'}>{INVOICE_LABEL[i.status]}</Pill></td><td data-label="Next step">{nextOf(i)}</td><td data-label="Submitted">{i.submitted_on ? <>{i.submitted_on}<div className="muted">due {i.due_date ?? '—'}</div></> : i.status === 'approved' ? <Pill tone="warn">Not submitted</Pill> : '—'}</td></tr>)}
      {!rows.length && <tr><td colSpan={10} className="muted">No invoices match.</td></tr>}</tbody></table><Pager of={pg} path="/invoices" sp={sp} />
    {d.close && d.open && <div className="card"><h3 style={{ marginTop: 0 }}>Close financial year {d.open}</h3>
      <ActionForm action={closeFyAction} label="Close year"><input type="hidden" name="fy" value={d.open} /><input name="note" placeholder="Note (optional)" aria-label="Note" /></ActionForm></div>}</>);
}
