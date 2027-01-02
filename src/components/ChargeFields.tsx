'use client';
import { useState } from 'react';

/** Additional charges: each is a cost. Ticking "Billable to client" asks how much of it the client pays. */
function ChargeFields({ charges, values, errors }: { charges: [key: string, label: string][]; values: Record<string, string | undefined>; errors?: Record<string, string> }) {
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(charges.map(([k]) => [k, !!values[`charges.claim.${k}`]])));
  const err = (n: string) => errors?.[n] ? <span className="err" role="alert">{errors[n]}</span> : null;
  return (<>{charges.map(([k, label]) => <div key={k}>
    <label className="f">{label} ₹<input name={`charges.${k}`} inputMode="decimal" defaultValue={values[`charges.${k}`] ?? ''} />{err(`charges.${k}`)}</label>
    <label className="chk"><input type="checkbox" checked={!!on[k]} onChange={(e) => setOn({ ...on, [k]: e.target.checked })} /> {label}: billable to the client <small>(leave unticked if the rate already covers it)</small></label>
    {on[k] && <label className="f">{label} claimable from client ₹<input name={`charges.claim.${k}`} inputMode="decimal" defaultValue={values[`charges.claim.${k}`] ?? ''} />{err(`charges.claim.${k}`)}</label>}
  </div>)}</>);
}

export interface PumpRate { id: string; name: string; location: string; ratePaise: number | null }

/** The Operations Manager's cost break-up, with the total freight paid and the advance that will go to Finance. */
export function CostFields({ freight, freightFixed, charges, values, litres, pumpId, pumps, pct, noAdvance, diesel: takesDiesel }: { /** false for non-cement business */ diesel: boolean; noAdvance: boolean; freight: string; freightFixed: boolean; charges: [string, string][]; values: Record<string, string>; litres: string; pumpId: string; pumps: PumpRate[]; pct: string | null }) {
  const [v, setV] = useState<Record<string, string>>({ vendor_cost: freight, diesel_litres: litres, pump_id: pumpId, ...values });
  const n = (k: string) => Number(v[k]) || 0;
  const rate = pumps.find((p) => p.id === v.pump_id)?.ratePaise ?? null;
  const diesel = rate === null ? 0 : (n('diesel_litres') * rate) / 100;
  const total = n('vendor_cost') + diesel + charges.reduce((s, [k]) => s + n(`charges.${k}`), 0);
  const inPct = n('vendor_cost') + diesel + n('charges.other');
  const advance = pct === null ? null : (inPct * Number(pct)) / 100 + total - inPct;
  const inr = (x: number) => `₹${x.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return (<div style={{ width: '100%' }} onInput={(e) => { const i = e.target as HTMLInputElement; if (i.name) setV((o) => ({ ...o, [i.name]: i.value })); }}>
    <label className="f">Freight cost ₹<input name="vendor_cost" inputMode="decimal" required readOnly={freightFixed} defaultValue={freight} />{freightFixed && <small>From the contract rate</small>}</label>
    <ChargeFields charges={charges} values={values} />
    {takesDiesel && <label className="f">Diesel in litres<input name="diesel_litres" inputMode="decimal" defaultValue={litres} placeholder="0.00" /></label>}
    {takesDiesel && n('diesel_litres') > 0 && <label className="f">Petrol pump<select name="pump_id" required defaultValue={pumpId} onChange={(e) => setV((o) => ({ ...o, pump_id: e.target.value }))}><option value="">Choose…</option>{pumps.map((p) => <option key={p.id} value={p.id}>{p.name}, {p.location}{p.ratePaise === null ? ' (no approved rate)' : ` (${inr(p.ratePaise / 100)}/L)`}</option>)}</select></label>}
    <label className="chk"><input type="checkbox" name="no_advance" value="1" defaultChecked={noAdvance} /> No advance for this trip <small>(nothing is released; Finance only confirms that none is needed)</small></label>
    <p role="status"><strong>Total freight paid: {inr(total)}</strong>{advance !== null && <><br />Advance payable: {inr(advance)} ({pct}% of freight{takesDiesel ? ', diesel' : ''} and other charges; the rest in full)</>}</p>
  </div>);
}
