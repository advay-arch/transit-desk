'use client';
import { useActionState, useState } from 'react';
import type { FormState } from '@/lib/server';
import { rupeesToPaise, formatInr } from '@/lib/money';

interface Inv { id: string; invoice_no: string; due_date: string | null; outstanding: string }
/** Receipt entry. One request key per form load makes a double submit a replay. Allocation totals must equal the receipt before it can be saved. */
export function ReceiptForm({ action, clientId, invoices, today, mixedOk, requestKey }: { action: (s: FormState, fd: FormData) => Promise<FormState>; clientId: string; invoices: Inv[]; today: string; mixedOk: boolean; requestKey: string }) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const [v, setV] = useState<Record<string, string>>({});
  const p = (k: string) => rupeesToPaise(v[k] ?? '') ?? 0n;
  const bank = p('bank'), tds = p('tds');
  const ab = invoices.reduce((s, i) => s + p(`${i.id}.bank`), 0n), at = invoices.reduce((s, i) => s + p(`${i.id}.tds`), 0n);
  const used = invoices.filter((i) => p(`${i.id}.bank`) + p(`${i.id}.tds`) > 0n).length;
  const balanced = ab === bank && at === tds && bank + tds > 0n;
  const e = state?.errors ?? {};
  return (
    <form action={formAction} aria-busy={pending}>
      <input type="hidden" name="client_id" value={clientId} /><input type="hidden" name="request_key" value={requestKey} />
      {state?.message && <div className={state.ok ? 'ok' : 'err'} role="status">{state.message}</div>}
      <div className="grid2">
        <label className="f">Received on<input type="date" name="received_date" defaultValue={today} max={today} />{e.received_date && <span className="err">{e.received_date}</span>}</label>
        <label className="f">Bank amount ₹<input name="bank" inputMode="decimal" onChange={(x) => setV({ ...v, bank: x.target.value })} />{e.bank && <span className="err">{e.bank}</span>}</label>
        <label className="f">Bank reference<input name="bank_ref" />{e.bank_ref && <span className="err">{e.bank_ref}</span>}</label>
        <label className="f">TDS withheld ₹<input name="tds" inputMode="decimal" onChange={(x) => setV({ ...v, tds: x.target.value })} />{e.tds && <span className="err">{e.tds}</span>}</label>
        <label className="f">TDS reference<input name="tds_ref" /></label></div>
      <table><thead><tr><th>Invoice</th><th>Due</th><th className="num">Outstanding</th><th>Apply bank ₹</th><th>Apply TDS ₹</th></tr></thead><tbody>
        {invoices.map((i) => <tr key={i.id}><td>{i.invoice_no}</td><td>{i.due_date ?? '—'}</td><td className="num">{formatInr(i.outstanding)}</td>
          <td><input name={`alloc.${i.id}.bank`} inputMode="decimal" aria-label={`Bank applied to ${i.invoice_no}`} onChange={(x) => setV({ ...v, [`${i.id}.bank`]: x.target.value })} /></td>
          <td><input name={`alloc.${i.id}.tds`} inputMode="decimal" aria-label={`TDS applied to ${i.invoice_no}`} onChange={(x) => setV({ ...v, [`${i.id}.tds`]: x.target.value })} /></td></tr>)}
        {!invoices.length && <tr><td colSpan={5} className="muted">No outstanding invoices for this client.</td></tr>}</tbody></table>
      {e.allocations && <div className="err" role="alert">{e.allocations}</div>}
      {used > 1 && !mixedOk && <div className="blocker" role="alert">One receipt across several invoices needs the owner's approval of that treatment (not enabled).</div>}
      <p className="muted">Bank applied {formatInr(ab)} of {formatInr(bank)} · TDS applied {formatInr(at)} of {formatInr(tds)}{!balanced && bank + tds > 0n ? ' — totals must match exactly' : ''}. Only the bank amount goes to bank matching.</p>
      <div className="actions"><button type="submit" disabled={pending || !balanced || (used > 1 && !mixedOk)}>{pending ? 'Recording…' : 'Record receipt'}</button></div>
    </form>
  );
}
