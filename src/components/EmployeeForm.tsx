'use client';
import { useActionState } from 'react';
import type { FormState } from '@/lib/server';

export function EmployeeForm({ action, values, clients, managers, existing }: { action: (s: FormState, fd: FormData) => Promise<FormState>; values: Record<string, any>; clients: { id: string; name: string }[]; managers?: { id: string; full_name: string }[]; existing: boolean }) {
  const [s, a, pending] = useActionState(action, undefined);
  const e = s?.errors ?? {};
  const F = (k: string, label: string, props: any = {}) => (
    <div className={`field ${e[k] ? 'has-err' : ''}`}><label htmlFor={k}>{label}{props.req ? <span className="req"> *</span> : null}</label>
      <input id={k} name={k} defaultValue={(s?.values ?? values)[k] ?? ''} readOnly={props.ro} disabled={props.ro} {...(props.type ? { type: props.type } : {})} />{props.ro && <div className="help">Read-only on an existing employee</div>}{props.hint && <div className="help">{props.hint}</div>}{e[k] && <div className="err">{e[k]}</div>}</div>);
  return (
    <form action={a} className="form" aria-busy={pending}>
      {s?.message && <div className={s.ok ? 'ok' : 'err'}>{s.message}</div>}
      <section className="fsec"><h3>Person</h3><div className="grid">
        {F('code', existing ? 'Employee code' : 'Employee code (leave blank to number automatically)', { ro: existing })}{existing ? <><input type="hidden" name="code" value={values.code} /></> : null}
        {F('work_email', 'Work email (used for sign-in)', { req: true, hint: existing ? 'Changing it ends this person\u2019s open sessions; they sign in with the new address.' : 'They can sign in with a code sent here, or with Google on this address, as soon as access is on.' })}{F('full_name', 'Full name', { req: true })}
      </div></section>
      <section className="fsec"><h3>Access</h3><div className="grid">
        <div className={`field ${e.role ? 'has-err' : ''}`}><label htmlFor="role">Role *</label><select id="role" name="role" defaultValue={values.role ?? ''}>
          <option value="">Select…</option>{[['operations_executive', 'Operations Executive'], ['operations_manager', 'Operations Manager'], ['operations_head', 'Operations Head'], ['finance_head', 'Finance Head'], ['finance_executive', 'Finance Executive'], ['invoicing', 'Invoicing'], ['administrator', 'Administrator']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
          <div className="help">The role is where this person starts. After saving you can tick or untick any single permission for them. Administrator can do everything.</div>{e.role && <div className="err">{e.role}</div>}</div>
        {!existing && managers && <div className="field"><label htmlFor="reporting_manager_id">Reporting manager</label><select id="reporting_manager_id" name="reporting_manager_id" defaultValue=""><option value="">None (requisitions start at the Operations Head)</option>{managers.map((m) => <option key={m.id} value={m.id}>{m.full_name}</option>)}</select><div className="help">Used for Operations Executives and Heads.</div></div>}
        <div className="field"><label htmlFor="status">Status</label><select id="status" name="status" defaultValue={values.status ?? 'active'}><option value="active">Active</option><option value="inactive">Inactive</option></select>{e.status && <div className="err">{e.status}</div>}</div>
      </div></section>
      <details className="fsec" open={!!(e.effective_from || e.assigned_client_ids || e.manager_scope_type || e.manager_scope_value || e.finance_direct_limit || e.mobile)}><summary>Advanced options</summary><div className="grid">
        {F('mobile', 'Mobile number')}{F('department', 'Department')}{F('designation', 'Designation')}{F('effective_from', 'Access starts (IST, blank = now)', { type: 'datetime-local' })}
        <fieldset className={`field wide checklist ${e.assigned_client_ids ? 'has-err' : ''}`}><legend>Assigned clients <span className="help">(none ticked = all clients within the role)</span></legend>
          <div className="checks">{clients.map((c) => <label key={c.id} className="chk"><input type="checkbox" name="assigned_client_ids" value={c.id} defaultChecked={(values.assigned_client_ids ?? []).includes(c.id)} />{c.name}</label>)}</div>{e.assigned_client_ids && <div className="err">{e.assigned_client_ids}</div>}</fieldset>
        <div className="field"><label htmlFor="manager_scope_type">Manager scope</label><select id="manager_scope_type" name="manager_scope_type" defaultValue={values.manager_scope_type ?? ''}><option value="">—</option><option value="all">All</option><option value="client">Client</option><option value="region">Region</option><option value="location">Location</option></select>{e.manager_scope_type && <div className="err">{e.manager_scope_type}</div>}</div>
        {F('manager_scope_value', 'Assigned client id / region / location')}
        {F('finance_direct_limit', 'Accountant direct acceptance limit (₹)')}
      </div></details>
      <div className="field"><label htmlFor="reason">Reason for change (optional)</label><input id="reason" name="reason" /></div>
      <div className="actions sticky"><button disabled={pending}>{pending ? 'Saving…' : 'Save'}</button></div>
    </form>);
}
