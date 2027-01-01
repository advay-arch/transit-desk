'use client';
import { Must } from '@/components/Must';
import { useFormAction } from '@/components/useFormAction';
import { batchCreateAction } from '@/app/actions-p2';

export function MasterTableForm({ rows, today }: { today: string; rows: { id: string; lr: string; vendor: string; total: string; bank: string }[] }) {
  const [state, action, pending, ref] = useFormAction(batchCreateAction);
  return (<form ref={ref} action={action} className="card" aria-busy={pending}><h4 style={{ marginTop: 0 }}>Build a date-wise sheet from approved advances</h4>
    {rows.map((r) => <label key={r.id} style={{ display: 'block' }}><input type="checkbox" name="advance" value={r.id} /> {r.lr} · {r.vendor} · total {r.total} · bank {r.bank}</label>)}
    <p><label><Must>Sheet date </Must><input type="date" name="sheet_date" defaultValue={today} /></label> <button disabled={pending}>Create sheet</button></p>
    {state?.message && <p className="err" role="alert">{state.message}</p>}{state?.errors && Object.values(state.errors).map((m) => <p className="err" key={m}>{m}</p>)}</form>);
}
