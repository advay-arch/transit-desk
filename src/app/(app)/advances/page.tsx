import Link from 'next/link';
import { PageHead } from '@/components/ui';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can } from '@/lib/access';
import { ADVANCE_LABEL, eligibleLrs, listAdvances } from '@/lib/advances';
import { formatInr } from '@/lib/money';
import { MasterTableForm } from './BatchForm';

export default async function Advances({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const sheetWhere = sp.sheet === 'checker' ? `where b.status='draft' and b.prepared_by <> $1` : sp.sheet === 'payment' ? `where b.status='verified'` : '';
  const d = await runOrDenied(async (db, a) => ({
    rows: await listAdvances(db, a, { status: sp.status || undefined, q: sp.q }), eligible: sp.status ? [] : await eligibleLrs(db, a),
    batches: can(a, 'advance.prepare') || can(a, 'advance.verify') || can(a, 'advance.utr') ? (await db.query(`select b.*, (select count(*)::int from advance_batch_rows r where r.batch_id=b.id) n, (select coalesce(sum(bank_paise),0)::text from advance_batch_rows r where r.batch_id=b.id) bank from advance_batches b ${sheetWhere} order by created_at desc limit 50`, sp.sheet === 'checker' ? [a.employeeId] : [])).rows : [],
    prepare: can(a, 'advance.prepare'),
  }));
  if (!d) return <Denied />;
  const approved = d.rows.filter((r) => r.status === 'approved');
  return (<><PageHead title="Advances" desc="Requests, escalation and payment sheets." />
    <form className="toolbar" action="/advances"><input name="q" defaultValue={sp.q} placeholder="LR, hard-copy ref or vendor" aria-label="Search advances" />
      <select name="status" defaultValue={sp.status ?? ''} aria-label="Status"><option value="">All statuses</option>{Object.entries(ADVANCE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select><button>Apply</button>{(sp.q || sp.status) && <Link href="/advances">Clear</Link>}</form>
    {!sp.status && <div className="card"><h3 style={{ marginTop: 0 }}>Issued LRs without an advance ({d.eligible.length})</h3>
      <table><thead><tr><th>LR</th><th>Hard-copy ref</th><th>Client</th><th>Trip date</th><th>Advance target</th></tr></thead><tbody>
        {d.eligible.map((e) => <tr key={e.id}><td><Link href={`/trips/${e.id}`}>{e.lr_no}</Link></td><td>{e.hard_lr_ref}</td><td>{e.client_name}</td><td>{e.trip_date}</td><td>{e.target ? formatInr(e.target) : '—'}</td></tr>)}
        {!d.eligible.length && <tr><td colSpan={5} className="muted">None.</td></tr>}</tbody></table></div>}
    <div className="card"><h3 style={{ marginTop: 0 }}>Advances ({d.rows.length})</h3>
      {d.prepare && approved.length > 0 ? <MasterTableForm rows={approved.map((r) => ({ id: r.id, lr: r.lr_no, vendor: r.vendor_name, total: formatInr(r.total_paise), bank: formatInr(r.bank_paise) }))} /> : null}
      <table><thead><tr><th>LR</th><th>Client</th><th>Vendor</th><th>Total</th><th>Diesel</th><th>Bank part</th><th>Status</th></tr></thead><tbody>
        {d.rows.map((r) => <tr key={r.id}><td><Link href={`/trips/${r.trip_id}`}>{r.lr_no}</Link></td><td>{r.client_name}</td><td>{r.vendor_name}</td><td>{formatInr(r.total_paise)}</td><td>{formatInr(r.diesel_paise)}</td><td>{formatInr(r.bank_paise)}</td><td><span className="badge">{ADVANCE_LABEL[r.status]}</span></td></tr>)}
        {!d.rows.length && <tr><td colSpan={7} className="muted">No advances match.</td></tr>}</tbody></table></div>
    {(d.batches.length > 0 || sp.sheet) && <div className="card"><h3 style={{ marginTop: 0 }}>Date-wise sheets{sp.sheet === 'checker' ? ' awaiting a checker' : sp.sheet === 'payment' ? ' awaiting payment records' : ''} ({d.batches.length})</h3>{sp.sheet && <p><Link href="/advances">Show all sheets</Link></p>}<table><thead><tr><th>Sheet</th><th>Date</th><th>LRs</th><th>Bank total</th><th>Status</th></tr></thead><tbody>
      {!d.batches.length && <tr><td colSpan={5} className="muted">No sheets match.</td></tr>}{d.batches.map((b) => <tr key={b.id}><td><Link href={`/advances/${b.id}`}>{b.batch_no}</Link></td><td>{b.sheet_date}</td><td>{b.n}</td><td>{formatInr(b.bank)}</td><td><span className="badge">{b.status}</span></td></tr>)}</tbody></table></div>}
  </>);
}
