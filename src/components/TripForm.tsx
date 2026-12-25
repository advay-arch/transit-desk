'use client';
import { useActionState, useEffect, useState } from 'react';
import type { FormState } from '@/lib/server';

interface Opt { id: string; name: string; extra?: string }
export interface TripFormProps {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  initial: Record<string, any>; editId?: string;
  options: { clients: Opt[]; vehicles: Opt[]; routes: (Opt & { origin: string; destination: string })[]; places: Opt[]; drivers: Opt[] };
  clientRules: Record<string, { mandatory: string[]; charges: Record<string, string> }>;
  labels: { mandatory: Record<string, string>; charges: Record<string, string> };
  canMissing: boolean;
}

/** Guided requisition. Groups mirror the paper LR; conditional fields follow the chosen client's switches; values survive an error. */
export function TripForm({ action, initial, editId, options, clientRules, labels, canMissing }: TripFormProps) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const [ver, setVer] = useState(0);
  const v: Record<string, any> = state && !state.ok && state.values ? state.values : initial;
  const [clientId, setClientId] = useState<string>(v.client_id ?? '');
  const [routeId, setRouteId] = useState<string>(v.route_id ?? '');
  const [missing, setMissing] = useState(false);
  useEffect(() => { if (state && !state.ok && state.values) { setVer((x) => x + 1); setClientId(state.values.client_id ?? ''); setRouteId(state.values.route_id ?? ''); } }, [state]);
  const err = (k: string) => state?.errors?.[k] ? <span className="err" role="alert" id={`e-${k}`}>{state.errors[k]}</span> : null;
  const d = (k: string) => v[k] ?? '';
  const rules = clientRules[clientId];
  const route = options.routes.find((r) => r.id === routeId);
  const field = (k: string, label: string, props: any = {}) => (<label className="f">{label}<input name={k} defaultValue={d(k)} aria-invalid={!!state?.errors?.[k]} aria-describedby={state?.errors?.[k] ? `e-${k}` : undefined} {...props} />{err(k)}</label>);
  const select = (k: string, label: string, items: Opt[], extra: any = {}) => (<label className="f">{label}<select name={k} defaultValue={d(k)} aria-invalid={!!state?.errors?.[k]} {...extra}><option value="">Select…</option>{items.map((o) => <option key={o.id} value={o.id}>{o.name}{o.extra ? ` — ${o.extra}` : ''}</option>)}</select>{err(k)}</label>);
  return (
    <form action={formAction} aria-busy={pending} key={ver}>
      {editId && <input type="hidden" name="_id" value={editId} />}
      {state?.message && !state.ok && <div className="err" role="alert">{state.message}</div>}
      <fieldset className="card"><legend>1 · Client and route</legend>
        <div className="grid2">
          <label className="f">Client<select name="client_id" value={clientId} onChange={(e) => setClientId(e.target.value)} aria-invalid={!!state?.errors?.client_id}><option value="">Select…</option>{options.clients.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>{err('client_id')}</label>
          <label className="f">Route<select name="route_id" value={routeId} onChange={(e) => setRouteId(e.target.value)} aria-invalid={!!state?.errors?.route_id}><option value="">Select…</option>{options.routes.map((o) => <option key={o.id} value={o.id}>{o.name} ({o.origin} → {o.destination})</option>)}</select>{err('route_id')}</label>
          {select('origin_place_id', 'Origin', options.places)}{select('destination_place_id', 'Destination', options.places)}
        </div>
        {route && <p className="muted">Route {route.name} runs {route.origin} → {route.destination}. Origin and destination must match it.</p>}
      </fieldset>
      <fieldset className="card"><legend>2 · Vehicle and driver</legend>
        <div className="grid2">{select('vehicle_id', 'Vehicle', options.vehicles)}{select('driver_id', rules?.mandatory.includes('driver') ? 'Driver (required for this client)' : 'Driver', options.drivers)}</div>
      </fieldset>
      <fieldset className="card"><legend>3 · Consignment</legend>
        <div className="grid2">
          {field('hard_lr_ref', 'Hard-copy LR reference', { required: true, maxLength: 40 })}{field('trip_date', 'Trip date', { type: 'date', required: true })}
          {field('consignee', 'Consignee', { required: true, maxLength: 200 })}{field('tonnes', 'Tonnes', { inputMode: 'decimal', required: true })}
          <label className="f">Goods category<select name="category" defaultValue={d('category')}><option value="">Not set</option><option value="cement">Cement</option><option value="non_cement">Non-cement</option></select>{err('category')}</label>
        </div>
        <h4>Goods (up to 5 lines)</h4>
        {[0, 1, 2, 3, 4].map((i) => (<div className="goods" key={i}>
          <label className="f">Description<input name={`goods.${i}.description`} defaultValue={d(`goods.${i}.description`)} />{err(`goods.${i}.description`)}</label>
          <label className="f">Packages<input name={`goods.${i}.packages`} defaultValue={d(`goods.${i}.packages`)} /></label>
          <label className="f">Gross kg<input name={`goods.${i}.gross_kg`} inputMode="decimal" defaultValue={d(`goods.${i}.gross_kg`)} />{err(`goods.${i}.gross_kg`)}</label>
          <label className="f">Net kg<input name={`goods.${i}.net_kg`} inputMode="decimal" defaultValue={d(`goods.${i}.net_kg`)} />{err(`goods.${i}.net_kg`)}</label>
        </div>))}{err('goods')}
      </fieldset>
      {rules && rules.mandatory.filter((m) => m !== 'driver').length > 0 && <fieldset className="card"><legend>4 · Required by this client</legend>
        <div className="grid2">{rules.mandatory.filter((m) => m !== 'driver').map((m) => <label className="f" key={m}>{labels.mandatory[m]}<input name={`extra.${m}`} defaultValue={d(`extra.${m}`)} type={m.endsWith('_date') ? 'date' : 'text'} aria-invalid={!!state?.errors?.[`extra.${m}`]} />{err(`extra.${m}`)}</label>)}</div></fieldset>}
      <fieldset className="card"><legend>5 · Charges and vendor cost</legend>
        <p className="muted">Only charges this client allows can be added. “Record only” charges are kept but never billed.</p>
        <div className="grid2">{Object.entries(rules?.charges ?? {}).filter(([, r]) => r !== 'no').map(([k, r]) => <label className="f" key={k}>{labels.charges[k]} ₹ <small>({r === 'add_to_revenue' ? 'billed' : 'record only'})</small><input name={`charges.${k}`} inputMode="decimal" defaultValue={d(`charges.${k}`)} />{err(`charges.${k}`)}</label>)}
          {field('manual_vendor_cost', 'Manual vendor cost ₹ (only for clients on manual cost)', { inputMode: 'decimal' })}</div>
        {clientId && Object.values(rules?.charges ?? {}).every((r) => r === 'no') && <p className="muted">This client has no billable charges enabled.</p>}
      </fieldset>
      {canMissing && <fieldset className="card"><legend>Missing trip</legend>
        <label><input type="checkbox" checked={missing} onChange={(e) => setMissing(e.target.checked)} /> The truck has already left: raise as a missing trip (Operations Head, then Finance)</label>
        {missing && <label className="f">Reason<textarea name="missing_reason" rows={2} defaultValue={d('missing_reason')} />{err('missing_reason')}</label>}</fieldset>}
      <div className="actions">
        {!missing && <button type="submit" name="_intent" value="draft" className="secondary" disabled={pending}>Save draft</button>}
        {!missing && <button type="submit" name="_intent" value="submit" disabled={pending}>Save and submit requisition</button>}
        {missing && <button type="submit" name="_intent" value="missing" disabled={pending}>Submit missing trip</button>}
      </div>
    </form>
  );
}
