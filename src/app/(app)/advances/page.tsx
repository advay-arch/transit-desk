import Link from 'next/link';
import { Flow, PageHead } from '@/components/ui';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, isAdmin } from '@/lib/access';
import { ADVANCE_LABEL, ADVANCE_WAITING, SHEET_LABEL, eligibleLrs, listAdvances, sheetScope } from '@/lib/advances';
import { formatInr } from '@/lib/money';
import { istDate } from '@/lib/time';
import { MasterTableForm } from './BatchForm';
import { Pager, pageOf } from '@/components/Pager';

/** Where an advance can be sitting, in order. */
const STAGE: Record<string, [string, string[]]> = { ops: ['With Operations', ['draft', 'returned']], finance: ['With Finance', ['finance_review', 'pending_finance']], approver: ['With Manager or Admin', ['pending_manager', 'pending_admin']], approved: ['Ready for a sheet', ['approved']], paid: ['Paid', ['paid']] };

export default async function Advances({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const sheetWhere = sp.sheet === 'checker' ? `b.status='draft' and b.prepared_by <> $1` : sp.sheet === 'payment' ? `b.status='verified'` : 'true';
  const d = await runOrDenied(async (db, a) => { const sq: unknown[] = sp.sheet === 'checker' ? [isAdmin(a) ? '00000000-0000-0000-0000-000000000000' : a.employeeId] : []; return {
    rows: await listAdvances(db, a, { status: sp.status || undefined, q: sp.q }), all: await listAdvances(db, a, { q: sp.q }), eligible: await eligibleLrs(db, a),
    batches: can(a, 'advance.prepare') || can(a, 'advance.verify') || can(a, 'advance.utr') ? (await db.query(`select b.*, (select count(*)::int from advance_batch_rows r where r.batch_id=b.id) n, (select coalesce(sum(bank_paise),0)::text from advance_batch_rows r where r.batch_id=b.id) bank from advance_batches b where ${sheetWhere} and ${sheetScope(a, sq)} order by created_at desc`, sq)).rows : [],
    prepare: can(a, 'advance.prepare'),
  }; });
  if (!d) return <Denied />;
  const stage = sp.stage && STAGE[sp.stage] ? sp.stage : '';
  const rows = stage ? d.rows.filter((r) => STAGE[stage][1].includes(r.status)) : d.rows;
  const approved = d.rows.filter((r) => r.status === 'approved');
  const view = sp.sheet ? 'sheets' : sp.view === 'nolr' || sp.view === 'sheets' ? sp.view : 'advances';
  const hasSheets = d.batches.length > 0 || !!sp.sheet;
  const tabs: [string, string, number | null][] = [['advances', 'Advances', rows.length], ['nolr', 'LRs without an advance', d.eligible.length], ...(hasSheets ? [['sheets', 'Sheets', d.batches.length] as [string, string, number]] : [])];
  const qs = (o: Record<string, string>) => `/advances?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.status ? { status: sp.status } : {}), ...(stage ? { stage } : {}), ...o })}`;
  const flow = [{ label: 'No advance yet', n: d.eligible.length, on: view === 'nolr', href: view === 'nolr' ? '/advances' : '/advances?view=nolr' },
    ...Object.entries(STAGE).map(([k, [label, statuses]]) => ({ label, n: d.all.filter((r) => statuses.includes(r.status)).length, on: stage === k, info: k === 'paid', href: stage === k ? '/advances' : `/advances?stage=${k}` }))];
  const eligible = pageOf(d.eligible, sp.pe);
  const pg = pageOf(rows, sp.page);
  const sheets = pageOf(d.batches, sp.pb);
  return (<><PageHead title="Advance approval" desc="Advances to vendors for issued LRs. Each row shows whose decision it is waiting on. Open the LR to see the evidence." />
    <Flow label="Advance stages" steps={flow} />
    <form className="toolbar" role="search" action="/advances"><input name="q" defaultValue={sp.q} placeholder="LR, hard-copy ref or vendor" aria-label="Search advances" />
      <select name="status" defaultValue={sp.status ?? ''} aria-label="Status"><option value="">All statuses</option>{Object.entries(ADVANCE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select><button>Apply</button>{(sp.q || sp.status || stage) && <Link className="btn secondary" href="/advances">Clear</Link>}</form>
    <nav className="tabs" aria-label="Advance views">{tabs.map(([k, label, n]) => <Link key={k} href={k === 'advances' ? qs({}) : qs({ view: k })} aria-current={view === k ? 'page' : undefined}>{label}<small>{n}</small></Link>)}</nav>
    {view === 'nolr' && <div className="card"><h3 style={{ marginTop: 0 }}>Issued LRs without an advance ({d.eligible.length})</h3>
      <table className="cardrows"><thead><tr><th>LR</th><th>Hard-copy ref</th><th>Client</th><th>Trip date</th><th>Advance target</th><th>Action</th></tr></thead><tbody>
        {eligible.rows.map((e) => <tr key={e.id}><td><Link href={`/trips/${e.id}?tab=advances`}>{e.lr_no}</Link></td><td>{e.hard_lr_ref}</td><td>{e.client_name}</td><td>{e.trip_date}</td><td>{e.target ? formatInr(e.target) : '—'}</td><td><Link href={`/trips/${e.id}?tab=advances`}>Request or confirm none →</Link></td></tr>)}
        {!d.eligible.length && <tr><td colSpan={6} className="muted">None.</td></tr>}</tbody></table><Pager of={eligible} path="/advances" sp={sp} param="pe" /></div>}
    {view === 'advances' && <div className="card"><h3 style={{ marginTop: 0 }}>Advances ({rows.length})</h3>
      {d.prepare && approved.length > 0 ? <MasterTableForm today={istDate(new Date())} rows={approved.map((r) => ({ id: r.id, lr: r.lr_no, vendor: r.vendor_name, total: formatInr(r.total_paise), bank: formatInr(r.bank_paise) }))} /> : null}
      <table className="stacked cardrows"><thead><tr><th>LR</th><th>Client / vendor</th><th>Decision</th><th>Waiting on</th><th className="num">Bank</th><th className="num">Diesel</th><th className="num">Total</th></tr></thead><tbody>
        {pg.rows.map((r) => <tr key={r.id}><td data-label="LR"><Link href={`/trips/${r.trip_id}?tab=advances`}>{r.lr_no}</Link><div className="muted">{r.hard_lr_ref}</div></td><td data-label="Client / vendor">{r.client_name}<div className="muted">{r.vendor_name}</div></td><td data-label="Decision"><span className={`badge ${r.status === 'paid' ? 'good' : r.status === 'returned' ? 'bad' : ''}`}>{ADVANCE_LABEL[r.status]}</span></td><td data-label="Waiting on">{ADVANCE_WAITING[r.status] ?? '—'}</td><td data-label="Bank" className="num">{formatInr(r.bank_paise)}</td><td data-label="Diesel" className="num">{formatInr(r.diesel_paise)}</td><td data-label="Total" className="num">{formatInr(r.total_paise)}</td></tr>)}
        {!rows.length && <tr><td colSpan={7} className="muted">No advances match.</td></tr>}</tbody></table><Pager of={pg} path="/advances" sp={sp} /></div>}
    {view === 'sheets' && hasSheets && <div className="card"><h3 style={{ marginTop: 0 }}>Date-wise sheets{sp.sheet === 'checker' ? ' awaiting a checker' : sp.sheet === 'payment' ? ' awaiting payment records' : ''} ({d.batches.length})</h3>{sp.sheet && <p><Link href="/advances?view=sheets">Show all sheets</Link></p>}<table className="cardrows"><thead><tr><th>Sheet</th><th>Date</th><th>LRs</th><th className="num">Bank total</th><th>Status</th></tr></thead><tbody>
      {!d.batches.length && <tr><td colSpan={5} className="muted">No sheets match.</td></tr>}{sheets.rows.map((b) => <tr key={b.id}><td><Link href={`/advances/${b.id}`}>{b.batch_no}</Link></td><td>{b.sheet_date}</td><td>{b.n}</td><td className="num">{formatInr(b.bank)}</td><td><span className="badge">{SHEET_LABEL[b.status] ?? b.status}</span></td></tr>)}</tbody></table><Pager of={sheets} path="/advances" sp={sp} param="pb" /></div>}
  </>);
}
