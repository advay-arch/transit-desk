'use client';
import { useActionState, useEffect, useMemo, useState } from 'react';
import { COLUMNS, MATRIX, rowKeys, type Col, type MatrixRow } from '@/lib/access-matrix';
import type { Ability, Role } from '@/lib/access';
import type { FormState } from '@/lib/server';

export interface Subject { id: string; name: string; role?: Role; note?: string; on: Ability[]; builtin?: Ability[] }
type Props = {
  mode: 'people' | 'roles';
  subjects: Subject[];
  roles: { role: Role; label: string; on: Ability[] }[];
  action: (s: FormState, fd: FormData) => Promise<FormState>;
};

const SEP = ' ';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One row per person (or job type) per function. A click changes that cell, or the same cell for everyone ticked. Nothing is saved until Save. */
export function AccessGrid({ mode, subjects, roles, action }: Props) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const [roleChanges, setRoleChanges] = useState<Record<string, Role>>({});
  const [area, setArea] = useState(MATRIX[0].area);
  const [q, setQ] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [bulkRole, setBulkRole] = useState('');
  const [bulkCol, setBulkCol] = useState<Col>('view');
  const [state, submit, pending] = useActionState(action, undefined);
  useEffect(() => { if (state?.ok) { setChanges({}); setRoleChanges({}); } }, [state]);

  const functions: MatrixRow[] = useMemo(() => MATRIX.filter((g) => area === 'all' || g.area === area).flatMap((g) => g.rows), [area]);
  const shown = subjects.filter((s) => (!q || s.name.toLowerCase().includes(q.trim().toLowerCase())) && (!roleFilter || s.role === roleFilter));
  const roleLabel = (r?: Role) => roles.find((x) => x.role === r)?.label ?? '';
  const dirty = Object.keys(changes).length + Object.keys(roleChanges).length;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const saved = (s: Subject, k: Ability) => s.on.includes(k);
  const value = (s: Subject, k: Ability) => changes[s.id + SEP + k] ?? saved(s, k);

  /** Set keys for several subjects; a value equal to what is already saved is not a change. */
  const put = (targets: Subject[], keys: Ability[], to: (s: Subject, k: Ability) => boolean) => setChanges((old) => {
    const next = { ...old };
    for (const s of targets) for (const k of keys) { const v = to(s, k); if (v === saved(s, k)) delete next[s.id + SEP + k]; else next[s.id + SEP + k] = v; }
    return next;
  });
  const ticked = subjects.filter((s) => picked.has(s.id));
  const hidden = ticked.filter((s) => !shown.includes(s)).length;
  const toggle = (s: Subject, k: Ability) => { const v = !value(s, k); put(picked.has(s.id) ? ticked : [s], [k], () => v); };
  const bulkAll = (v: boolean) => put(ticked, functions.flatMap((r) => (r[bulkCol] ? [r[bulkCol]!] : [])), () => v);
  const reset = () => put(ticked, MATRIX.flatMap((g) => g.rows.flatMap(rowKeys)), (s, k) => (mode === 'roles' ? s.builtin! : roles.find((r) => r.role === (roleChanges[s.id] ?? s.role))!.on).includes(k));
  const applyRole = () => {
    if (!bulkRole) return;
    setRoleChanges((old) => {
      const next = { ...old };
      for (const s of ticked) if (s.role === bulkRole) delete next[s.id]; else next[s.id] = bulkRole as Role;
      return next;
    });
  };
  const pick = (ids: string[], on: boolean) => setPicked((old) => { const next = new Set(old); for (const id of ids) if (on) next.add(id); else next.delete(id); return next; });

  const payload = () => {
    const by = new Map<string, { set: Record<string, boolean>; role?: Role }>();
    const at = (id: string) => by.get(id) ?? by.set(id, { set: {} }).get(id)!;
    for (const [key, v] of Object.entries(changes)) { const [id, k] = key.split(SEP); at(id).set[k] = v; }
    for (const [id, r] of Object.entries(roleChanges)) at(id).role = r;
    const list = [...by].map(([id, c]) => ({ id, ...c }));
    return JSON.stringify(mode === 'people' ? { people: list } : { roles: list.map((c) => ({ role: c.id, set: c.set })) });
  };
  const touched = new Set([...Object.keys(changes).map((k) => k.split(SEP)[0]), ...Object.keys(roleChanges)]).size;
  const noun = mode === 'people' ? 'person' : 'job type';
  const nouns = mode === 'people' ? 'people' : 'job types';

  const Cell = ({ s, k, what, label }: { s: Subject; k?: Ability; what: string; label?: string }) => {
    if (!k) return <span className="acl-na" aria-label={`${what}: not available`}>–</span>;
    const v = value(s, k); const changed = (s.id + SEP + k) in changes;
    return <button type="button" className={`acl-sw ${v ? 'on' : ''} ${changed ? 'changed' : ''} ${label ? 'named' : ''}`} aria-pressed={v}
      aria-label={`${what} for ${s.name}${changed ? ', changed and not yet saved' : ''}`} title={what} onClick={() => toggle(s, k)}>{label && <span>{label}</span>}<b>{v ? 'Y' : 'N'}</b></button>;
  };

  return (
    <div className="acl">
      <div className="acl-filters">
        <div className="seg" role="group" aria-label="Functions shown">
          {[...MATRIX.map((g) => g.area), 'all'].map((a) => <button key={a} type="button" aria-pressed={area === a} onClick={() => setArea(a)}>{a === 'all' ? 'All functions' : a}</button>)}
        </div>
        {mode === 'people' && <>
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name" aria-label="Search by name" />
          <select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} aria-label="Show job type"><option value="">All job types</option>{roles.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}</select>
        </>}
      </div>

      <div className={`acl-bulk ${ticked.length ? 'active' : ''}`} role="group" aria-label={`Change all ticked ${nouns}`}>
        {!ticked.length ? <p className="muted">Tick {nouns} in the Name column to change them together. One click in any ticked row then applies to all of them.</p> : <>
          <strong aria-live="polite">{plural(ticked.length, noun, nouns)} ticked{hidden > 0 && ` (${hidden} hidden by the filters)`}</strong>
          {mode === 'people' && <span className="acl-group"><select value={bulkRole} onChange={(e) => setBulkRole(e.target.value)} aria-label="Job type to give"><option value="">Change job type to…</option>{roles.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}</select>
            <button type="button" className="secondary sm" onClick={applyRole} disabled={!bulkRole}>Apply</button></span>}
          <span className="acl-group"><select value={bulkCol} onChange={(e) => setBulkCol(e.target.value as Col)} aria-label="Column to set">{COLUMNS.map(([c, l]) => <option key={c} value={c}>{l}</option>)}</select>
            <span>on every function shown:</span>
            <button type="button" className="secondary sm" onClick={() => bulkAll(true)}>All Y</button><button type="button" className="secondary sm" onClick={() => bulkAll(false)}>All N</button></span>
          <button type="button" className="ghost sm" onClick={reset}>{mode === 'people' ? 'Reset to job type' : 'Reset to built-in'}</button>
          <button type="button" className="ghost sm" onClick={() => setPicked(new Set())}>Clear ticks</button>
        </>}
      </div>

      <div className="acl-scroll" tabIndex={0} role="region" aria-label="Access grid">
        <table>
          <thead>
            <tr>
              <th rowSpan={2} className="acl-name"><label><input type="checkbox" aria-label={`Tick all ${nouns} shown`} checked={shown.length > 0 && shown.every((s) => picked.has(s.id))} onChange={(e) => pick(shown.map((s) => s.id), e.target.checked)} />{mode === 'people' ? 'Name' : 'Job type'}</label></th>
              {mode === 'people' && <th rowSpan={2}>Role</th>}
              <th rowSpan={2}>Function / Activity</th>
              <th colSpan={COLUMNS.length + 1} className="acl-action">Action</th>
            </tr>
            <tr>{COLUMNS.map(([c, l]) => <th key={c} className="acl-col">{l}</th>)}<th>Other</th></tr>
          </thead>
          {shown.map((s) => (
            <tbody key={s.id} className={picked.has(s.id) ? 'picked' : undefined}>
              {functions.map((r, i) => <tr key={r.label}>
                {i === 0 && <>
                  <th scope="rowgroup" rowSpan={functions.length} className="acl-name"><label><input type="checkbox" checked={picked.has(s.id)} onChange={(e) => pick([s.id], e.target.checked)} />{s.name}</label>{s.note && <small>{s.note}</small>}</th>
                  {mode === 'people' && <td rowSpan={functions.length} className="acl-role">{roleChanges[s.id] ? <><s>{roleLabel(s.role)}</s><span className="badge warn">{roleLabel(roleChanges[s.id])}</span></> : roleLabel(s.role)}</td>}
                </>}
                <td className="acl-fn">{r.label}</td>
                {COLUMNS.map(([c, l]) => <td key={c} className="acl-col"><Cell s={s} k={r[c]} what={`${l} ${r.label}`} /></td>)}
                <td className="acl-other">{r.other?.map(([k, l]) => <Cell key={k} s={s} k={k} what={`${l}, ${r.label}`} label={l} />)}</td>
              </tr>)}
            </tbody>
          ))}
          {!shown.length && <tbody><tr><td colSpan={mode === 'people' ? 9 : 8} className="muted">{subjects.length ? 'No one matches these filters.' : 'No active staff below Administrator yet. Add people under Employee.'}</td></tr></tbody>}
        </table>
      </div>

      <form action={submit} onSubmit={(e) => { (e.currentTarget.elements.namedItem('changes') as HTMLInputElement).value = payload(); }} className="acl-save" aria-busy={pending}>
        <input type="hidden" name="changes" />
        <div role="status" aria-live="polite">{state?.message && !pending && (state.ok ? !dirty : true) ? <span className={state.ok ? 'ok-inline' : 'err'}>{state.message}</span>
          : dirty ? <strong>Unsaved: {plural(Object.keys(changes).length, 'switch', 'switches')}{Object.keys(roleChanges).length > 0 && `, ${plural(Object.keys(roleChanges).length, 'job type change')}`} for {plural(touched, noun, nouns)}</strong>
          : <span className="muted">No unsaved changes. The Administrator always has every permission and is not listed.</span>}</div>
        {dirty > 0 && <><input name="reason" placeholder="Reason (optional)" aria-label="Reason for the change (optional)" maxLength={200} />
          <button type="button" className="secondary" onClick={() => { setChanges({}); setRoleChanges({}); }}>Discard</button></>}
        <button disabled={!dirty || pending}>{pending ? 'Saving…' : 'Save changes'}</button>
      </form>
    </div>
  );
}
