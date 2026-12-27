'use client';
import { useActionState } from 'react';
import type { FormState } from '@/lib/server';
import { importCommit, importPreview } from '@/app/actions';

export function ImportPanel({ masters, initial }: { masters: { value: string; label: string }[]; initial?: string }) {
  const [s, a, pending] = useActionState(importPreview, undefined as FormState);
  const [c, ca, cpending] = useActionState(importCommit.bind(null, s?.batchId ?? ''), undefined as FormState);
  return (<div className="card"><h3 style={{ marginTop: 0 }}>Upload and preview (nothing is saved until you commit)</h3>
    <form action={a} className="inline-form" aria-busy={pending}><select name="master" aria-label="Master" defaultValue={masters.some((m) => m.value === initial) ? initial : undefined}>{masters.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</select>
      <input type="file" name="file" accept=".xlsx,.csv" required aria-label="CSV or Excel file" /><button disabled={pending}>{pending ? 'Checking…' : 'Preview'}</button></form>
    {s?.message && <div className={s.ok ? 'ok' : 'err'} role="status">{s.message}</div>}{s?.errors && Object.values(s.errors).map((m, i) => <div className="err" key={i}>{m}</div>)}
    {s?.ok && s.batchId && <p><a href={`/imports/${s.batchId}`}>Open the row-by-row preview</a></p>}
    {s?.problems?.length ? <><ul>{s.problems.slice(0, 50).map((p, i) => <li className="err" key={i}>{p}</li>)}</ul>{s.problems.length > 50 && <p className="muted">Showing 50 of {s.problems.length}. The download has all rows.</p>}
      <a download="import_row_errors.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent('row,problem\n' + s.problems.map((p) => { const m = p.match(/^Row (\d+): (.*)$/); return `${m?.[1] ?? ''},"${(m?.[2] ?? p).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`; }).join('\n'))}`}>Download row errors (CSV)</a></> : null}
    {s?.ok && s.batchId && (s.requiresApproval ? <p className="ok">Uploaded. Because it came from Invoicing it now waits for a Finance Head to approve it on the <a href={`/imports/${s.batchId}`}>batch page</a>. Nothing has been written.</p> : <form action={ca}><button disabled={cpending || (s.problems?.length ?? 0) > 0}>{cpending ? 'Importing…' : 'Commit import'}</button></form>)}
    {c?.message && <div className={c.ok ? 'ok' : 'err'} role="status">{c.message}</div>}</div>);
}

export function ApproveBatch({ batchId }: { batchId: string }) {
  const [s, a, pending] = useActionState(importCommit.bind(null, batchId), undefined as FormState);
  return <form action={a}><button disabled={pending}>{pending ? 'Applying…' : 'Approve and apply import'}</button>{s?.message && <span className={s.ok ? 'ok-inline' : 'err'} role="status"> {s.message}</span>}</form>;
}
