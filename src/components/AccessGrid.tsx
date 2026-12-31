'use client';
import { useActionState, useEffect, useState } from 'react';
import { TASKS, withViews, type Task } from '@/lib/access-matrix';
import { CATALOGUE } from '@/lib/ability-catalogue';
import type { Ability, Role } from '@/lib/access';
import type { FormState } from '@/lib/server';

export interface Person { id: string; name: string; role: Role; on: Ability[] }
type Props = {
  people: Person[];
  roles: { role: Role; label: string; on: Ability[] }[];
  action: (s: FormState, fd: FormData) => Promise<FormState>;
};

const SEP = ' ';
const ALL = TASKS.flatMap((g) => g.tasks.flatMap((x) => x.keys));
const says = (k: Ability) => CATALOGUE[k as keyof typeof CATALOGUE][1];
const TOTAL = TASKS.reduce((n, g) => n + g.tasks.length, 0);
const initials = (name: string) => name.split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('');
const Tick = () => <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One column per person, one row per everyday task, one switch per cell. Nothing is saved until Save. */
export function AccessGrid({ people, roles, action }: Props) {
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const [roleChanges, setRoleChanges] = useState<Record<string, Role>>({});
  const [scopes, setScopes] = useState<Record<string, 'all'>>({});
  const [qPerson, setQPerson] = useState('');
  const [qPerm, setQPerm] = useState('');
  const [state, submit, pending] = useActionState(action, undefined);
  useEffect(() => { if (state?.ok) { setChanges({}); setRoleChanges({}); setScopes({}); } }, [state]);

  const shownPeople = people.filter((p) => !qPerson || p.name.toLowerCase().includes(qPerson.trim().toLowerCase()));
  const needle = qPerm.trim().toLowerCase();
  const groups = TASKS.map((g) => ({ area: g.area, tasks: g.tasks.filter((x) => !needle || `${g.area} ${x.label} ${x.keys.map(says).join(' ')}`.toLowerCase().includes(needle)) })).filter((g) => g.tasks.length);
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
  const setRow = (task: Task, v: boolean) => put(shownPeople, withViews(task.keys, v), () => v);
  const state_ = (p: Person, task: Task) => { const n = task.keys.filter((k) => value(p, k)).length; return n === 0 ? 'none' : n === task.keys.length ? 'all' : 'part'; };
  /** Off → on → off. A cell that was saved partly on can also be put back that way. */
  const tick = (p: Person, task: Task) => {
    const now = state_(p, task); const wasPart = task.keys.some((k) => saved(p, k)) && !task.keys.every((k) => saved(p, k));
    if (now === 'none' && wasPart) put([p], task.keys, saved);
    else put([p], withViews(task.keys, now !== 'all'), () => now !== 'all'); // the boxes it depends on move with it, where you can see them
  };
  // a new Operations Manager must be told which trips they approve; nothing is assumed
  const needsScope = (id: string) => roleChanges[id] === 'operations_manager' && !scopes[id];
  const waiting = people.filter((p) => needsScope(p.id));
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
      return { id, ...(role ? { role } : {}), ...(scopes[id] && role === 'operations_manager' ? { scope: scopes[id] } : {}), set: Object.fromEntries(keys.map((k) => [k, value(p, k)])) };
    }) });
  };
  const touched = new Set([...Object.keys(changes).map((k) => k.split(SEP)[0]), ...Object.keys(roleChanges)]).size;

  return (
    <div className="acl">
      <div className="acl-filters">
        <input type="search" value={qPerm} onChange={(e) => setQPerm(e.target.value)} placeholder="Find a task, e.g. invoice" aria-label="Find a task" />
        <input type="search" value={qPerson} onChange={(e) => setQPerson(e.target.value)} placeholder="Find a person" aria-label="Find a person" />
        <p className="acl-legend" aria-hidden="true"><span><i className="acl-mark on"><Tick /></i>Allowed</span><span><i className="acl-mark" />Not allowed</span><span><i className="acl-mark part">Some</i>Partly</span></p>
      </div>

      <div className="acl-scroll" tabIndex={0} role="region" aria-label="Access grid">
        <table>
          <thead><tr>
            <th className="acl-perm">Task</th>
            {shownPeople.map((p) => <th key={p.id} className={`acl-person${roleChanges[p.id] || Object.keys(changes).some((k) => k.startsWith(p.id + SEP)) ? ' edited' : ''}`} scope="col">
              <div className="acl-who"><span className="avatar" aria-hidden="true">{initials(p.name)}</span>
                <span className="acl-pname" title={p.name}>{p.name}<small>{TASKS.reduce((n, g) => n + g.tasks.filter((x) => state_(p, x) !== 'none').length, 0)} of {TOTAL} tasks</small></span>
                <details className="acl-menu"><summary aria-label={`More for ${p.name}`}>⋯</summary>
                  <div><label>Copy access from<select value="" onChange={(e) => copy(p, e.target.value)}><option value="">Choose a person…</option>{people.filter((x) => x.id !== p.id).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
                    <button type="button" className="secondary sm" onClick={() => reset(p)}>Reset to usual {roleLabel(roleChanges[p.id] ?? p.role)} access</button></div></details></div>
              <select value={roleChanges[p.id] ?? p.role} onChange={(e) => changeRole(p, e.target.value as Role)} aria-label={`Job type for ${p.name}`} className={roleChanges[p.id] ? 'changed' : undefined}>
                {roles.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}</select>
              {roleChanges[p.id] === 'operations_manager' && <><select value={scopes[p.id] ?? ''} onChange={(e) => setScopes((old) => { const n = { ...old }; if (e.target.value) n[p.id] = 'all'; else delete n[p.id]; return n; })} aria-label={`Which trips ${p.name} approves`} aria-invalid={needsScope(p.id)} className="changed">
                <option value="">Approves which trips?</option><option value="all">All trips</option></select>
                <small className="acl-note">Only some trips? <a href={`/admin/access/${p.id}`}>Set it on their page</a></small></>}
            </th>)}
          </tr></thead>
          {groups.map(({ area, tasks }) => {
            return <tbody key={area}>
              <tr className="acl-area"><th colSpan={shownPeople.length + 1}><span>{area}</span></th></tr>
              {tasks.map((task) => <tr key={task.keys[0]}>
                <th scope="row" className="acl-perm"><div className="acl-task"><span className="acl-label" title={task.keys.map(says).join('\n')}><b>{task.label}</b></span>
                  <span className="acl-rowact"><button type="button" onClick={() => setRow(task, true)} aria-label={`Allow “${task.label}” for everyone shown`}>All</button>
                    <button type="button" onClick={() => setRow(task, false)} aria-label={`Remove “${task.label}” from everyone shown`}>None</button></span></div></th>
                {shownPeople.map((p) => { const v = state_(p, task); const ch = task.keys.some((k) => (p.id + SEP + k) in changes);
                  const name = `${task.label}, ${p.name}${v === 'part' ? `, partly allowed: ${task.keys.filter((k) => value(p, k)).map(says).join('; ')}` : ''}${ch ? ', changed and not yet saved' : ''}`;
                  return <td key={p.id}><button type="button" className={`acl-sw ${v === 'all' ? 'on' : ''} ${v === 'part' ? 'part' : ''} ${ch ? 'changed' : ''}`} aria-pressed={v === 'part' ? 'mixed' : v === 'all'} title={name} aria-label={name}
                    onClick={() => tick(p, task)}>{v === 'all' ? <Tick /> : v === 'part' ? 'Some' : null}</button></td>; })}
              </tr>)}
            </tbody>;
          })}
          {!groups.length && <tbody><tr><td className="muted">No task matches “{qPerm}”.</td></tr></tbody>}
          {!shownPeople.length && <tbody><tr><td className="muted">{people.length ? 'No one matches that name.' : 'No active staff below Administrator yet. Add people under Employee.'}</td></tr></tbody>}
        </table>
      </div>

      <form action={submit} onSubmit={(e) => { (e.currentTarget.elements.namedItem('changes') as HTMLInputElement).value = payload(); }} className={`acl-save${dirty ? ' dirty' : ''}`} aria-busy={pending}>
        <input type="hidden" name="changes" />
        <div role="status" aria-live="polite">{state?.message && !pending && (state.ok ? !dirty : true) ? <span className={state.ok ? 'ok-inline' : 'err'}>{state.message}</span>
          : waiting.length ? <strong className="acl-need">Choose which trips {waiting.map((p) => p.name).join(', ')} approves before saving.</strong>
          : dirty ? <strong>Unsaved: {plural(Object.keys(changes).length, 'switch', 'switches')}{Object.keys(roleChanges).length > 0 && `, ${plural(Object.keys(roleChanges).length, 'job type change')}`} for {plural(touched, 'person', 'people')}</strong>
          : <span className="muted">No unsaved changes.</span>}</div>
        {dirty > 0 && <><input name="reason" placeholder="Reason (optional)" aria-label="Reason for the change (optional)" maxLength={200} />
          <button type="button" className="secondary" onClick={() => { setChanges({}); setRoleChanges({}); setScopes({}); }}>Discard</button></>}
        <button disabled={!dirty || pending || waiting.length > 0}>{pending ? 'Saving…' : 'Save changes'}</button>
      </form>
    </div>
  );
}
