import type { MasterDef } from './masters/registry';

export function formToRaw(def: MasterDef, fd: FormData): Record<string, any> {
  const raw: Record<string, any> = {};
  for (const f of def.fields) {
    if (f.hidden) continue;
    if (f.type === 'group') { raw[f.key] = Object.fromEntries(f.group!.map((s) => [s.key, f.groupKind === 'bool' ? fd.has(`${f.key}.${s.key}`) : fd.get(`${f.key}.${s.key}`) ?? 'no'])); }
    else if (f.type === 'bool') raw[f.key] = fd.has(f.key) ? 'true' : 'false';
    else if (f.type === 'idlist') raw[f.key] = fd.getAll(f.key).map(String);
    else raw[f.key] = String(fd.get(f.key) ?? '');
  }
  return raw;
}
