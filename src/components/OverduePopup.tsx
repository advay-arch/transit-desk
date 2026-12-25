'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { formatInr } from '@/lib/money';
import type { AlertItem } from '@/lib/overdue';

interface Data { counts: { receipts: number; payables: number; holds: number; exceptions: number; old_fy: number; open: number }; totals: { receipts_paise: string; payables_paise: string; holds_paise: string };
  receipts: AlertItem[]; payables: AlertItem[]; holds: AlertItem[]; exceptions: AlertItem[]; sections: { receipts: boolean; payables: boolean } }
const RED = '#b42318';
function Rows({ items, hold }: { items: AlertItem[]; hold?: boolean }) {
  return <table><thead><tr><th>Ref</th><th>Party</th><th>Due</th>{!hold && <th className="num">Days</th>}<th className="num">Amount</th><th></th></tr></thead><tbody>
    {items.map((i) => <tr key={`${i.kind}${i.id}`}><td><Link href={i.href}>{i.ref}</Link></td><td>{i.party}</td><td>{i.due_date ?? '—'}</td>{!hold && <td className="num">{i.days_overdue ?? '—'}</td>}<td className="num">{formatInr(i.amount_paise)}</td>
      <td>{i.old_fy && <span className="badge bad">Old FY {i.original_fy}</span>} {i.acknowledged && <span className="badge warn">Acknowledged by {i.acknowledged.by}</span>} {i.note && <span className="muted">{i.note}</span>}</td></tr>)}</tbody></table>;
}
/** The red overdue popup. It opens on every dashboard visit while items remain; dismissing it leaves the red indicator, which reopens it. Nothing is stored on dismiss. */
export function OverduePopup({ data }: { data: Data }) {
  const [open, setOpen] = useState(true); const close = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) close.current?.focus(); }, [open]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }; window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k); }, []);
  if (!data.counts.open) return null;
  const c = data.counts;
  return (<>
    <button type="button" data-testid="overdue-indicator" aria-expanded={open} onClick={() => setOpen(true)} style={{ background: RED, color: '#fff', border: 0, borderRadius: 6, padding: '6px 12px', fontWeight: 600, marginBottom: 12 }}>
      ⚠ Overdue: {c.open} open{c.old_fy > 0 ? ` · ${c.old_fy} Old FY` : ''}</button>
    {open && <div className="overlay" role="alertdialog" aria-modal="true" aria-labelledby="od-h" style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', zIndex: 50, display: 'grid', placeItems: 'center', padding: 12 }}>
      <div className="dialog" style={{ background: '#fff', border: `3px solid ${RED}`, borderRadius: 8, maxWidth: 980, width: '100%', maxHeight: '90vh', overflow: 'auto', padding: 16 }}>
        <h2 id="od-h" style={{ color: RED, marginTop: 0 }}>Overdue receipts and payables</h2>
        {data.sections.receipts && <section aria-label="Customer receipts overdue"><h3>Customer receipts overdue ({c.receipts}) · {formatInr(data.totals.receipts_paise)}</h3>{c.receipts ? <Rows items={data.receipts} /> : <p className="muted">None.</p>}</section>}
        {data.sections.payables && <section aria-label="Vendor payables overdue"><h3>Approved vendor payables overdue ({c.payables}) · {formatInr(data.totals.payables_paise)}</h3>{c.payables ? <Rows items={data.payables} /> : <p className="muted">None.</p>}
          {c.holds > 0 && <><h4>On hold: GST awaiting GSTR-2B verification ({c.holds}) · {formatInr(data.totals.holds_paise)} (not in the overdue total)</h4><Rows items={data.holds} hold /></>}</section>}
        {c.exceptions > 0 && <section aria-label="Configuration exceptions"><h3>Configuration exceptions ({c.exceptions})</h3><Rows items={data.exceptions} /></section>}
        <p style={{ display: 'flex', gap: 12, alignItems: 'center' }}><button ref={close} type="button" onClick={() => setOpen(false)}>Dismiss (the red indicator stays)</button><Link href="/overdue">Review and acknowledge items →</Link></p>
      </div></div>}
  </>);
}
