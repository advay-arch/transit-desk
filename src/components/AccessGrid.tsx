'use client';
import { useActionState, useEffect, useState } from 'react';
import { PERMISSIONS } from '@/lib/access-matrix';
import type { Ability, Role } from '@/lib/access';
import type { FormState } from '@/lib/server';

export interface Person { id: string; name: string; role: Role; on: Ability[] }
type Props = {
  people: Person[];
  roles: { role: Role; label: string; on: Ability[] }[];
  action: (s: FormState, fd: FormData) => Promise<FormState>;
};

const SEP = ' ';
const AREAS = [...new Set(PERMISSIONS.map((p) => p.area))];
const ALL = PERMISSIONS.map((p) => p.key);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One column per person, one row per real permission, one Y/N switch per cell. Nothing is saved until Save. */
export function AccessGrid({ people, roles, action }: Props) {
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const [roleChanges, setRoleChanges] = useState<Record<string, Role>>({});
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [qPerson, setQPerson] = useState('');
  const [qPerm, setQPerm] = useState('');
  const [state, submit, pending] = useActionState(action, undefined);
  useEffect(() => { if (state?.ok) { setChanges({}); setRoleChanges({}); } }, [state]);

  const shownPeople = people.filter((p) => !qPerson || p.name.toLowerCase().includes(qPerson.trim().toLowerCase()));
  const needle = qPerm.trim().toLowerCase();
  const rows = PERMISSIONS.filter((p) => !needle || `${p.fn} ${p.action}`.toLowerCase().includes(needle));
  const preset = (r: Role) => roles.find((x) => x.role === r)?.on ?? [];
  const roleLabel = (r: Role) => roles.find((x) => x.role === r)?.label ?? r;
  const saved = (p: Person, k: Ability) => p.on.includes(k);
  const value = (p: Person, k: Ability) => changes[p.id + SEP + k] ?? saved(p, k);
  const dirty = Object.keys(changes).length + Object.keys(roleChanges).length;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  /** A value equal to what is already saved is not a change. */
  const put = (targets: Person[], keys: Ability[], to: (p: Person, k: Ability) => boolean) => setChanges((old) => {
    const next = { ...old };
    for (const p of targets) for (const k of keys) { const v = to(p, k); if (v === saved(p, k)) delete next[p.id + SEP + k]; else next[p.id + SEP + k] = v; }
    return next;
  });
  const setRow = (k: Ability, v: boolean) => put(shownPeople, [k], () => v);
  const changeRole = (p: Person, r: Role) => {
    setRoleChanges((old) => { const n = { ...old }; if (r === p.role) delete n[p.id]; else n[p.id] = r; return n; });
    put([p], ALL, (_, k) => preset(r).includes(k));
  };
  const reset = (p: Person) => put([p], ALL, (_, k) => preset(roleChanges[p.id] ?? p.role).includes(k));
  const copy = (to: Person, fromId: string) => { const from = people.find((x) => x.id === fromId); if (from) put([to], ALL, (_, k) => value(from, k)); };

  const payload = () => {
    const ids = new Set([...Object.keys(changes).map((k) => k.split(SEP)[0]), ...Object.keys(roleChanges)]);
    return JSON.stringify({ people: [...ids].map((id) => {
      const p = people.find((x) => x.id === id)!; const role = roleChanges[id];
      // a new job type changes what every switch starts from, so every switch is sent
      const keys = role ? ALL : ALL.filter((k) => (id + SEP + k) in changes);
      return { id, ...(role ? { role } : {}), set: Object.fromEntries(keys.map((k) => [k, value(p, k)])) };
    }) });
  };
  const touched = new Set([...Object.keys(changes).map((k) => k.split(SEP)[0]), ...Object.keys(roleChanges)]).size;
  const toggleArea = (a: string) => setClosed((old) => { const n = new Set(old); if (n.has(a)) n.delete(a); else n.add(a); return n; });

  return (
    <div className="acl">
      <div className="acl-filters">
        <input type="search" value={qPerm} onChange={(e) => setQPerm(e.target.value)} placeholder="Find a permission, e.g. invoice" aria-label="Find a permission" />
        <input type="search" value={qPerson} onChange={(e) => setQPerson(e.target.value)} placeholder="Find a person" aria-label="Find a person" />
        <span className="muted">Row buttons <b>Y</b> / <b>N</b> set that permission for everyone shown.</span>
      </div>

      <div className="acl-scroll" tabIndex={0} role="region" aria-label="Access grid">
        <table>
          <thead><tr>
            <th className="acl-perm">Permission</th>
            {shownPeople.map((p) => <th key={p.id} className="acl-person" scope="col">
              <span className="acl-pname">{p.name}</span>
              <select value={roleChanges[p.id] ?? p.role} onChange={(e) => changeRole(p, e.target.value as Role)} aria-label={`Job type for ${p.name}`} className={roleChanges[p.id] ? 'changed' : undefined}>
                {roles.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}</select>
              <details className="acl-menu"><summary aria-label={`More for ${p.name}`}>More</summary>
                <div><label>Copy access from<select value="" onChange={(e) => copy(p, e.target.value)}><option value="">Choose a person…</option>{people.filter((x) => x.id !== p.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
                  <button type="button" className="secondary sm" onClick={() => reset(p)}>Reset to {roleLabel(roleChanges[p.id] ?? p.role)}</button></div></details>
            </th>)}
          </tr></thead>
          {AREAS.map((area) => {
            const list = rows.filter((r) => r.area === area); if (!list.length) return null;
            const shut = closed.has(area) && !needle;
            return <tbody key={area}>
              <tr className="acl-area"><th colSpan={shownPeople.length + 1}><button type="button" aria-expanded={!shut} onClick={() => toggleArea(area)}>{shut ? '▸' : '▾'} {area} <small>{plural(list.length, 'permission')}</small></button></th></tr>
              {!shut && list.map((r) => <tr key={r.key}>
                <th scope="row" className="acl-perm"><span className="acl-label"><span className="fn">{r.fn}</span> <b>{r.action}</b></span>
                  <span className="acl-rowact"><button type="button" className="ghost sm" onClick={() => setRow(r.key, true)} aria-label={`Allow ${r.action}, ${r.fn}, for everyone shown`}>Y</button>
                    <button type="button" className="ghost sm" onClick={() => setRow(r.key, false)} aria-label={`Remove ${r.action}, ${r.fn}, from everyone shown`}>N</button></span></th>
                {shownPeople.map((p) => { const v = value(p, r.key); const ch = (p.id + SEP + r.key) in changes;
                  return <td key={p.id}><button type="button" className={`acl-sw ${v ? 'on' : ''} ${ch ? 'changed' : ''}`} aria-pressed={v} title={`${r.action}, ${r.fn}, ${p.name}`}
                    aria-label={`${r.action}, ${r.fn}, ${p.name}${ch ? ', changed and not yet saved' : ''}`} onClick={() => put([p], [r.key], () => !v)}><b>{v ? 'Y' : 'N'}</b></button></td>; })}
              </tr>)}
            </tbody>;
          })}
          {!rows.length && <tbody><tr><td className="muted">No permission matches “{qPerm}”.</td></tr></tbody>}
          {!shownPeople.length && <tbody><tr><td className="muted">{people.length ? 'No one matches that name.' : 'No active staff below Administrator yet. Add people under Employee.'}</td></tr></tbody>}
        </table>
      </div>

      <form action={submit} onSubmit={(e) => { (e.currentTarget.elements.namedItem('changes') as HTMLInputElement).value = payload(); }} className="acl-save" aria-busy={pending}>
        <input type="hidden" name="changes" />
        <div role="status" aria-live="polite">{state?.message && !pending && (state.ok ? !dirty : true) ? <span className={state.ok ? 'ok-inline' : 'err'}>{state.message}</span>
          : dirty ? <strong>Unsaved: {plural(Object.keys(changes).length, 'switch', 'switches')}{Object.keys(roleChanges).length > 0 && `, ${plural(Object.keys(roleChanges).length, 'job type change')}`} for {plural(touched, 'person', 'people')}</strong>
          : <span className="muted">No unsaved changes.</span>}</div>
        {dirty > 0 && <><input name="reason" placeholder="Reason (optional)" aria-label="Reason for the change (optional)" maxLength={200} />
          <button type="button" className="secondary" onClick={() => { setChanges({}); setRoleChanges({}); }}>Discard</button></>}
        <button disabled={!dirty || pending}>{pending ? 'Saving…' : 'Save changes'}</button>
      </form>
    </div>
  );
}
