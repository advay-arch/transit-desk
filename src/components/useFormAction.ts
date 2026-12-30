'use client';
import { useActionState, useEffect, useRef } from 'react';
import type { FormState } from '@/lib/server';

/** useActionState plus a form ref. React 19 clears a form after every action; when the save is refused, put back what the person typed and ticked. */
export function useFormAction(action: (s: FormState, fd: FormData) => Promise<FormState>) {
  const ref = useRef<HTMLFormElement>(null); const sent = useRef<FormData | null>(null);
  const [state, formAction, pending] = useActionState(async (prev: FormState, fd: FormData) => { sent.current = fd; return action(prev, fd); }, undefined);
  useEffect(() => {
    const fd = sent.current;
    if (!state || state.ok || !fd || !ref.current) return;
    for (const el of ref.current.elements as unknown as HTMLInputElement[]) {
      if (!el.name || el.disabled || ['hidden', 'file', 'submit', 'button'].includes(el.type)) continue;
      if (el.type === 'checkbox' || el.type === 'radio') el.checked = fd.getAll(el.name).includes(el.value);
      else if (typeof fd.get(el.name) === 'string') el.value = fd.get(el.name) as string;
    }
  }, [state]);
  return [state, formAction, pending, ref] as const;
}
