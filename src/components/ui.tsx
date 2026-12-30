import Link from 'next/link';
import type { ReactNode } from 'react';
import { Icon } from './Icons';

/** Page heading. `meta` is facts about this record; `desc` (explanatory text) is accepted but not shown: no subheaders anywhere. */
export function PageHead({ title, meta, action }: { title: string; desc?: string; meta?: ReactNode; action?: ReactNode }) {
  return <div className="heading"><div><h2>{title}</h2>{meta && <p className="meta">{meta}</p>}</div>{action && <div className="head-action">{action}</div>}</div>;
}
/** Process arrows, as on the dashboard. A queue glows red while it has work and turns green at zero; `info` is a plain count. Clicking the chosen arrow clears it. */
export function Flow({ label, steps }: { label: string; steps: { href: string; label: string; n: number; info?: boolean; on?: boolean }[] }) {
  return <nav className="flow noprint" aria-label={label}><ol>{steps.map((s) => <li key={s.label} className={`${s.info ? 'info' : s.n ? 'todo' : 'done'}${s.on ? ' on' : ''}`}>
    <Link href={s.href} scroll={false} aria-current={s.on ? 'true' : undefined}>{!s.info && !s.n ? <><Icon name="check" /><span className="sr-only">0 </span></> : <strong>{s.n}</strong>}<span>{s.label}</span></Link></li>)}</ol></nav>;
}
/** Key figures strip (revamp "stats"). */
export function Stats({ items }: { items: { label: string; value: ReactNode; hint?: string }[] }) {
  return <div className="stats" role="list">{items.map((i) => <div key={i.label} role="listitem">{i.label}<strong>{i.value}</strong>{i.hint && <small>{i.hint}</small>}</div>)}</div>;
}
export function Pill({ tone, children }: { tone?: 'good' | 'warn' | 'bad' | 'due'; children: ReactNode }) { return <span className={`pill ${tone ?? ''}`}>{children}</span>; }
export function Panel({ title, meta, action, children }: { title: string; sub?: string; meta?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section className="panel"><div className="panelhead"><div><h3>{title}</h3>{meta && <p className="meta">{meta}</p>}</div>{action}</div>{children}</section>;
}
/** Summary tiles that are also the filter: each is a link to exactly what it counts. */
export function Tiles({ label, items }: { label: string; items: { href: string; label: string; n: ReactNode; value?: string | null; on?: boolean }[] }) {
  return <nav className="tiles" aria-label={label}>{items.map((i) => <Link key={i.href} href={i.href} className="bitem" scroll={false} aria-current={i.on ? 'true' : undefined}><span>{i.label}</span><span>{i.n}</span>{i.value && <span>{i.value}</span>}</Link>)}</nav>;
}
