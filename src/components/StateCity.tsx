'use client';
import { useState } from 'react';
import { Must } from './Must';
import { STATES, CITIES } from '@/lib/masters/standard-lists';

/** One list of cities grouped by state; posts both the city and its state. */
export function StateCity({ cityName = 'location', stateName = 'state', must }: { cityName?: string; stateName?: string; must?: boolean }) {
  const [v, setV] = useState('');
  const [state, city] = v ? v.split('|') : ['', ''];
  return (<label className="f">{must ? <Must>City</Must> : 'City'}
    <select name="city" aria-label="City" value={v} onChange={(e) => setV(e.target.value)}><option value="">Select a city…</option>
      {STATES.filter((s) => CITIES[s]?.length).map((s) => <optgroup key={s} label={s}>{CITIES[s].map((c) => <option key={c} value={`${s}|${c}`}>{c}</option>)}</optgroup>)}</select>
    <input type="hidden" name={cityName} value={city} /><input type="hidden" name={stateName} value={state} />
  </label>);
}
