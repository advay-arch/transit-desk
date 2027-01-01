'use client';
import { Must } from '@/components/Must';
import { useActionState, useRef, useState } from 'react';
import type { FormState } from '@/lib/server';
import { importCommit, importPreview, importReject } from '@/app/actions';

const rows = (n: number) => `${n} record${n === 1 ? '' : 's'}`;

export function ImportPanel({ types, initial }: { types: { value: string; label: string }[]; initial?: string }) {
  const [s, a, pending] = useActionState(importPreview, undefined as FormState);
  const [file, setFile] = useState(''); const [type, setType] = useState(types.some((t) => t.value === initial) ? initial! : 'auto');
  const [over, setOver] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  return (<section className="card import">
    <h3>2. Drop your file here</h3>
    <form ref={form} action={a} aria-busy={pending}>
      <label className="chk">What is in it? <select name="master" aria-label="What is in the file" value={type} onChange={(e) => setType(e.target.value)}><option value="auto">Work it out from the file</option>{types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
      <label className={`drop${over ? ' over' : ''}`} onDragOver={() => setOver(true)} onDragLeave={() => setOver(false)} onDrop={() => setOver(false)}>
        <strong>{pending ? 'Checking your file…' : file || 'Drop an Excel or CSV file, or click to choose'}</strong>
        
        <Must><input type="file" name="file" accept=".xlsx,.csv" required aria-label="CSV or Excel file" onChange={(e) => { if (!e.target.files?.length) return; setFile(e.target.files[0].name); form.current?.requestSubmit(); }} /></Must>
      </label>
      <button className="secondary sm" disabled={pending}>Check file</button>
    </form>
    {s?.errors && Object.values(s.errors).map((m, i) => <div className="err" key={i}>{m}</div>)}
    {s?.message && !s.ok && <div className="err" role="status">{s.message}</div>}
    {s?.ok && s.batchId && <Result key={s.batchId} s={s} label={types.find((t) => t.value === s.master)?.label ?? s.master ?? ''} />}
  </section>);
}

function Result({ s, label }: { s: NonNullable<FormState>; label: string }) {
  const [c, ca, pending] = useActionState(importCommit.bind(null, s.batchId!), undefined as FormState);
  const n = s.counts!; const ready = n.create + n.update; const problems = s.problems ?? [];
  const canSkip = !['opening_balances', 'historic_trips'].includes(s.master ?? '');
  return (<div className="result">
    <h3>3. Check and import: {label}</h3>
    <p className="sr-only" role="status">{s.message}</p>
    <ul className="tally"><li><strong>{n.create}</strong> new</li><li><strong>{n.update}</strong> changed</li><li><strong>{n.unchanged}</strong> already there</li><li className={n.blocked ? 'bad' : ''}><strong>{n.blocked}</strong> with problems</li></ul>
    {problems.length > 0 && <><table className="cardrows"><thead><tr><th>Row in your file</th><th>What to fix</th></tr></thead><tbody>{problems.slice(0, 20).map((p, i) => { const m = p.match(/^Row (\d+): (.*)$/); return <tr key={i}><td>{m?.[1]}</td><td className="err">{m?.[2] ?? p}</td></tr>; })}</tbody></table>
      {problems.length > 20 && <p className="muted">Showing 20 of {problems.length}.</p>}
      <p><a className="btn secondary sm" download="import_row_errors.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent('\uFEFFrow,problem\n' + problems.map((p) => { const m = p.match(/^Row (\d+): (.*)$/); return `${m?.[1] ?? ''},"${(m?.[2] ?? p).replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"`; }).join('\n'))}`}>Download all problems</a></p></>}
    {s.done ? <p className="ok" role="status">This exact file has already been imported. Nothing changed.</p>
      : c?.ok ? null
        : s.requiresApproval ? <p className="ok" role="status">Uploaded. It now waits for a Finance Head or the Administrator to approve it on the <a href={`/imports/${s.batchId}`}>batch page</a>. Nothing has been written.</p>
          : ready === 0 ? <p className="muted">There is nothing new to import.</p>
            : n.blocked === 0 ? <form action={ca}><button disabled={pending}>{pending ? 'Importing…' : `Import ${rows(ready)}`}</button></form>
              : canSkip ? <form action={ca}><input type="hidden" name="skip" value="1" /><button disabled={pending}>{pending ? 'Importing…' : `Skip problem rows and import ${rows(ready)}`}</button> </form>
                : <p className="err">Money and history files import all or nothing. Fix the rows above and drop the file again.</p>}
    {c?.message && <div className={c.ok ? 'ok' : 'err'} role="status">{c.message}</div>}
    <p><a href={`/imports/${s.batchId}`}>See every row</a></p>
  </div>);
}

export function ApproveBatch({ batchId, ready, blocked }: { batchId: string; ready: number; blocked: number }) {
  const [s, a, pending] = useActionState(importCommit.bind(null, batchId), undefined as FormState);
  const [r, ra, rejecting] = useActionState(importReject.bind(null, batchId), undefined as FormState);
  return <><form action={a}>{blocked > 0 && <input type="hidden" name="skip" value="1" />}<button disabled={pending || !ready}>{pending ? 'Applying…' : blocked > 0 ? `Skip ${blocked} problem row(s) and apply the rest` : 'Approve and apply import'}</button>{s?.message && <span className={s.ok ? 'ok-inline' : 'err'} role="status"> {s.message}</span>}</form>
    <form action={ra}><Must><input name="reason" placeholder="Reason for rejecting" aria-label="Reason for rejecting" required /></Must> <button className="secondary danger" disabled={rejecting}>Reject upload</button>{r?.message && <span className={r.ok ? 'ok-inline' : 'err'} role="status"> {r.message}</span>}</form></>;
}
