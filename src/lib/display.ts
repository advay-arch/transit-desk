import type { Db } from './db';
import { MASTERS, masterDef, type Field, type MasterDef } from './masters/registry';
import { formatInr } from './money';
import { formatIst } from './time';

export async function refNames(db: Db, def: MasterDef, rows: Record<string, any>[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of def.fields) {
    if (f.type !== 'ref' || !f.refEntity) continue;
    const ids = [...new Set(rows.map((r) => r[f.key]).filter(Boolean))];
    if (!ids.length) continue;
    const t = masterDef(f.refEntity);
    const r = await db.query(`select id, ${t.nameField}::text as n from ${t.table} where id = any($1)`, [ids]);
    for (const x of r.rows) out[x.id] = x.n;
  }
  return out;
}
export async function refOptions(db: Db, def: MasterDef): Promise<Record<string, { id: string; name: string }[]>> {
  const out: Record<string, { id: string; name: string }[]> = {};
  for (const f of def.fields) {
    const ent = f.type === 'lookup' ? f.lookupEntity : f.type === 'ref' ? f.refEntity : undefined;
    if (!ent || out[ent]) continue;
    const t = masterDef(ent);
    out[ent] = (await db.query(`select id, ${t.nameField}::text as name from ${t.table} where status='active' order by 2 limit 500`)).rows;
  }
  return out;
}
export function cell(f: Field, row: Record<string, any>, names: Record<string, string>): string {
  const v = row[f.key];
  if (v === null || v === undefined || v === '') return '—';
  switch (f.type) {
    case 'ref': return names[v] ?? '(archived/unknown)';
    case 'money': return f.key.includes('per_km') || f.key.includes('discount') || f.key.includes('per_tonne') || f.key.includes('bonus') ? formatInr(v) : formatInr(v);
    case 'datetime': return formatIst(v);
    case 'bool': return v ? 'Yes' : 'No';
    case 'enum': return f.options!.find((o) => o.value === v)?.label ?? String(v);
    case 'pct': return `${v}%`;
    case 'group': return Object.entries(v).filter(([, x]) => x === true || (x !== 'no' && x !== false)).map(([k]) => k).join(', ') || '—';
    default: return String(v);
  }
}
export { MASTERS };
