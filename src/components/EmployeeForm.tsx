'use client';
import { Must } from './Must';
import { useState } from 'react';
import { useFormAction } from './useFormAction';
import type { FormState } from '@/lib/server';

export function EmployeeForm({ action, values, clients, managers, existing }: { action: (s: FormState, fd: FormData) => Promise<FormState>; values: Record<string, any>; clients: { id: string; name: string }[]; managers?: { id: string; full_name: string }[]; existing: boolean }) {
  const [s, a, pending, ref] = useFormAction(action);
  const e = s?.errors ?? {};
  const v = (k: string) => (s?.values ?? values)[k] ?? '';
  const [role, setRole] = useState<string>(v('role')); const [scope, setScope] = useState<string>(v('manager_scope_type'));
  const F = (k: string, label: string, props: any = {}) => (
    <div className={`field ${e[k] ? 'has-err' : ''}`}><label htmlFor={k}>{label}{props.req ? <span className="req" aria-hidden="true"> *</span> : null}</label>
      <input id={k} name={k} defaultValue={(s?.values ?? values)[k] ?? ''} readOnly={props.ro} disabled={props.ro} {...(props.type ? { type: props.type } : {})} />{props.ro && <div className="help">Read-only on an existing employee</div>}{props.hint && <div className="help">{props.hint}</div>}{e[k] && <div className="err">{e[k]}</div>}</div>);
  return (
    <form ref={ref} action={a} className="form" aria-busy={pending}>
      {s?.message && <div className={s.ok ? 'ok' : 'err'} role="status">{s.message}</div>}
      <fieldset className="fsec"><legend>Who they are</legend><div className="grid">
        {F('code', existing ? 'Employee code' : 'Employee code (leave blank to number automatically)', { ro: existing })}{existing ? <><input type="hidden" name="code" value={values.code} /></> : null}
        {F('work_email', 'Work email (used for sign-in)', { req: true, hint: existing ? 'Changing it signs them out' : undefined })}{F('full_name', 'Full name', { req: true })}{F('mobile', 'Mobile number')}{F('department', 'Department')}{F('designation', 'Designation')}
      </div></fieldset>
      <fieldset className="fsec"><legend>Role and access</legend><div className="grid">
        <div className={`field ${e.role ? 'has-err' : ''}`}><label htmlFor="role"><Must>Role</Must></label><select id="role" name="role" defaultValue={v('role')} onChange={(ev) => setRole(ev.target.value)}>
          <option value="">Select…</option>{[['operations_executive', 'Operations Executive'], ['operations_manager', 'Operations Manager'], ['operations_head', 'Operations Head'], ['finance_head', 'Finance Head'], ['finance_executive', 'Finance Executive'], ['invoicing', 'Invoicing'], ['administrator', 'Administrator']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          {e.role && <div className="err">{e.role}</div>}</div>
        {!existing && managers && <div className="field"><label htmlFor="reporting_manager_id">Reporting manager</label><select id="reporting_manager_id" name="reporting_manager_id" defaultValue=""><option value="">None (requisitions start at the Operations Head)</option>{managers.map((m) => <option key={m.id} value={m.id}>{m.full_name}</option>)}</select></div>}
        <div className="field"><label htmlFor="status">Status</label><select id="status" name="status" defaultValue={values.status ?? 'active'}><option value="active">Active</option><option value="inactive">Inactive</option></select>{e.status && <div className="err">{e.status}</div>}</div>
        {F('effective_from', 'Access starts (IST, blank = now)', { type: 'datetime-local' })}
      </div></fieldset>
      <fieldset className="fsec"><legend>What they can see</legend><div className="grid">
        <fieldset className={`field wide checklist ${e.assigned_client_ids ? 'has-err' : ''}`}><legend>Assigned clients <span className="help">(none ticked = all clients. Anyone limited to some clients cannot open vendor F&F, bank files or Tally, which cover everyone)</span></legend>
          <div className="checks">{clients.map((c) => <label key={c.id} className="chk"><input type="checkbox" name="assigned_client_ids" value={c.id} defaultChecked={(values.assigned_client_ids ?? []).includes(c.id)} />{c.name}</label>)}</div>{e.assigned_client_ids && <div className="err">{e.assigned_client_ids}</div>}</fieldset>
        {role === 'operations_manager' && <>
          <div className={`field ${e.manager_scope_type ? 'has-err' : ''}`}><label htmlFor="manager_scope_type"><Must>Manager scope</Must></label><select id="manager_scope_type" name="manager_scope_type" defaultValue={v('manager_scope_type')} onChange={(ev) => setScope(ev.target.value)}><option value="">Select…</option><option value="all">All</option><option value="client">One client</option><option value="region">Region</option><option value="location">Location</option></select>{e.manager_scope_type && <div className="err">{e.manager_scope_type}</div>}</div>
          {scope === 'client' && <div className={`field ${e.manager_scope_value ? 'has-err' : ''}`}><label htmlFor="manager_scope_value"><Must>Client they manage</Must></label><select key="client" id="manager_scope_value" name="manager_scope_value" defaultValue={v('manager_scope_value')}><option value="">Select…</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>{e.manager_scope_value && <div className="err">{e.manager_scope_value}</div>}</div>}
          {(scope === 'region' || scope === 'location') && F('manager_scope_value', scope === 'region' ? 'State the load starts from' : 'City the load starts from', { req: true })}
        </>}
      </div></fieldset>
      <div className="field"><label htmlFor="reason">Reason for change (optional)</label><input id="reason" name="reason" /></div>
      <div className="actions sticky"><button disabled={pending}>{pending ? 'Saving…' : 'Save'}</button></div>
    </form>);
}
