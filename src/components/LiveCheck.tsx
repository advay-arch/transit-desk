'use client';
import { useEffect } from 'react';
import { MASTERS, parseInput, GSTIN_RE, IFSC_RE, PHONE_RE } from '@/lib/masters/registry';
import { rupeesToPaise } from '@/lib/money';

// Says what is wrong with a box as it is typed, in every form. The server still decides on save.
// Master forms (data-master) use the very rules the server uses; other forms are judged by the box's name and keyboard type.
type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const PAUSE = 500;

export function problem(name: string, value: string, inputMode: string): string {
  const v = value.trim(); if (!v) return '';
  const n = name.toLowerCase();
  if (/email/.test(n)) return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? '' : 'Enter a valid email address';
  if (/mobile|phone/.test(n)) return PHONE_RE.test(v) ? '' : 'Enter a valid 10-digit Indian mobile number';
  if (/(^|_)pan$/.test(n)) return /^[A-Z]{5}\d{4}[A-Z]$/.test(v) ? '' : 'Enter a valid PAN (e.g. ABCDE1234F)';
  if (/(^|_)gstin$/.test(n)) return GSTIN_RE.test(v.toUpperCase()) ? '' : 'Enter a valid 15-character GSTIN';
  if (/ifsc$/.test(n)) return IFSC_RE.test(v.toUpperCase()) ? '' : 'Enter a valid IFSC (e.g. HDFC0001234)';
  if (/account_(no|number)$/.test(n)) return /^\d{6,24}$/.test(v) ? '' : 'Digits only (6 to 24)';
  if (inputMode === 'numeric') return /^\d+$/.test(v) ? '' : 'Enter a whole number';
  if (inputMode === 'decimal') {
    if (rupeesToPaise(v) === null) return 'Enter a number (up to 2 decimals)';
    if (/_pct$/.test(n) && Number(v.replace(/,/g, '')) > 100) return 'Percentage cannot exceed 100';
  }
  return '';
}

function masterErrors(f: HTMLFormElement): Record<string, string> {
  const def = MASTERS[f.dataset.master ?? '']; if (!def) return {};
  const raw: Record<string, string> = {}; const bank: Record<string, string> = {};
  for (const [k, v] of new FormData(f)) if (typeof v === 'string') { if (k.startsWith('bank.')) bank[k.slice(5)] = v; else raw[k] = v; }
  const { values, errors } = parseInput(def, raw, { editing: false });
  const out: Record<string, string> = { ...def.validate?.(values, { editing: false }), ...errors };
  if (Object.keys(bank).length) for (const [k, m] of Object.entries(parseInput(MASTERS.vendor_bank, bank, { editing: false }).errors)) out[`bank.${k}`] = m;
  return out;
}

export function LiveCheck() {
  useEffect(() => {
    const touched = new Set<Field>(); const notes = new WeakMap<Field, HTMLElement>(); const timers = new Map<Field, number>();
    let pressing = false; let held: Field | null = null;
    const show = (e: Field, msg: string) => {
      let note = notes.get(e);
      // the server's message for this box is out of date once the box has been checked here
      e.closest('.field')?.classList.add('checked');
      e.setAttribute('aria-invalid', msg ? 'true' : 'false');
      if (!msg) { note?.remove(); notes.delete(e); return; }
      if (!note || !note.isConnected) {
        note = document.createElement('small'); note.className = 'err live'; note.setAttribute('aria-live', 'polite');
        const box = e.closest('.field'); if (box) box.append(note); else (e.closest('label') ?? e).after(note);
        notes.set(e, note);
      }
      if (note.textContent !== msg) note.textContent = msg;
    };
    const check = (e: Field) => {
      if (!e.isConnected || !e.form) { touched.delete(e); return; }
      // a message appearing under the box pushes the page down: mid-click that would move Save out from under the pointer
      if (pressing) { held = e; return; }
      const master = masterErrors(e.form);
      // one change can clear or cause another box's problem (ticking GST registered), so re-judge every box already typed in
      for (const x of [...touched].filter((t) => t.form === e.form)) {
        const native = x.validity.valid ? '' : x.validity.valueMissing ? 'Required' : x.validationMessage;
        show(x, native || (x.form!.dataset.master ? master[x.name] ?? '' : problem(x.name, x.value, x.inputMode)));
      }
    };
    const field = (ev: Event) => {
      const e = ev.target as Field;
      return (e instanceof HTMLInputElement || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement) && e.form && e.name && !['hidden', 'file', 'submit', 'button', 'password'].includes(e.type) ? e : null;
    };
    const typed = (ev: Event) => {
      const e = field(ev); if (!e) return; touched.add(e);
      window.clearTimeout(timers.get(e));
      // already flagged: follow each keystroke so it clears the moment it is right; otherwise wait for a pause so a half-typed value is not shouted at
      if (ev.type === 'change' || notes.has(e)) check(e); else timers.set(e, window.setTimeout(() => check(e), PAUSE));
    };
    const left = (ev: Event) => { const e = field(ev); if (e && touched.has(e)) { window.clearTimeout(timers.get(e)); check(e); } };
    // on save and on reset the server's word replaces ours, including what only it can know (a name already taken)
    const reset = (ev: Event) => {
      for (const x of touched) if (x.form === ev.target) { notes.get(x)?.remove(); touched.delete(x); x.removeAttribute('aria-invalid'); window.clearTimeout(timers.get(x)); }
      (ev.target as HTMLElement).querySelectorAll('.field.checked').forEach((b) => b.classList.remove('checked'));
    };
    const down = () => { pressing = true; };
    const up = () => { pressing = false; window.setTimeout(() => { if (held) { const e = held; held = null; check(e); } }, 0); }; // after the click itself
    const on: [string, (ev: Event) => void][] = [['input', typed], ['change', typed], ['focusout', left], ['reset', reset], ['submit', reset], ['pointerdown', down], ['pointerup', up], ['pointercancel', up]];
    on.forEach(([t, f]) => document.addEventListener(t, f, true));
    return () => { on.forEach(([t, f]) => document.removeEventListener(t, f, true)); timers.forEach((t) => window.clearTimeout(t)); };
  }, []);
  return null;
}
