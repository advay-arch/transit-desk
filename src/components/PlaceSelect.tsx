'use client';
import { useState } from 'react';
import { STATES } from '@/lib/masters/standard-lists';

export interface PlaceOpt { id: string; name: string; state?: string | null; district?: string | null; kind?: string | null; client_id?: string | null; parent?: string | null }

/** One list of places grouped by state. The line under it shows the district and state of the pick; a client's own taluka appears only for that client. */
export function PlaceSelect({ name, label, options, defaultValue, clientId, disabled, error, required, na }: {
  name: string; label?: string; options: PlaceOpt[]; defaultValue?: string; clientId?: string | null; disabled?: boolean; error?: string; required?: boolean; na?: boolean;
}) {
  const usable = options.filter((o) => !o.client_id || o.client_id === clientId || o.id === defaultValue);
  const [value, setValue] = useState(defaultValue ?? '');
  const text = (o: PlaceOpt) => `${o.name}${o.kind === 'taluka' ? ' (taluka)' : ''}${o.district && o.district !== o.name ? `, ${o.district}` : ''}`;
  const groups = [...(STATES as readonly string[]), ''].map((s) => [s, usable.filter((o) => ((STATES as readonly string[]).includes(o.state ?? '') ? o.state === s : !s))] as const).filter(([, list]) => list.length);
  return (
    <div className="placesel">
      {label && <span className="lbl">{label}{required ? <span className="req"> *</span> : null}</span>}
      <select name={name} aria-label={label ?? 'Place'} value={value} disabled={disabled} aria-invalid={!!error} onChange={(e) => setValue(e.target.value)}>
        <option value="">{na ? 'NA (any place)' : 'Select…'}</option>
        {groups.map(([s, list]) => <optgroup key={s || 'other'} label={s || 'State not set'}>{list.map((o) => <option key={o.id} value={o.id}>{text(o)}</option>)}</optgroup>)}
      </select>
      
      {error && <span className="err" role="alert">{error}</span>}
    </div>
  );
}
