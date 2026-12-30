'use client';
import { Must } from '@/components/Must';
import { useState } from 'react';

/** Upload with visible progress and an inline result. The server still does every check (ability, scope, content sniffing, size). */
export function UploadForm({ ownerType, ownerId, kinds }: { ownerType: string; ownerId: string; kinds: { value: string; label: string }[] }) {
  const [pct, setPct] = useState<number | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); const x = new XMLHttpRequest();
    x.open('POST', '/api/attachments'); setMsg(null); setPct(0);
    x.upload.onprogress = (p) => p.lengthComputable && setPct(Math.round((p.loaded / p.total) * 100));
    x.onload = () => {
      setPct(null);
      if (x.status === 201) { setMsg({ ok: true, text: 'Uploaded.' }); window.location.reload(); return; }
      let t = 'Upload failed'; try { const j = JSON.parse(x.responseText); t = (j.fields && Object.values(j.fields)[0]) || j.error || t; } catch { /* keep default */ }
      setMsg({ ok: false, text: String(t) });
    };
    x.onerror = () => { setPct(null); setMsg({ ok: false, text: 'Network error — nothing was saved. Try again.' }); };
    x.send(fd);
  }
  return (
    <form onSubmit={submit} className="inline-form" aria-busy={pct !== null}>
      <input type="hidden" name="ownerType" value={ownerType} /><input type="hidden" name="ownerId" value={ownerId} />
      <select name="kind" aria-label="File kind">{kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select>
      <Must><input type="file" name="file" required aria-label="File" accept=".pdf,.png,.jpg,.jpeg,.xlsx,.csv" /></Must>
      <button className="secondary" disabled={pct !== null}>{pct === null ? 'Upload' : `Uploading ${pct}%`}</button>
      {pct !== null && <progress value={pct} max={100} aria-label="Upload progress" />}
      <span className="muted">PDF, PNG, JPEG, XLSX, CSV · max 10 MB</span>
      {msg && <span className={msg.ok ? 'ok-inline' : 'err'} role="status">{msg.text}</span>}
    </form>);
}
