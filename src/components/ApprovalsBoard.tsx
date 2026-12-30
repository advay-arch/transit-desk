'use client';
import Link from 'next/link';
import { useRef, useState } from 'react';
import { Icon, type IconName } from './Icons';
import { Flip, gsap, motionOk, useGSAP } from './motion';

export interface Card { label: string; n: number; href: string; group: 'approval' | 'blocker' | 'overdue' | 'hold' | 'task' | 'summary'; records: { href: string; title: string; sub?: string }[] }
const GROUP: Record<Card['group'], { name: string; icon: IconName }> = {
  blocker: { name: 'Blocked', icon: 'alert' }, overdue: { name: 'Overdue', icon: 'clock' }, hold: { name: 'On hold', icon: 'pause' },
  approval: { name: 'Approval', icon: 'check' }, task: { name: 'To do', icon: 'flag' }, summary: { name: 'Summary', icon: 'doc' },
};
// Empty queues fold into one card per area of work, so two dozen zeroes don't fill the screen.
const AREAS: { name: string; icon: IconName; match: RegExp }[] = [
  { name: 'Trips', icon: 'truck', match: /^\/(trips|approvals\?queue=trip)/ }, { name: 'Advances', icon: 'money', match: /^\/(advances|approvals\?queue=adv)/ },
  { name: 'Billing and payments', icon: 'doc', match: /^\/(billing|overdue|settlements|imports|approvals\?queue=money)/ }, { name: 'Team and records', icon: 'data', match: /./ },
];
const areaOf = (href: string) => AREAS.findIndex((a) => a.match.test(href));
const ORDER: Card['group'][] = ['blocker', 'overdue', 'hold', 'approval', 'task', 'summary'];
const FILTERS: { key: string; label: string; groups: Card['group'][] }[] = [
  { key: 'all', label: 'Everything', groups: ORDER }, { key: 'approval', label: 'To approve', groups: ['approval'] },
  { key: 'urgent', label: 'Blocked and overdue', groups: ['blocker', 'overdue', 'hold'] }, { key: 'task', label: 'To do', groups: ['task'] },
];

function ActionCard({ c }: { c: Card }) {
  return (<article className={`acard g-${c.group}`} data-flip-id={c.label}>
    <Link href={c.href} className={`workcard ${c.group}`}><strong>{c.n}</strong><span>{c.label}</span><span className="go"><Icon name={GROUP[c.group].icon} />{GROUP[c.group].name}</span></Link>
    {c.records.length > 0 && <ul className="recs" aria-label={`${c.label}: first records`}>{c.records.map((r, n) => <li key={r.href + r.title + n}><Link href={r.href}><b>{r.title}</b>{r.sub && <span>{r.sub}</span>}<i aria-hidden>→</i></Link></li>)}</ul>}
  </article>);
}

export function ApprovalsBoard({ items }: { items: Card[] }) {
  const [filter, setFilter] = useState('all');
  const root = useRef<HTMLDivElement>(null); const state = useRef<ReturnType<typeof Flip.getState> | null>(null);
  const open = items.filter((i) => i.n > 0 && i.group !== 'summary').sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group));
  const quiet = items.filter((i) => i.n === 0 && i.group !== 'summary'); const sums = items.filter((i) => i.group === 'summary');
  const shown = FILTERS.find((f) => f.key === filter)!.groups;

  // A short first reveal (position only, so content is never hidden), then Flip so cards travel when the filter changes.
  useGSAP(() => { if (motionOk()) gsap.from('.board .acard', { y: 28, rotationX: -22, transformPerspective: 900, transformOrigin: '50% 0', duration: 0.5, ease: 'power3.out', stagger: { amount: 0.28 }, clearProps: 'transform' }); }, { scope: root });
  useGSAP(() => {
    if (!state.current || !motionOk()) return;
    Flip.from(state.current, { duration: 0.28, ease: 'power3.out', absolute: false, onEnter: (els) => gsap.fromTo(els, { opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1, duration: 0.22, ease: 'power3.out' }) });
    state.current = null;
  }, { dependencies: [filter], scope: root });
  const pick = (key: string) => { if (key === filter) return; if (motionOk()) state.current = Flip.getState(root.current!.querySelectorAll('.acard')); setFilter(key); };

  const track = useRef<HTMLDivElement>(null);
  const turn = (dir: 1 | -1) => track.current?.scrollBy({ left: dir * 316, behavior: motionOk() ? 'smooth' : 'auto' });

  return (<div ref={root}>
    <h3 id="next" className="sectionhead">Needs your action</h3>
    {open.length > 0 ? <>
      <div className="chips" role="group" aria-label="Filter cards">{FILTERS.map((f) => { const n = open.filter((i) => f.groups.includes(i.group)).reduce((s, i) => s + i.n, 0);
        return <button key={f.key} type="button" className="chip" aria-pressed={filter === f.key} onClick={() => pick(f.key)}>{f.label}<span>{n}</span></button>; })}</div>
      <div className="board">{open.map((i) => <div key={i.label} hidden={!shown.includes(i.group)}><ActionCard c={i} /></div>)}</div>
      {!open.some((i) => shown.includes(i.group)) && <p className="empty" role="status">Nothing waiting under this filter.</p>}
    </> : <p className="empty" role="status"><strong>You are all caught up.</strong> Nothing is waiting on you right now.</p>}
    {sums.length > 0 && <section className="carousel" aria-labelledby="sums">
      <div className="carouselhead"><h3 id="sums" className="sectionhead">At a glance</h3><div>
        <button type="button" className="secondary" aria-label="Summaries: previous cards" onClick={() => turn(-1)}><Icon name="left" /></button>
        <button type="button" className="secondary" aria-label="Summaries: next cards" onClick={() => turn(1)}><Icon name="right" /></button></div></div>
      <div ref={track} className="carousel-track" tabIndex={0} role="group" aria-label="Summary cards">{sums.map((i) => <div key={i.label}><ActionCard c={i} /></div>)}</div>
    </section>}
    {quiet.length > 0 && <section aria-labelledby="clear-h" className="clear"><h3 id="clear-h" className="sectionhead">All clear</h3><div className="cleargrid">{AREAS.map((area, n) => { const list = quiet.filter((i) => areaOf(i.href) === n); return list.length > 0 && (
      <details key={area.name} className="later clearcard"><summary><span className="tick"><Icon name={area.icon} /></span><strong>{area.name}</strong><span className="muted">{list.length} queue{list.length === 1 ? '' : 's'} clear</span></summary>
        <ul className="plainlist">{list.map((i) => <li key={i.label}><Link href={i.href}>{i.label}</Link><span className="badge good">0</span></li>)}</ul></details>); })}</div></section>}
  </div>);
}
