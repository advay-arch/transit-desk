'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

// What a person has typed stays on this device until it is saved, so leaving a form midway loses nothing.
// Only fields they touched are kept. Never: passwords, one-time codes, bank account numbers, files, hidden fields.
// An edit form's draft is tied to the record's revision, so a draft can never overwrite someone else's later change.
type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type Draft = { at: number; values: Record<string, string | boolean> };
const PREFIX = 'draft:'; const KEEP_MS = 7 * 864e5;
const SECRET = /password|otp|^code$|account_n(o|umber)|token/i;

const posts = (f: HTMLFormElement) => f.method === 'post' || (f.getAttribute('action') ?? '').startsWith('javascript:'); // search and filter forms are not data entry
const fields = (f: HTMLFormElement) => [...f.elements].filter((e): e is Field => (e instanceof HTMLInputElement || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement)
  && !!e.name && !['hidden', 'password', 'file', 'submit', 'button'].includes(e.type) && !SECRET.test(e.name) && !e.disabled);
const isTick = (e: Field): e is HTMLInputElement => e.type === 'checkbox' || e.type === 'radio';
const slot = (e: Field) => (isTick(e) ? `${e.name}=${(e as HTMLInputElement).value}` : e.name);
const read = (key: string): Draft | null => { try { const d = JSON.parse(localStorage.getItem(key) ?? 'null') as Draft | null; return d && Date.now() - d.at < KEEP_MS ? d : null; } catch { return null; } };

export function fill(e: Field, v: string | boolean) {
  if (isTick(e)) { if (e.checked !== v) e.click(); return; }
  if (e instanceof HTMLSelectElement && ![...e.options].some((o) => o.value === v)) return;
  // the native setter plus an event is what lets React forms that hold their own state see the value
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e), 'value')!.set!.call(e, v);
  e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true }));
}

export function FormMemory({ user }: { user: string }) {
  const path = usePathname(); const query = useSearchParams().toString(); const [restored, setRestored] = useState<string[]>([]);
  const sent = useRef<{ form: HTMLFormElement; key: string; draft: string; from: string } | null>(null);
  const where = `${path}?${query}`;
  const filling = useRef(false); // our own restoring is not the person typing
  const typedNow = useRef(new WeakSet<Element>()); // boxes typed in on this visit are never overwritten by an older draft

  const keyOf = (f: HTMLFormElement) => {
    const label = (x: HTMLFormElement) => x.querySelector('button[type=submit],button:not([type])')?.textContent?.trim() ?? '';
    const same = [...document.querySelectorAll('form')].filter((x) => posts(x) && label(x) === label(f));
    const rev = f.querySelector<HTMLInputElement>('[name=expected_revision]')?.value ?? '';
    return `${PREFIX}${user}:${path}?${query}:${label(f)}:${same.indexOf(f)}:${rev}`;
  };

  useEffect(() => {
    const keep = (ev: Event) => {
      const e = ev.target as Field; const f = e.form;
      if (filling.current || !f || !posts(f) || !fields(f).includes(e)) return;
      typedNow.current.add(e);
      const key = keyOf(f); const d = read(key) ?? { at: 0, values: {} };
      if (e.type === 'radio') for (const k of Object.keys(d.values)) if (k.startsWith(`${e.name}=`)) delete d.values[k];
      d.values[slot(e)] = isTick(e) ? e.checked : e.value; d.at = Date.now();
      try { localStorage.setItem(key, JSON.stringify(d)); } catch { /* storage full or blocked: the form still works */ }
    };
    const submit = (ev: Event) => {
      const f = ev.target as HTMLFormElement;
      if (f.closest('.acctpanel')) { for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k); return; } // signing out forgets everything
      if (!posts(f)) return;
      const key = keyOf(f); const draft = localStorage.getItem(key);
      if (!draft) return;
      localStorage.removeItem(key); sent.current = { form: f, key, draft, from: where }; setRestored((r) => r.filter((k) => k !== key));
    };
    // a refused save puts the draft back
    // only a refusal message counts (it is announced); red hints such as "exceeds the balance" are not one
    // a refused save can redraw the form, so find it again by its key: the first form on the page is often another one
    const watch = new MutationObserver(() => { const s = sent.current; if (!s) return; const f = s.form.isConnected ? s.form : [...document.querySelectorAll<HTMLFormElement>('main form')].find((x) => posts(x) && keyOf(x) === s.key); if (f?.querySelector('.err[role=alert], .err[role=status]')) { localStorage.setItem(s.key, s.draft); sent.current = null; } });
    watch.observe(document.body, { subtree: true, childList: true });
    document.addEventListener('input', keep, true); document.addEventListener('change', keep, true); document.addEventListener('submit', submit, true);
    return () => { watch.disconnect(); document.removeEventListener('input', keep, true); document.removeEventListener('change', keep, true); document.removeEventListener('submit', submit, true); };
  }); // re-bound each render so the page address inside is current

  useEffect(() => {
    if (sent.current && sent.current.from !== where) sent.current = null; // saved and moved on
    let gone = false;
    (async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      const done = new Set<HTMLFormElement>(); const found: string[] = [];
      // the page streams in after this component: look for a few seconds, and only fill a form React has taken over
      for (let i = 0; i < 30 && !gone; i++, await wait(100)) {
        for (const f of document.querySelectorAll<HTMLFormElement>('main form')) {
          if (done.has(f) || !posts(f) || !Object.keys(f).some((k) => k.startsWith('__react'))) continue;
          done.add(f);
          const key = keyOf(f); const d = read(key); if (!d) continue;
          let back = 0;
          for (const slotName of Object.keys(d.values)) { // one at a time: a choice can change the list behind the next field
            const e = fields(f).find((x) => slot(x) === slotName); if (!e || typedNow.current.has(e)) continue;
            filling.current = true; fill(e, d.values[slotName]); filling.current = false; back++; await wait(20);
          }
          if (back) { found.push(key); if (!gone) setRestored([...found]); }
        }
      }
    })();
    setRestored([]);
    return () => { gone = true; };
  }, [where, user]); // runs when the page changes, not on every render

  if (!restored.length) return null;
  return <div className="next" role="status">What you had typed here is back. It is not saved yet. <button type="button" className="secondary sm" onClick={() => { restored.forEach((k) => localStorage.removeItem(k)); location.reload(); }}>Clear it</button></div>;
}
