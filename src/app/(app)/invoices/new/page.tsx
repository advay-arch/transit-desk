import { Must } from '@/components/Must';
import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { missingSetup } from '@/lib/setup';
import { SetupChecklist } from '@/components/SetupChecklist';
import { eligibleLrs, MAX_LRS } from '@/lib/invoices';
import { effectiveSettings } from '@/lib/workflow';
import { istDate } from '@/lib/time';
import { invoiceCreateAction } from '@/app/actions-p3';
import { InvoiceForm } from '../InvoiceForm';
import { PageHead, Panel } from '@/components/ui';
import { queueRows } from '@/lib/reports';
import { formatInr } from '@/lib/money';

export default async function NewInvoice({ searchParams }: { searchParams: Promise<{ client?: string; again?: string }> }) {
  const { client, again } = await searchParams;
  const d = await runOrDenied(async (db, a) => {
    if (!can(a, 'invoice.create')) return null;
    const all = await eligibleLrs(db, a); const blocked = can(a, 'report.counts') ? await queueRows(db, a, 'blocked', istDate(new Date())) : [];
    const old = client && /^[0-9a-f-]{36}$/i.test(again ?? '') ? (await db.query(`select i.invoice_date::text date, i.bill_format format, i.reject_reason why, array(select trip_id::text from invoice_lrs where invoice_id=i.id) trips from invoices i where i.id=$1 and i.client_id=$2 and i.status='rejected' and i.created_by=$3`, [again, client, a.employeeId])).rows[0] : null;
    return { old, all, blocked, setup: isAdmin(a) ? await missingSetup(db) : [], clients: (await db.query(`select id, name from clients where status='active' ${a.assignedClientIds.length ? 'and id = any($1)' : ''} order by name`, a.assignedClientIds.length ? [a.assignedClientIds] : [])).rows,
      format: client ? ((await db.query('select bill_format from clients where id=$1', [client])).rows[0]?.bill_format ?? 'gmi') : 'gmi',
      lrs: client ? await eligibleLrs(db, a, client) : [], gst: client ? ((await db.query('select gst_pct from clients where id=$1', [client])).rows[0]?.gst_pct ?? (await effectiveSettings(db)).pod_invoicing.default_client_gst_pct) : null, gstSource: client && (await db.query('select gst_pct from clients where id=$1', [client])).rows[0]?.gst_pct != null ? "client's approved treatment" : 'default treatment' };
  });
  if (!d) return <Denied />;
  return (<><p className="back"><Link href="/invoices">← Invoices</Link></p>
    <PageHead title="Create invoice" desc={`Pick a client, then up to ${MAX_LRS} LRs with an accepted POD and a saved price. Everything is rechecked when you create it and again at approval.`} />
    <SetupChecklist items={d.setup} />
    <Panel title="Ready by client" sub="Eligible LRs (accepted required POD, advance cleared, priced) and what is still blocked. Pick a client to prepare its invoice.">
      <table className="cardrows"><thead><tr><th>Client</th><th className="num">Ready LRs</th><th className="num">Pre-GST value</th><th className="num">Blocked</th><th>Action</th></tr></thead><tbody>
        {d.clients.map((c) => { const mine = d.all.filter((l: any) => l.client_id === c.id); const bl = d.blocked.filter((r) => r.client_id === c.id).length; const val = mine.reduce((n: bigint, l: any) => n + BigInt(l.base) + BigInt(l.adjustments), 0n);
          return <tr key={c.id} className={c.id === client ? 'zero' : undefined}><td>{c.name}</td><td className="num">{mine.length}</td><td className="num">{formatInr(val)}</td><td className="num">{bl > 0 ? <Link href="/billing?view=blocked">{bl}</Link> : 0}</td><td>{mine.length ? <Link href={`/invoices/new?client=${c.id}`}>Prepare invoice →</Link> : <span className="muted">Nothing ready</span>}</td></tr>; })}</tbody></table></Panel>
    <form className="toolbar" action="/invoices/new"><label><Must>Client </Must><select name="client" defaultValue={client ?? ''} required><option value="">Select…</option>{d.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label><button>Show eligible LRs</button></form>
    {client && <div className="card">{d.old && <div className="blocker" role="status"><strong>This was turned down: {d.old.why}</strong> The same LRs are ticked below. Correct what was wrong and send it again.</div>}<InvoiceForm key={`${client}${again ?? ''}`} old={d.old} action={invoiceCreateAction} clientId={client} lrs={d.lrs} gstPct={d.gst === null ? null : String(d.gst)} gstSource={d.gstSource} max={MAX_LRS} today={istDate(new Date())} format={d.format} /></div>}
  </>);
}
