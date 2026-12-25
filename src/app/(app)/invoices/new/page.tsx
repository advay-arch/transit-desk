import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { eligibleLrs, MAX_LRS } from '@/lib/invoices';
import { effectiveSettings } from '@/lib/workflow';
import { istDate } from '@/lib/time';
import { invoiceCreateAction } from '@/app/actions-p3';
import { InvoiceForm } from '../InvoiceForm';
import { PageHead } from '@/components/ui';

export default async function NewInvoice({ searchParams }: { searchParams: Promise<{ client?: string }> }) {
  const { client } = await searchParams;
  const d = await runOrDenied(async (db, a) => {
    if (!can(a, 'invoice.create')) return null;
    return { clients: (await db.query(`select id, name from clients where status='active' ${a.assignedClientIds.length ? 'and id = any($1)' : ''} order by name`, a.assignedClientIds.length ? [a.assignedClientIds] : [])).rows,
      lrs: client ? await eligibleLrs(db, a, client) : [], gst: client ? ((await db.query('select gst_pct from clients where id=$1', [client])).rows[0]?.gst_pct ?? (await effectiveSettings(db)).pod_invoicing.default_client_gst_pct) : null, gstSource: client && (await db.query('select gst_pct from clients where id=$1', [client])).rows[0]?.gst_pct != null ? "client's approved treatment" : 'default treatment' };
  });
  if (!d) return <Denied />;
  return (<><p><Link href="/invoices">← Invoices</Link></p>
    <PageHead title="Create invoice" desc={`Pick a client, then up to ${MAX_LRS} LRs with an accepted POD and a saved price. Everything is rechecked when you create it and again at approval.`} />
    <form className="toolbar" action="/invoices/new"><label>Client <select name="client" defaultValue={client ?? ''} required><option value="">Select…</option>{d.clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label><button>Show eligible LRs</button></form>
    {client && <div className="card"><InvoiceForm action={invoiceCreateAction} clientId={client} lrs={d.lrs} gstPct={d.gst === null ? null : String(d.gst)} gstSource={d.gstSource} max={MAX_LRS} today={istDate(new Date())} /></div>}
  </>);
}
