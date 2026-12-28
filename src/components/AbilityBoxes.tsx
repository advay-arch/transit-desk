import { CATALOGUE, GROUPS } from '@/lib/ability-catalogue';

/** The permission ticks, in plain sentences, grouped in the order a trip moves. `base` marks the ones that differ from it. */
export function AbilityBoxes({ checked, base }: { checked: Record<string, boolean>; base?: Record<string, boolean> }) {
  return <div className="abilities">{GROUPS.map((g) => { const rows = Object.entries(CATALOGUE).filter(([, [grp]]) => grp === g); if (!rows.length) return null;
    return <fieldset key={g} className="checklist"><legend>{g}</legend><div className="checks">{rows.map(([k, [, label]]) =>
      <label key={k} className="chk"><input type="checkbox" name="ab" value={k} defaultChecked={!!checked[k]} />{label}{base && !!checked[k] !== !!base[k] && <em className="diff"> {checked[k] ? 'extra for this person' : 'taken away for this person'}</em>}</label>)}</div></fieldset>; })}</div>;
}
