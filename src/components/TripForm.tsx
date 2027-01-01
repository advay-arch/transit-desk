'use client';
import { useActionState, useEffect, useRef, useState } from 'react';
import type { FormState } from '@/lib/server';

import { tripDateProblem } from '@/lib/time';
import { Must } from './Must';
import { PlaceSelect, type PlaceOpt } from './PlaceSelect';
import { ChargeFields } from './ChargeFields';
import { LR_REQUIRED as LR, LR_GATE_BOX } from '@/lib/masters/registry';
interface Opt { id: string; name: string; extra?: string; fixed?: boolean; driver?: string | null; out?: string | null; address?: string | null; gstin?: string | null }
export interface Address { client_id: string; origin_place_id: string | null; destination_place_id: string | null; origin_address: string | null; destination_address: string | null; origin_gstin: string | null; destination_gstin: string | null }
export interface TripFormProps {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  initial: Record<string, any>; editId?: string;
  options: { clients: Opt[]; vehicles: Opt[]; places: PlaceOpt[]; drivers: Opt[]; addresses: Address[] };
  clientRules: Record<string, { mandatory: string[]; adhoc?: boolean; costByManager?: boolean; category?: string | null }>;
  labels: { mandatory: Record<string, string>; charges: Record<string, string> };
  canMissing: boolean; managers: { id: string; name: string }[];
  today?: string; savedDate?: string; savedMissing?: boolean;
}

/** Guided requisition. Groups mirror the paper LR; conditional fields follow the chosen client's switches; values survive an error. */
export function TripForm({ action, initial, editId, options, clientRules, labels, canMissing, managers, today, savedDate, savedMissing }: TripFormProps) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const [ver, setVer] = useState(0);
  const [stray, setStray] = useState<string[]>([]); // problems whose box is not on this form: shown at the top, never dropped
  const formRef = useRef<HTMLFormElement>(null);
  const v: Record<string, any> = state && !state.ok && state.values ? state.values : initial;
  const [clientId, setClientId] = useState<string>(v.client_id ?? '');
  const [missing, setMissing] = useState(false);
  const [when, setWhen] = useState({ date: String(v.trip_date ?? ''), in: String(v['extra.gate_in'] ?? ''), out: String(v['extra.gate_out'] ?? '') });
  const used = (x: Record<string, any>) => [1, 2, 3, 4].reduce((n, i) => (['description', 'packages', 'gross_kg', 'net_kg'].some((k) => x[`goods.${i}.${k}`]) ? i + 1 : n), 1);
  const [lines, setLines] = useState(() => used(v));
  const [vehId, setVehId] = useState<string>(v.vehicle_id ?? ''); const [rev, setRev] = useState<string>(v.manual_revenue ?? ''); const [cost, setCost] = useState<string>(v.manual_vendor_cost ?? '');
  useEffect(() => { if (state && !state.ok && state.values) { setVer((x) => x + 1); setClientId(state.values.client_id ?? ''); setVehId(state.values.vehicle_id ?? ''); setRev(state.values.manual_revenue ?? ''); setCost(state.values.manual_vendor_cost ?? ''); setLines((n) => Math.max(n, used(state.values!))); } }, [state]);
  useEffect(() => { setStray(Object.entries(state?.errors ?? {}).filter(([k]) => k !== 'goods' && !formRef.current?.elements.namedItem(k)).map(([, m]) => m)); }, [state]);
  const [from, setFrom] = useState<string>(v.origin_place_id ?? ''); const [to, setTo] = useState<string>(v.destination_place_id ?? ''); const [drv, setDrv] = useState<string>(v.driver_id ?? '');
  useEffect(() => { if (state && !state.ok && state.values) { setFrom(state.values.origin_place_id ?? ''); setTo(state.values.destination_place_id ?? ''); setDrv(state.values.driver_id ?? ''); } }, [state]);
  // choosing a vehicle brings its driver; the box stays editable for a last-minute change
  const pickVehicle = (id: string) => { setVehId(id); setDrv(options.vehicles.find((o) => o.id === id)?.driver ?? ''); };
  // a choice made before the page finished loading is already in the box; pick it up so the dependent fields appear
  useEffect(() => {
    const at = (n: string) => (formRef.current?.elements.namedItem(n) as HTMLInputElement | null)?.value;
    setWhen({ date: at('trip_date') ?? '', in: at('extra.gate_in') ?? '', out: at('extra.gate_out') ?? '' });
    for (const [n, set] of [['client_id', setClientId], ['vehicle_id', setVehId], ['manual_revenue', setRev], ['manual_vendor_cost', setCost], ['origin_place_id', setFrom], ['destination_place_id', setTo], ['driver_id', setDrv]] as const) { const x = at(n); if (x) set(x); }
  }, []);
  const err = (k: string) => state?.errors?.[k] ? <span className="err" role="alert" id={`e-${k}`}>{state.errors[k]}</span> : null;
  const d = (k: string) => v[k] ?? '';
  const rules = clientRules[clientId];
  // removing a line moves the ones below it up, so what is left has no gap; the events let the draft memory see the change
  const removeLine = (i: number) => {
    const box = (n: number, k: string) => formRef.current?.elements.namedItem(`goods.${n}.${k}`) as HTMLInputElement;
    for (let n = i; n < lines; n++) for (const k of ['description', 'packages', 'gross_kg', 'net_kg']) {
      const e = box(n, k); e.value = n + 1 < lines ? box(n + 1, k).value : '';
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setLines(lines - 1);
  };
  const goodsLine = (i: number) => (<div className="goods" key={i} hidden={i >= lines}>
          <label className="f">Description<input name={`goods.${i}.description`} defaultValue={d(`goods.${i}.description`)} />{err(`goods.${i}.description`)}</label>
          <label className="f">Packages<input name={`goods.${i}.packages`} defaultValue={d(`goods.${i}.packages`)} /></label>
          <label className="f">Gross kg<input name={`goods.${i}.gross_kg`} inputMode="decimal" defaultValue={d(`goods.${i}.gross_kg`)} />{err(`goods.${i}.gross_kg`)}</label>
          <label className="f">Net kg<input name={`goods.${i}.net_kg`} inputMode="decimal" defaultValue={d(`goods.${i}.net_kg`)} />{err(`goods.${i}.net_kg`)}</label>
          {lines > 1 && <button type="button" className="secondary sm" aria-label={`Remove goods line ${i + 1}`} onClick={() => removeLine(i)}>Remove</button>}
        </div>);
  const late = today ? tripDateProblem(when.date, today, missing || !!savedMissing, savedDate) : '';
  const gate = when.in && when.out && when.out < when.in ? 'Gate-out cannot be before gate-in' : '';
  const live = (k: string, msg: string) => msg ? <span className="err" role="alert">{msg}</span> : err(k);
  const veh = options.vehicles.find((o) => o.id === vehId);
  const rN = Number(rev), cN = Number(cost);
  const margin = rules?.adhoc && !veh?.fixed && rN > 0 && cost !== '' && cN >= 0 ? (rN > cN ? <p className="ok-inline" role="status">Margin ₹{(rN - cN).toFixed(2)} ({((rN - cN) * 100 / rN).toFixed(1)}%)</p> : <p className="blocker" role="status">Revenue is not higher than the vendor cost. This goes to the Administrator for approval.</p>) : null;
  // compulsory to submit: always these, plus the driver and extras this client asks for, plus money the trip cannot be priced without
  const must = (k: string) => ['client_id', 'vehicle_id', 'trip_date', 'transit_days', 'consignee', 'tonnes', 'manual_revenue', 'manual_vendor_cost', 'missing_reason'].includes(k) || (k === 'driver_id' && !!rules?.mandatory.includes('driver'));
  const mark = (on: boolean, label: React.ReactNode) => (on ? <Must>{label}</Must> : label);
  const field = (k: string, label: string, props: any = {}) => (<label className="f">{mark(must(k), label)}<input name={k} defaultValue={d(k)} aria-invalid={!!state?.errors?.[k]} aria-describedby={state?.errors?.[k] ? `e-${k}` : undefined} {...props} />{err(k)}</label>);
  const select = (k: string, label: string, items: Opt[], extra: any = {}) => (<label className="f">{mark(must(k), label)}<select name={k} defaultValue={d(k)} aria-invalid={!!state?.errors?.[k]} {...extra}><option value="">Select…</option>{items.map((o) => <option key={o.id} value={o.id}>{o.name}{o.extra ? ` — ${o.extra}` : ''}</option>)}</select>{err(k)}</label>);
  const extraField = (m: string) => <label className="f" key={m}>{mark(LR.includes(m) || !!rules?.mandatory.includes(m), labels.mandatory[m])}<input name={`extra.${m}`} defaultValue={d(`extra.${m}`)} type={m.startsWith('gate_') ? 'datetime-local' : m.endsWith('_date') ? 'date' : 'text'} aria-required={LR.includes(m) || undefined} aria-invalid={!!state?.errors?.[`extra.${m}`] || (m === 'gate_out' && !!gate)} />{m === 'gate_out' ? live(`extra.${m}`, gate) : err(`extra.${m}`)}</label>;
  const PICKED = ['driver', 'consignor_address', 'consignee_address', 'consignor_gstin', 'consignee_gstin'];
  const clientExtras = (rules?.mandatory ?? []).filter((m) => !PICKED.includes(m) && !LR_GATE_BOX.includes(m));
  const lrKeys = Object.keys(labels.mandatory).filter((m) => !PICKED.includes(m) && !LR_GATE_BOX.includes(m) && !clientExtras.includes(m));
  /** An address or GSTIN saved for this client: its rate rows for the chosen place, else (consignor) the client's own. Typed by hand when neither has it. */
  const client = options.clients.find((c) => c.id === clientId);
  const party = (name: string, label: string, side: 'origin' | 'destination', what: 'address' | 'gstin', place: string, on: boolean) => {
    const own = side === 'origin' ? client?.[what] : null;
    let list = [...new Set(options.addresses.filter((a) => a.client_id === clientId && (!a[`${side}_place_id`] || a[`${side}_place_id`] === place)).map((a) => a[`${side}_${what}`]).filter(Boolean))] as string[];
    if (!list.length && own) list = [own];
    if (list.length && d(name) && !list.includes(d(name))) list.push(d(name)); // keep a typed value when there is a list; with no list it stays an editable box
    return <label className="f">{mark(on, label)}{list.length ? <select key={`${clientId}-${place}`} name={name} defaultValue={d(name) || (list.length === 1 ? list[0] : '')} aria-invalid={!!state?.errors?.[name]}><option value="">Select…</option>{list.map((x) => <option key={x} value={x}>{x}</option>)}</select>
      : <input name={name} defaultValue={d(name)} maxLength={what === 'gstin' ? 15 : 200} aria-invalid={!!state?.errors?.[name]} />}{!list.length && clientId && <small className="help">Not saved for this client; type it here.</small>}{err(name)}</label>;
  };
  const wants = (k: string) => !!rules?.mandatory.includes(k);
  return (
    <form ref={formRef} action={formAction} aria-busy={pending} key={ver} onChange={(e) => { const t = e.target as unknown as HTMLSelectElement; const key = ({ trip_date: 'date', 'extra.gate_in': 'in', 'extra.gate_out': 'out' } as Record<string, string>)[t.name]; if (key) setWhen((w) => ({ ...w, [key]: t.value }));
      const line = /^goods\.(\d)\./.exec(t.name); if (line && t.value) setLines((n) => Math.max(n, Number(line[1]) + 1)); // a restored draft shows its lines
      if (t.name === 'origin_place_id') setFrom(t.value); if (t.name === 'destination_place_id') setTo(t.value); }}>
      {editId && <input type="hidden" name="_id" value={editId} />}
      {state?.message && !state.ok && <div className="err" role="alert">{state.message}{stray.length > 0 && <ul>{stray.map((m) => <li key={m}>{m}</li>)}</ul>}</div>}
      <fieldset className="card"><legend>Client, from and to</legend>
        <div className="grid2">
          <label className="f"><Must>Client</Must><select name="client_id" value={clientId} onChange={(e) => setClientId(e.target.value)} aria-invalid={!!state?.errors?.client_id}><option value="">Select…</option>{options.clients.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>{err('client_id')}</label>
          <PlaceSelect key={`o${ver}`} name="origin_place_id" label="Origin" required options={options.places} defaultValue={d('origin_place_id')} clientId={clientId} error={state?.errors?.origin_place_id} />
          <PlaceSelect key={`d${ver}`} name="destination_place_id" label="Destination" required options={options.places} defaultValue={d('destination_place_id')} clientId={clientId} error={state?.errors?.destination_place_id} />
        </div>
      </fieldset>
      <fieldset className="card"><legend>Vehicle and driver</legend>
        <div className="grid2">{select('vehicle_id', 'Vehicle', options.vehicles.map((o) => ({ ...o, extra: `${o.extra ?? ''}${o.extra ? ' · ' : ''}${o.fixed ? 'fixed' : 'ad hoc'}` })), { onChange: (e: any) => pickVehicle(e.target.value) })}{select('driver_id', rules?.mandatory.includes('driver') ? 'Driver (required for this client)' : 'Driver', options.drivers, { defaultValue: undefined, value: drv, onChange: (e: any) => setDrv(e.target.value) })}
          {veh?.out && <label className="f"><Must>Still out on {veh.out}: why can it take this trip?</Must><input name="vehicle_busy_reason" maxLength={300} defaultValue={d('vehicle_busy_reason')} aria-invalid={!!state?.errors?.vehicle_busy_reason} /><small className="help">No delivery is recorded there yet. Your approver sees this reason.</small>{err('vehicle_busy_reason')}</label>}</div>
      </fieldset>
      <fieldset className="card"><legend>Consignment</legend>
        <div className="grid2">
          {field('hard_lr_ref', 'Hard-copy LR reference (if there is one)', { maxLength: 40 })}<label className="f"><Must>Trip date</Must><input type="date" name="trip_date" defaultValue={d('trip_date')} required aria-invalid={!!state?.errors?.trip_date || !!late} />{live('trip_date', late)}</label>
          {field('transit_days', 'Delivery days (TAT)', { inputMode: 'numeric', 'aria-required': true, maxLength: 2 })}
          {party('extra.consignor_address', 'Consignor (pickup address)', 'origin', 'address', from, wants('consignor_address'))}{party('extra.consignor_gstin', 'Consignor GSTIN', 'origin', 'gstin', from, wants('consignor_gstin'))}
          {party('consignee', 'Consignee (delivery address)', 'destination', 'address', to, true)}{party('extra.consignee_gstin', 'Consignee GSTIN', 'destination', 'gstin', to, wants('consignee_gstin'))}
          {field('tonnes', 'Tonnes', { inputMode: 'decimal', required: true })}
          <label className="f">Goods category (from the client)<select key={clientId} name="category" defaultValue={rules?.category ?? d('category')}><option value="">Not set</option><option value="cement">Cement</option><option value="non_cement">Non-cement</option></select>{err('category')}</label>
        </div>
        <h4>Goods</h4>
        {goodsLine(0)}
        {[1, 2, 3, 4].map(goodsLine)}
        {lines < 5 && <button type="button" className="secondary sm" onClick={() => setLines(lines + 1)}>Add goods line</button>}{err('goods')}
      </fieldset>
      {clientExtras.length > 0 && <fieldset className="card"><legend>Required by this client</legend>
        <div className="grid2">{clientExtras.map(extraField)}</div></fieldset>}
      <fieldset className="card"><legend>Container and gate (gate times are needed to submit)</legend><div className="grid2">{LR_GATE_BOX.map(extraField)}</div></fieldset>
      {rules && lrKeys.length > 0 && <fieldset className="card"><legend>Details printed on the LR</legend>
        <div className="grid2">{lrKeys.map(extraField)}</div></fieldset>}
      {rules?.costByManager ? <fieldset className="card"><legend>Charges and vendor cost</legend>
        <p className="muted">Non-cement: the Operations Manager enters the vendor cost and charges when approving.</p>
        {rules.adhoc && field('manual_revenue', 'Client revenue ₹ (this client is on the ad hoc rate)', { inputMode: 'decimal' })}</fieldset> : <fieldset className="card"><legend>Charges and vendor cost</legend>
        <div className="grid2"><ChargeFields key={`${clientId}:${ver}`} charges={Object.entries(labels.charges)} values={v} errors={state?.errors} />
          {rules?.adhoc && field('manual_revenue', 'Client revenue ₹ (this client is on the ad hoc rate)', { inputMode: 'decimal', onChange: (e: any) => setRev(e.target.value) })}
          {!veh?.fixed && field('manual_vendor_cost', 'Vendor cost ₹ (ad hoc vehicle: you key this in)', { inputMode: 'decimal', onChange: (e: any) => setCost(e.target.value) })}</div>
        {margin}
      </fieldset>}
      {canMissing && <fieldset className="card"><legend>Missing trip</legend>
        <label><input type="checkbox" checked={missing} onChange={(e) => setMissing(e.target.checked)} /> The truck has already left: raise as a missing trip (Operations Head, then Finance)</label>
        {missing && <label className="f"><Must>Reason</Must><textarea name="missing_reason" rows={2} defaultValue={d('missing_reason')} />{err('missing_reason')}</label>}</fieldset>}
      {managers.length > 1 && !missing && !savedMissing && <fieldset className="card"><legend>Who reviews it</legend>{select('manager_id', 'Reporting manager (needed to submit)', managers)}</fieldset>}
      <div className="actions">
        {!missing && <button type="submit" name="_intent" value="draft" className="secondary" disabled={pending}>Save draft</button>}
        {!missing && <button type="submit" name="_intent" value="submit" disabled={pending}>Save and submit requisition</button>}
        {missing && <button type="submit" name="_intent" value="missing" disabled={pending}>Submit missing trip</button>}
      </div>
    </form>
  );
}
