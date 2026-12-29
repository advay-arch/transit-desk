'use client';
import { useActionState, useEffect, useId, useRef } from 'react';
import type { PublicDef } from '@/lib/public-def';
import { useState } from 'react';
import type { FormState } from '@/lib/server';
import { PlaceSelect, type PlaceOpt } from './PlaceSelect';
import { CITIES } from '@/lib/masters/standard-lists';
import { DISTRICTS } from '@/lib/masters/districts';

export type RefOptions = Record<string, PlaceOpt[]>;

function Err({ m }: { m?: string }) { return m ? <div className="err" role="alert">{m}</div> : null; }

export function MasterForm({ def, values, action, refOptions, revision, editing, submitLabel, extraButton, readOnly, hiddenFields }: {
  def: PublicDef; values: Record<string, any>; action: (s: FormState, fd: FormData) => Promise<FormState>; refOptions: RefOptions;
  revision?: number; editing?: boolean; submitLabel?: string; extraButton?: { name: string; value: string; label: string }; readOnly?: boolean; hiddenFields?: Record<string, string>;
}) {
  const [state, formAction, pending] = useActionState(action, undefined);
  const requestId = useId();
  const e = state?.errors ?? {};
  const [st, setSt] = useState<string>(String((values as any).state ?? '')); // the chosen State drives the City and District suggestions
  const [cl, setCl] = useState<string>(String(hiddenFields?.client_id ?? (values as any).client_id ?? ''));
  return (
    <form action={formAction} className="form" aria-busy={pending} key={state?.values ? JSON.stringify(state.errors) : 'f'}>
      <input type="hidden" name="request_id" value={`${def.entity}-${requestId}`} />
      {hiddenFields && Object.entries(hiddenFields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {revision ? <input type="hidden" name="expected_revision" value={revision} /> : null}
      {state?.message && <div className={state.ok ? 'ok' : 'err'} role="status">{state.message}</div>}
      {(() => { const vis = def.fields.filter((f) => !f.hidden); const part = (name: string, list: typeof vis, open: boolean, title: string) => list.length ? { name, list, open, title } : null;
        const essentials = vis.filter((f) => f.required && f.type !== 'group'), rules = vis.filter((f) => f.type === 'group'), more = vis.filter((f) => !f.required && f.type !== 'group');
        const hasErr = (l: typeof vis) => l.some((f) => e[f.key] || (f.group ?? []).some((g) => e[`${f.key}.${g.key}`]));
        const secs = [part('essentials', essentials, true, 'Essentials'), part('more', more, !!editing || hasErr(more) || !essentials.length, 'More details'), part('rules', rules, !!editing || hasErr(rules), def.entity === 'client' ? 'Billing and charge rules' : 'Rules')].filter(Boolean) as NonNullable<ReturnType<typeof part>>[];
        return secs.map((sec) => (<details key={sec.name} className="fsec" open={sec.open}><summary>{sec.title}<span className="count">{sec.list.length}</span></summary><div className="grid">
        {sec.list.map((f) => {
          const dis = readOnly || (editing && f.readOnlyOnEdit);
          const v = (state?.values ?? values)[f.key];
          const id = `f-${f.key}`;
          let input: React.ReactNode;
          if (f.type === 'bool') input = <input id={id} type="checkbox" name={f.key} defaultChecked={!!v} disabled={dis} />;
          else if (f.type === 'enum') input = (
            <select id={id} name={f.key} defaultValue={v ?? ''} disabled={dis} onChange={f.key === 'state' ? (ev) => setSt(ev.target.value) : undefined}>{!f.required && <option value="">—</option>}{v && !f.options!.some((o) => o.value === v) && <option value={v}>{v} (not on the list)</option>}{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>);
          else if (f.type === 'lookup') input = (
            <select id={id} name={f.key} defaultValue={v ?? ''} disabled={dis}><option value="">{f.required ? 'Select…' : f.na ? 'NA (not applicable)' : '—'}</option>
              {v && !(refOptions[f.lookupEntity!] ?? []).some((o) => o.name === v) && <option value={v}>{v} (not on the list)</option>}
              {(refOptions[f.lookupEntity!] ?? []).map((o) => <option key={o.id} value={o.name}>{o.name}</option>)}</select>);
          else if (f.type === 'ref' && f.refEntity === 'place') input = <PlaceSelect name={f.key} na={f.na} options={refOptions.place ?? []} defaultValue={v ?? ''} clientId={cl} disabled={dis} error={e[f.key]} required={f.required} />;
          else if (f.type === 'ref') input = (
            <select id={id} name={f.key} defaultValue={v ?? ''} disabled={dis} onChange={f.key === 'client_id' ? (ev) => setCl(ev.target.value) : undefined}><option value="">{f.required ? 'Select…' : '—'}</option>
              {(refOptions[f.refEntity!] ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>);
          else if (f.type === 'group') input = (
            <div className="subgrid">{f.group!.map((s) => f.groupKind === 'enum'
              ? <label key={s.key}>{s.label}<select name={`${f.key}.${s.key}`} defaultValue={v?.[s.key] ?? 'no'} disabled={dis}>{f.groupOptions!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select><Err m={e[`${f.key}.${s.key}`]} /></label>
              : <label key={s.key} className="chk"><input type="checkbox" name={`${f.key}.${s.key}`} defaultChecked={!!v?.[s.key]} disabled={dis} /> {s.label}</label>)}</div>);
          else if (f.type === 'longtext') input = <textarea id={id} name={f.key} defaultValue={v ?? ''} disabled={dis} rows={3} />;
          else if (f.suggest) input = (<><input id={id} name={f.key} list={`${id}-l`} defaultValue={v ?? ''} disabled={dis} maxLength={f.maxLen} autoComplete="off" aria-invalid={!!e[f.key]} /><datalist id={`${id}-l`}>{((f.suggest === 'city' ? CITIES : DISTRICTS)[st] ?? []).map((n) => <option key={n} value={n} />)}</datalist></>);
          else input = <input id={id} name={f.key} type={f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : 'text'} inputMode={['int', 'pct', 'decimal', 'money'].includes(f.type) ? 'decimal' : undefined}
            defaultValue={v ?? ''} disabled={dis} required={false} aria-invalid={!!e[f.key]} maxLength={f.maxLen} />;
          return (
            <div key={f.key} className={`field ${f.type === 'group' || f.type === 'longtext' ? 'wide' : ''} ${e[f.key] ? 'has-err' : ''}`}>
              <label htmlFor={id}>{f.label}{f.required ? <span className="req"> *</span> : null}</label>
              {input}
              {f.help && <div className="help">{f.help}</div>}
              <Err m={e[f.key]} />
            </div>);
        })}
      </div></details>)); })()}
      {editing && !readOnly && <div className="field"><label htmlFor="reason">Reason for change (optional, recorded in the audit trail)</label><input id="reason" name="reason" /></div>}
      {!readOnly && (
        <div className="actions sticky">
          <button type="submit" disabled={pending}>{pending ? 'Saving…' : submitLabel ?? 'Save'}</button>
          {extraButton && <button type="submit" name={extraButton.name} value={extraButton.value} disabled={pending} className="secondary">{extraButton.label}</button>}
        </div>)}
    </form>
  );
}

export function ActionForm({ action, children, label, danger, pendingLabel, className, primary }: { action: (s: FormState, fd: FormData) => Promise<FormState>; children?: React.ReactNode; label: string; danger?: boolean; pendingLabel?: string; className?: string; primary?: boolean }) {
  const ref = useRef<HTMLFormElement>(null);
  const sent = useRef<FormData | null>(null);
  const [state, formAction, pending] = useActionState(async (prev: FormState, fd: FormData) => { sent.current = fd; return action(prev, fd); }, undefined);
  // React 19 clears uncontrolled forms after an action; on a failed attempt put back what the person typed.
  useEffect(() => {
    if (!state || state.ok || !sent.current || !ref.current) return;
    for (const [k, v] of sent.current.entries()) { const el = ref.current.querySelector<HTMLInputElement>(`[name="${k}"]`); if (typeof v === 'string' && el && el.type !== 'hidden') el.value = v; }
  }, [state]);
  return (
    <form ref={ref} action={formAction} className={className ?? 'inline-form'} aria-busy={pending}>
      {children}
      <button type="submit" disabled={pending} className={danger ? 'danger' : primary ? undefined : 'secondary'}>{pending ? pendingLabel ?? 'Working…' : label}</button>
      {state?.message && <span className={state.ok ? 'ok-inline' : 'err'} role="status">{state.message}</span>}
      {state?.errors && Object.entries(state.errors).map(([k, m]) => <span className="err" key={k}>{m}</span>)}
      {state?.devLink && <div className="devlink">Staging link (no email is sent): <a href={state.devLink}>{state.devLink}</a></div>}
    </form>
  );
}
