'use client';
import { useState } from 'react';
import { STATES, CITIES } from '@/lib/masters/standard-lists';

/** State dropdown plus a City box that suggests the cities of that state (a city not on the list can still be typed). */
export function StateCity({ cityName = 'location', stateName = 'state' }: { cityName?: string; stateName?: string }) {
  const [st, setSt] = useState('');
  return (<>
    <select name={stateName} aria-label="State" value={st} onChange={(e) => setSt(e.target.value)}><option value="">State…</option>{STATES.map((s) => <option key={s} value={s}>{s}</option>)}</select>
    <input name={cityName} list="statecity-l" placeholder="City" aria-label="City" autoComplete="off" /><datalist id="statecity-l">{(CITIES[st] ?? []).map((c) => <option key={c} value={c} />)}</datalist>
  </>);
}
