'use client';
import { useState } from 'react';
import { STATES } from '@/lib/masters/standard-lists';

export interface PlaceOpt { id: string; name: string; state?: string | null; district?: string | null; kind?: string | null; client_id?: string | null }

/** State first, then the places in it. Picking a place shows its district and state; a client's own taluka appears only for that client. */
export function PlaceSelect({ name, label, options, defaultValue, clientId, disabled, error, required, na }: {
  name: string; label?: string; options: PlaceOpt[]; defaultValue?: string; clientId?: string | null; disabled?: boolean; error?: string; required?: boolean; na?: boolean;
}) {
  const usable = options.filter((o) => !o.client_id || o.client_id === clientId || o.id === defaultValue);
  const [value, setValue] = useState(defaultValue ?? '');
  const [stateSel, setStateSel] = useState(options.find((o) => o.id === defaultValue)?.state ?? '');
  const shown = stateSel ? usable.filter((o) => o.state === stateSel) : usable;
  const cur = usable.find((o) => o.id === value);
  const text = (o: PlaceOpt) => `${o.name}${o.kind === 'taluka' ? ' (taluka)' : ''}${o.district && o.district !== o.name ? `, ${o.district}` : ''}${stateSel ? '' : o.state ? `, ${o.state}` : ''}`;
  return (
    <div className="placesel">
      {label && <span className="lbl">{label}{required ? <span className="req"> *</span> : null}</span>}
      <div className="placesel-row">
        <select aria-label={`${label ?? 'Place'}: state`} value={stateSel} disabled={disabled} onChange={(e) => { setStateSel(e.target.value); if (cur && e.target.value && cur.state !== e.target.value) setValue(''); }}>
          <option value="">All states</option>{STATES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select name={name} aria-label={label ?? 'Place'} value={value} disabled={disabled} aria-invalid={!!error} onChange={(e) => { const o = usable.find((x) => x.id === e.target.value); setValue(e.target.value); if (o?.state) setStateSel(o.state); }}>
          <option value="">{na ? 'NA (any place)' : 'Select…'}</option>{shown.map((o) => <option key={o.id} value={o.id}>{text(o)}</option>)}
        </select>
      </div>
      {cur && <div className="help">{[cur.kind === 'taluka' ? 'Taluka' : cur.kind === 'district' ? 'District' : 'City', cur.district && cur.district !== cur.name ? `District ${cur.district}` : null, cur.state].filter(Boolean).join(' · ')}</div>}
      {error && <span className="err" role="alert">{error}</span>}
    </div>
  );
}
