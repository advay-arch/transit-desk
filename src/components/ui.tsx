import Link from 'next/link';
import type { ReactNode } from 'react';

/** Revamp page heading: title, one-line purpose, optional action. */
export function PageHead({ title, desc, action }: { title: string; desc?: string; action?: ReactNode }) {
  return <div className="heading"><div><h2>{title}</h2>{desc && <p className="sub">{desc}</p>}</div>{action && <div className="head-action">{action}</div>}</div>;
}
/** Key figures strip (revamp "stats"). */
export function Stats({ items }: { items: { label: string; value: ReactNode; hint?: string }[] }) {
  return <div className="stats" role="list">{items.map((i) => <div key={i.label} role="listitem">{i.label}<strong>{i.value}</strong>{i.hint && <small>{i.hint}</small>}</div>)}</div>;
}
export function Pill({ tone, children }: { tone?: 'good' | 'warn' | 'bad' | 'due'; children: ReactNode }) { return <span className={`pill ${tone ?? ''}`}>{children}</span>; }
export function Panel({ title, sub, action, children }: { title: string; sub?: string; action?: ReactNode; children: ReactNode }) {
  return <section className="panel"><div className="panelhead"><div><h3>{title}</h3>{sub && <p className="sub">{sub}</p>}</div>{action}</div>{children}</section>;
}
/** Band card: each row is a link to the exact list it counts. */
export function BandCard({ title, basis, rows, active }: { title: string; basis: string; rows: { href: string; label: string; n: string | number; value?: string | null; on?: boolean }[]; active?: boolean }) {
  return <section className={`panel bandcard ${active ? 'on' : ''}`}><h3>{title}</h3><p className="sub">{basis}</p>{rows.map((r) => <Link key={r.href} href={r.href} className="bitem" aria-current={r.on ? 'true' : undefined}><span>{r.label}</span><span>{r.n}</span><span>{r.value ?? ''}</span></Link>)}</section>;
}
