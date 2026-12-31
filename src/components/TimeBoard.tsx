'use client';
import Link from 'next/link';
import { useRef, useState, type ReactNode } from 'react';
import type { CalEvent, EventKind } from '@/lib/calendar';
import { Icon, type IconName } from './Icons';
import { gsap, motionOk, useGSAP } from './motion';

// One colour and one icon per kind of date, so the two never rely on colour alone. Labels match lib/calendar's KIND.
const KIND: Record<EventKind, { label: string; short: string; icon: IconName }> = {
  planned: { label: 'Planned trip', short: 'Trip', icon: 'truck' }, expected_delivery: { label: 'Expected delivery', short: 'ETA', icon: 'pin' },
  actual_delivery: { label: 'Delivered (actual)', short: 'Done', icon: 'check' }, pod_due: { label: 'POD deadline', short: 'POD', icon: 'doc' },
  client_due: { label: 'Client payment due', short: 'Receive', icon: 'in' }, vendor_due: { label: 'Vendor payment due', short: 'Pay', icon: 'out' },
};
const KINDS = Object.keys(KIND) as EventKind[];
const LATE: EventKind[] = ['expected_delivery', 'pod_due', 'client_due', 'vendor_due'];
const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function Ev({ e, cls = 'ev', showDate }: { e: CalEvent; cls?: string; showDate?: boolean }) {
  return <Link href={e.href} className={`${cls} k-${e.kind}`} data-date={e.date} data-kind={e.kind}><Icon name={KIND[e.kind].icon} /><span><span className="evk">{KIND[e.kind].label}{showDate && ` · ${fmtDay(e.date)}`}</span><strong>{e.title}</strong>{e.detail && <small>{e.detail}</small>}</span></Link>;
}

export function TimeBoard({ month, today, view, events, near, hide = [], children }: { month: string; today: string; view: string; events: CalEvent[]; near: CalEvent[]; hide?: string[]; children: ReactNode }) {
  const shownKinds = KINDS.filter((k) => !hide.includes(k)); // no legend entry for money dates this role never sees
  const [off, setOff] = useState<EventKind[]>([]);
  const [day, setDay] = useState(today.startsWith(month) ? today : events[0]?.date ?? `${month}-01`);
  const [more, setMore] = useState<Record<string, boolean>>({});
  const root = useRef<HTMLDivElement>(null);
  const on = (e: CalEvent) => !off.includes(e.kind);
  const shown = events.filter(on);
  const byDay = new Map<string, CalEvent[]>(); for (const e of shown) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
  const first = `${month}-01`; const pad = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(pad).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)]; while (cells.length % 7) cells.push(null);
  const lanes = [
    { key: 'late', title: 'Late', list: near.filter((e) => e.date < today && LATE.includes(e.kind)) },
    { key: 'today', title: 'Today', hint: fmtDay(today), list: near.filter((e) => e.date === today) },
    { key: 'soon', title: 'Next 7 days', list: near.filter((e) => e.date > today) },
  ];

  useGSAP(() => { if (motionOk()) gsap.from('.lane', { y: 10, duration: 0.26, ease: 'power3.out', stagger: 0.05, clearProps: 'transform' }); }, { scope: root });
  useGSAP(() => { if (motionOk()) gsap.fromTo('.dayrow', { x: 8, opacity: 0.4 }, { x: 0, opacity: 1, duration: 0.2, ease: 'power3.out', stagger: 0.025, clearProps: 'all' }); }, { dependencies: [day, off], scope: root });

  return (<div ref={root}>
    <div className="lanes">{lanes.map((l) => { const list = l.list.filter(on); const all = more[l.key]; return (
      <section key={l.key} className={`lane lane-${l.key}${list.length ? '' : ' clear'}`} aria-label={l.title}><header><h3>{l.title}</h3><span className="n">{list.length}</span><p>{l.hint}</p></header>
        {list.length ? <ul>{(all ? list : list.slice(0, 3)).map((e, i) => <li key={i}><Ev e={e} cls="laneev" showDate={l.key !== 'today'} /></li>)}</ul> : <p className="none">Nothing {l.key === 'late' ? 'is late' : 'scheduled'}.</p>}
        {list.length > 3 && <button type="button" className="linkish" aria-expanded={!!all} onClick={() => setMore((m) => ({ ...m, [l.key]: !all }))}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
      </section>); })}</div>
    {children}
    <div className={`cal cal-${view}`}>
      <div className="cal-main">
      <div className="cal-gridwrap">
        <div className="scrollx"><table className="calgrid" aria-label="Month"><thead><tr>{WEEK.map((w) => <th key={w} scope="col">{w}</th>)}</tr></thead><tbody>
          {Array.from({ length: cells.length / 7 }, (_, r) => <tr key={r}>{cells.slice(r * 7, r * 7 + 7).map((c, i) => { const es = c ? byDay.get(c) ?? [] : []; return (
            <td key={i} className={[c === today && 'today', c === day && 'sel'].filter(Boolean).join(' ')}>{c && <>
              <button type="button" className="dn" aria-pressed={c === day} aria-label={`${fmtDay(c)}, ${es.length} entries`} onClick={() => setDay(c)}>{Number(c.slice(8))}</button>
              <ul>{es.slice(0, 3).map((e, n) => <li key={n}><Link href={e.href} className={`mini k-${e.kind}`} title={`${KIND[e.kind].label}: ${e.title}`}><Icon name={KIND[e.kind].icon} /><span><span className="sr-only">{KIND[e.kind].label}: </span>{e.title}</span></Link></li>)}</ul>
              {es.length > 3 && <button type="button" className="linkish more" onClick={() => setDay(c)}>+{es.length - 3} more</button>}</>}</td>); })}</tr>)}</tbody></table></div>
      </div>
      <div className="cal-agendawrap">{[...byDay.entries()].map(([d, es]) => <section key={d} aria-label={fmtDay(d)} className={d === today ? 'agday today' : 'agday'}><h3>{fmtDay(d)}{d === today && ' · today'}</h3><ul className="plainlist">{es.map((e, n) => <li key={n}><Ev e={e} /></li>)}</ul></section>)}
        {!byDay.size && <p className="empty">No dated entries to show for this month.</p>}</div>
      </div>
      <div className="calside">
        <div className="legend" role="group" aria-label="Show or hide kinds of date">{shownKinds.map((k) => <button key={k} type="button" className={`k-${k}`} aria-pressed={!off.includes(k)} onClick={() => setOff((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k]))}><Icon name={KIND[k].icon} />{KIND[k].label}<span>{events.filter((e) => e.kind === k).length}</span></button>)}</div>
        <aside className="daypanel" aria-live="polite" aria-label="Selected day"><h3>{fmtDay(day)}{day === today && ' · today'}</h3>
          {(byDay.get(day) ?? []).length ? <ul>{byDay.get(day)!.map((e, n) => <li key={day + n} className="dayrow"><Ev e={e} cls="laneev" /></li>)}</ul> : <p className="none">Nothing on this day. Pick a date in the month.</p>}</aside>
      </div>
    </div>
  </div>);
}
