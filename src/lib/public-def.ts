import type { MasterDef } from './masters/registry';
/** Strips non-serialisable members (functions, RegExp) so a definition can be passed to client components. */
export function publicDef(def: MasterDef) {
  return { entity: def.entity, label: def.label, fields: def.fields.map(({ pattern: _p, patternMsg: _m, ...f }) => f) };
}
export type PublicDef = ReturnType<typeof publicDef>;
