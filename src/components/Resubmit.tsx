'use client';
import { useEffect, useRef } from 'react';
import { fill } from './FormMemory';
import type { Again } from '@/lib/again';

/** Put inside a form: when that form was turned down, it opens again with what was entered and why it came back. */
export function Resubmit({ again, kind }: { again: Again | null | undefined; kind: string }) {
  const ref = useRef<HTMLDivElement>(null); const on = again?.kind === kind ? again : null;
  useEffect(() => {
    const form = ref.current?.closest('form'); if (!on || !form) return;
    for (const [k, v] of Object.entries(on.values)) { const e = form.elements.namedItem(k); if (e instanceof HTMLInputElement || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement) fill(e, v); }
    for (let d = form.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true;
    form.scrollIntoView({ block: 'center' });
  }, []); // once, on arrival: never over what the person types next
  return on ? <div ref={ref} className="blocker" role="status"><strong>This was turned down{on.why ? `: ${on.why}` : '.'}</strong> Correct it below and send it again.</div> : null;
}
