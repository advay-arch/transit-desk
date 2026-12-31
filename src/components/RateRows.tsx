'use client';
import { useState } from 'react';
import { PlaceSelect, type PlaceOpt } from './PlaceSelect';

export const LANE_KEYS = ['origin_place_id', 'destination_place_id', 'customer_rate_per_tonne_paise', 'revenue_paise', 'origin_address', 'destination_address', 'origin_gstin', 'destination_gstin'];

/** Several origin → destination prices for one client in one go; each row is saved as its own rate line with the terms around it. */
export function RateRows({ options, clientId, initial, errors }: { options: PlaceOpt[]; clientId: string; initial: Record<string, string>[]; errors: Record<string, string> }) {
  const [rows, setRows] = useState(() => (initial.length ? initial : [{}]).map((v, i) => ({ id: i, v: v as Record<string, string> })));
  const price = (i: number, id: number, k: string, label: string, v?: string) => <label className="f">{label}<input name={`lane.${id}.${k}`} inputMode="decimal" defaultValue={v ?? ''} aria-invalid={!!errors[`lane.${i}.${k}`]} />{errors[`lane.${i}.${k}`] && <span className="err" role="alert">{errors[`lane.${i}.${k}`]}</span>}</label>;
  return <fieldset className="fsec"><legend>Origins, destinations and revenue</legend>
    {rows.map((r, i) => <div className="lanerow" key={r.id} role="group" aria-label={`Row ${i + 1}`}>
      <PlaceSelect name={`lane.${r.id}.origin_place_id`} label="Origin" na options={options} clientId={clientId} defaultValue={r.v.origin_place_id} error={errors[`lane.${i}.origin_place_id`]} />
      <PlaceSelect name={`lane.${r.id}.destination_place_id`} label="Destination" na options={options} clientId={clientId} defaultValue={r.v.destination_place_id} error={errors[`lane.${i}.destination_place_id`]} />
      <label className="f">Pickup address<input name={`lane.${r.id}.origin_address`} maxLength={200} defaultValue={r.v.origin_address ?? ''} /></label>
      <label className="f">Delivery address<input name={`lane.${r.id}.destination_address`} maxLength={200} defaultValue={r.v.destination_address ?? ''} /></label>
      <label className="f">Consignor GSTIN<input name={`lane.${r.id}.origin_gstin`} maxLength={15} defaultValue={r.v.origin_gstin ?? ''} />{errors[`lane.${i}.origin_gstin`] && <span className="err" role="alert">{errors[`lane.${i}.origin_gstin`]}</span>}</label>
      <label className="f">Consignee GSTIN<input name={`lane.${r.id}.destination_gstin`} maxLength={15} defaultValue={r.v.destination_gstin ?? ''} />{errors[`lane.${i}.destination_gstin`] && <span className="err" role="alert">{errors[`lane.${i}.destination_gstin`]}</span>}</label>
      {price(i, r.id, 'customer_rate_per_tonne_paise', 'Revenue per tonne (₹)', r.v.customer_rate_per_tonne_paise)}
      {price(i, r.id, 'revenue_paise', 'Revenue per trip (₹)', r.v.revenue_paise)}
      {rows.length > 1 && <button type="button" className="secondary sm" aria-label={`Remove row ${i + 1}`} onClick={() => setRows((x) => x.filter((y) => y.id !== r.id))}>Remove</button>}
    </div>)}
    <button type="button" className="secondary sm" onClick={() => setRows((x) => [...x, { id: x[x.length - 1].id + 1, v: {} }])}>Add another origin and destination</button>
  </fieldset>;
}
