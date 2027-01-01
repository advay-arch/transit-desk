'use client';
import { useActionState, useEffect, useRef, useState, type FormEvent } from 'react';
import type { FormState } from '@/lib/server';

/** useActionState plus a form ref. React 19 clears a form after every action; when the save is refused, put back what the person typed, ticked and attached. */
export function useFormAction(action: (s: FormState, fd: FormData) => Promise<FormState>) {
  const ref = useRef<HTMLFormElement>(null); const sent = useRef<FormData | null>(null);
  const [state, formAction, pending] = useActionState(async (prev: FormState, fd: FormData) => { sent.current = fd; return action(prev, fd); }, undefined);
  useEffect(() => {
    const fd = sent.current;
    if (!state || state.ok || !fd || !ref.current) return;
    for (const el of ref.current.elements as unknown as HTMLInputElement[]) {
      if (!el.name || el.disabled || ['hidden', 'submit', 'button'].includes(el.type)) continue;
      if (el.type === 'file') { // a file box cannot be given a path, but it can be handed the same file again
        const chosen = fd.getAll(el.name).filter((x): x is File => x instanceof File && x.size > 0);
        if (chosen.length) { const dt = new DataTransfer(); chosen.forEach((x) => dt.items.add(x)); el.files = dt.files; }
        continue;
      }
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = fd.getAll(el.name).includes(el.value);
      else if (typeof fd.get(el.name) === 'string') el.value = fd.get(el.name) as string;
    }
  }, [state]);
  return [state, formAction, pending, ref] as const;
}

/** A phone photo of a document is several MB and one save carries about 4 MB, so large pictures are scaled down as they are chosen. */
async function shrink(input: HTMLInputElement) {
  const file = input.files?.[0];
  if (!file || !/^image\/(png|jpeg)$/.test(file.type) || file.size < 700 * 1024) return;
  try {
    const img = await createImageBitmap(file); const k = Math.min(1, 2000 / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.82));
    if (!blob || blob.size >= file.size || input.files?.[0] !== file) return;
    const dt = new DataTransfer(); dt.items.add(new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' })); input.files = dt.files;
  } catch { /* unreadable picture: it goes as chosen and the server says what is wrong */ }
}

/** For every form that can carry files: pictures are scaled as they are chosen, and a save too big for the host is stopped with a reason. */
export function useFiles() {
  const [tooBig, setTooBig] = useState('');
  const onChange = (ev: FormEvent<HTMLFormElement>) => { const t = ev.target as unknown as HTMLInputElement; if (t.type === 'file') { setTooBig(''); void shrink(t); } };
  const onSubmit = (ev: FormEvent<HTMLFormElement>) => {
    // shortcut: the host accepts about 4 MB per save; larger files need an upload straight to the file store.
    const bytes = [...ev.currentTarget.querySelectorAll<HTMLInputElement>('input[type=file]')].reduce((n, i) => n + (i.files?.[0]?.size ?? 0), 0);
    const big = bytes > 4 * 1024 * 1024;
    setTooBig(big ? `The chosen files add up to ${(bytes / 1048576).toFixed(1)} MB and one save can carry 4 MB. Choose smaller files.` : '');
    if (big) ev.preventDefault();
  };
  return { tooBig, onChange, onSubmit };
}
