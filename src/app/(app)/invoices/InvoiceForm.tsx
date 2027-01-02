'use client';
import { Must } from '@/components/Must';
import { useEffect, useState } from 'react';
import type { FormState } from '@/lib/server';
import { billTotals, BILL_FORMATS } from '@/lib/bill';
import { formatInr } from '@/lib/money';
import { useFormAction } from '@/components/useFormAction';

interface Lr { id: string; lr_no: string; hard_lr_ref: string; billing_gstin: string | null; trip_date: string; base: string; adjustments: string; accepted_date: string }
/** Invoice builder: selections, date and number survive a failed attempt; totals use the same exact half-up tax rule as the server. */
export function InvoiceForm({ action, clientId, lrs, gstPct, gstSource, max, today, format, old }: { old?: { date: string; format: string; trips: string[] } | null; action: (s: FormState, fd: FormData) => Promise<FormState>; clientId: string; lrs: Lr[]; gstPct: string | null; gstSource: string; max: number; today: string; format: string }) {
  const [state, formAction, pending, ref] = useFormAction(action);
  const kept = state && !state.ok ? state.values : undefined;
  const [sel, setSel] = useState<Set<string>>(new Set(kept?.trip_ids ? String(kept.trip_ids).split(',') : lrs.filter((l) => old?.trips.includes(l.id)).map((l) => l.id)));
  // boxes ticked before the page finished loading count too
  useEffect(() => { const ticked = [...ref.current!.querySelectorAll<HTMLInputElement>('[name=trip_ids]:checked')].map((x) => x.value); if (ticked.length) setSel(new Set(ticked)); }, [ref]);
  const rows = lrs.filter((l) => sel.has(l.id));
  const gstins = new Set(rows.map((l) => l.billing_gstin ?? ''));
  const base = rows.reduce((s, l) => s + BigInt(l.base) + BigInt(l.adjustments), 0n);
  const [layout, setLayout] = useState<string>(kept?.format ?? old?.format ?? format);
  const totals = gstPct === null ? null : billTotals(base, gstPct, layout);
  const err = (k: string) => state?.errors?.[k] ? <span className="err" role="alert">{state.errors[k]}</span> : null;
  return (
    <form ref={ref} action={formAction} aria-busy={pending}>
      <input type="hidden" name="client_id" value={clientId} />
      {state?.message && !state.ok && <div className="err" role="alert">{state.message}</div>}
      {gstPct === null && <div className="blocker" role="alert">The GST percentage for client invoices is not set. An Administrator fills it in under <a href="/admin/settings?tab=billing">Settings, Billing</a>, then you can create the invoice.</div>}
      <div className="grid2">
        <label className="f"><Must>Invoice date</Must><input type="date" name="invoice_date" defaultValue={kept?.invoice_date ?? old?.date ?? today} max={today} required />{err('invoice_date')}</label>
        <label className="f">Invoice format<select name="format" value={layout} onChange={(e) => setLayout(e.target.value)}>{BILL_FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}</select>{err('format')}</label>
      </div>
      <p className="muted"><button type="button" className="secondary sm" onClick={() => setSel(new Set(sel.size ? [] : lrs.slice(0, max).map((l) => l.id)))}>{sel.size ? 'Clear selection' : `Select first ${Math.min(max, lrs.length)}`}</button> {lrs.length} LR{lrs.length === 1 ? '' : 's'} ready for this client.</p>
      <table className="cardrows"><thead><tr><th><span className="sr-only">Select</span></th><th>LR</th><th>Hard copy</th><th>Billing GSTIN</th><th>Trip date</th><th>POD accepted</th><th className="num">LR revenue</th><th className="num">Approved extras</th></tr></thead><tbody>
        {lrs.map((l) => <tr key={l.id}><td><input type="checkbox" name="trip_ids" value={l.id} checked={sel.has(l.id)} aria-label={`Select ${l.lr_no}`} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(l.id); else n.delete(l.id); setSel(n); }} /></td><td>{l.lr_no}</td><td>{l.hard_lr_ref}</td><td>{l.billing_gstin ?? '—'}</td><td>{l.trip_date}</td><td>{l.accepted_date}</td><td className="num">{formatInr(l.base)}</td><td className="num">{BigInt(l.adjustments) > 0n ? formatInr(l.adjustments) : '—'}</td></tr>)}
        {!lrs.length && <tr><td colSpan={8} className="muted">No LR for this client is ready: it needs an accepted POD, a saved price and no active invoice.</td></tr>}</tbody></table>
      {err('trip_ids')}
      {gstins.size > 1 && <div className="blocker" role="alert">These LRs are billed under different GSTINs. One invoice carries one client and one billing GSTIN: select LRs with the same GSTIN.</div>}
      <div className="reviewbar" role="region" aria-label="Invoice review totals" aria-live="polite">
        <span className="tot">Selected LRs<strong>{rows.length} of max {max}</strong></span>
        <span className="tot">Pre-GST base<strong>{formatInr(base)}</strong></span>
        <span className="tot">GST {gstPct ?? '—'}% ({gstSource})<strong>{totals === null ? '—' : formatInr(totals.tax)}</strong></span>
        <span className="tot">Gross<strong>{totals === null ? '—' : formatInr(totals.gross)}</strong></span>
        <div className="actions"><button type="submit" disabled={pending || !rows.length || gstPct === null || gstins.size > 1}>{pending ? 'Creating…' : old ? 'Resubmit for approval' : 'Create invoice for approval'}</button></div>
      </div>
    </form>
  );
}
