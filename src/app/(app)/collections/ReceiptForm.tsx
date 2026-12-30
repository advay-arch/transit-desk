'use client';
import { Must } from '@/components/Must';
import { useEffect, useState } from 'react';
import type { FormState } from '@/lib/server';
import { rupeesToPaise, formatInr } from '@/lib/money';
import { useFormAction } from '@/components/useFormAction';

interface Inv { id: string; invoice_no: string; due_date: string | null; outstanding: string }
/** Receipt entry. One request key per form load makes a double submit a replay. Allocation totals must equal the receipt before it can be saved. */
export function ReceiptForm({ action, clientId, invoices, today, mixedOk, requestKey }: { action: (s: FormState, fd: FormData) => Promise<FormState>; clientId: string; invoices: Inv[]; today: string; mixedOk: boolean; requestKey: string }) {
  const [state, formAction, pending, ref] = useFormAction(action);
  const [v, setV] = useState<Record<string, string>>({});
  // The totals are read from the form itself: on load (amounts typed early still count) and after every save (the cleared boxes clear the review).
  const sync = () => setV(Object.fromEntries([...new FormData(ref.current!)].map(([k, x]) => [k.replace(/^alloc\./, ''), String(x)])));
  useEffect(sync, [state, ref]);
  const p = (k: string) => rupeesToPaise(v[k] ?? '') ?? 0n;
  const bank = p('bank'), tds = p('tds');
  const ab = invoices.reduce((s, i) => s + p(`${i.id}.bank`), 0n), at = invoices.reduce((s, i) => s + p(`${i.id}.tds`), 0n);
  const used = invoices.filter((i) => p(`${i.id}.bank`) + p(`${i.id}.tds`) > 0n).length;
  const balanced = ab === bank && at === tds && bank + tds > 0n;
  const e = state?.errors ?? {};
  return (
    <form ref={ref} action={formAction} onChange={sync} aria-busy={pending}>
      <input type="hidden" name="client_id" value={clientId} /><input type="hidden" name="request_key" value={requestKey} />
      {state?.message && <div className={state.ok ? 'ok' : 'err'} role="status">{state.message}</div>}
      <div className="grid2">
        <label className="f"><Must>Received on</Must><input type="date" name="received_date" defaultValue={today} max={today} />{e.received_date && <span className="err">{e.received_date}</span>}</label>
        <label className="f"><Must>Bank amount ₹</Must><input name="bank" inputMode="decimal" />{e.bank && <span className="err">{e.bank}</span>}</label>
        <label className="f"><Must>Bank reference</Must><input name="bank_ref" />{e.bank_ref && <span className="err">{e.bank_ref}</span>}</label>
        <label className="f">TDS withheld ₹<input name="tds" inputMode="decimal" />{e.tds && <span className="err">{e.tds}</span>}</label>
        <label className="f">TDS certificate / deduction reference{tds > 0n && ' (required)'}<input name="tds_ref" aria-invalid={tds > 0n && !(v.tds_ref ?? '').trim()} />{(e.tds_ref || (tds > 0n && !(v.tds_ref ?? '').trim())) && <span className="err">{e.tds_ref ?? 'Client TDS needs its certificate or deduction reference'}</span>}</label></div>
      <table className="stacked cardrows"><thead><tr><th>Invoice</th><th>Due</th><th className="num">Outstanding</th><th>Apply bank ₹</th><th>Apply TDS ₹</th></tr></thead><tbody>
        {invoices.map((i) => <tr key={i.id}><td data-label="Invoice">{i.invoice_no}</td><td data-label="Due">{i.due_date ?? '—'}</td><td data-label="Outstanding" className="num">{formatInr(i.outstanding)}</td>
          <td data-label="Apply bank ₹"><input name={`alloc.${i.id}.bank`} inputMode="decimal" aria-label={`Bank applied to ${i.invoice_no}`} /></td>
          <td data-label="Apply TDS ₹"><input name={`alloc.${i.id}.tds`} inputMode="decimal" aria-label={`TDS applied to ${i.invoice_no}`} /></td></tr>)}
        {!invoices.length && <tr><td colSpan={5} className="muted">No outstanding invoices for this client.</td></tr>}</tbody></table>
            <section className="card" aria-label="Review before saving" aria-live="polite"><h4 style={{ marginTop: 0 }}>Review</h4>
        <dl className="kv"><dt>Bank received</dt><dd>{formatInr(bank)}{v.bank_ref ? ` · ref ${v.bank_ref}` : ''}</dd><dt>Client TDS</dt><dd>{formatInr(tds)}{tds > 0n ? ` · certificate ${v.tds_ref?.trim() || 'missing'}` : ''}</dd><dt>Applied to invoices</dt><dd>{formatInr(ab + at)} of {formatInr(bank + tds)}</dd></dl>
        <table className="stacked cardrows"><thead><tr><th>Invoice</th><th className="num">Outstanding</th><th className="num">Bank</th><th className="num">TDS</th><th className="num">Remaining after this receipt</th></tr></thead><tbody>
          {invoices.filter((i) => p(`${i.id}.bank`) + p(`${i.id}.tds`) > 0n).map((i) => { const left = BigInt(i.outstanding) - p(`${i.id}.bank`) - p(`${i.id}.tds`); return <tr key={i.id}><td data-label="Invoice">{i.invoice_no}</td><td data-label="Outstanding" className="num">{formatInr(i.outstanding)}</td><td data-label="Bank" className="num">{formatInr(p(`${i.id}.bank`))}</td><td data-label="TDS" className="num">{formatInr(p(`${i.id}.tds`))}</td><td data-label="Remaining" className="num"><strong>{formatInr(left)}</strong>{left < 0n && <span className="err"> exceeds the balance</span>}</td></tr>; })}
          {used === 0 && <tr><td colSpan={5} className="muted">Enter the amounts to apply to see the balance left on each invoice.</td></tr>}</tbody></table></section>
      {e.allocations && <div className="err" role="alert">{e.allocations}</div>}
      {used > 1 && !mixedOk && <div className="blocker" role="alert">One receipt across several invoices needs the owner's approval of that treatment (not enabled).</div>}
      <p className="muted">Bank applied {formatInr(ab)} of {formatInr(bank)} · TDS applied {formatInr(at)} of {formatInr(tds)}{!balanced && bank + tds > 0n ? ' — totals must match exactly' : ''}. Only the bank amount goes to bank matching.</p>
      <div className="actions"><button type="submit" disabled={pending || !balanced || (used > 1 && !mixedOk)}>{pending ? 'Recording…' : 'Record receipt'}</button></div>
    </form>
  );
}
