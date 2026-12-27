import Link from 'next/link';
import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { calendarMonth, KIND, type CalEvent } from '@/lib/calendar';
import { istDate } from '@/lib/time';
import { PageHead, Panel } from '@/components/ui';

const WEEK = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const shift = (m: string, n: number) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 1 + n, 1)); return d.toISOString().slice(0, 7); };
const fmtDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function Ev({ e }: { e: CalEvent }) {
  return <Link href={e.href} className={`ev ev-${KIND[e.kind].state}`} data-date={e.date} data-kind={e.kind}><span className="evk">{KIND[e.kind].label}</span> <strong>{e.title}</strong>{e.detail && <small>{e.detail}</small>}</Link>;
}

export default async function CalendarPage({ searchParams }: { searchParams: Promise<{ month?: string; view?: string }> }) {
  const sp = await searchParams; const today = istDate(new Date());
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? '') ? sp.month! : today.slice(0, 7);
  const view = sp.view === 'grid' || sp.view === 'agenda' ? sp.view : 'auto';
  const d = await runOrDenied((db, a) => calendarMonth(db, a, month, today));
  if (!d) return <Denied />;
  const byDay = new Map<string, CalEvent[]>(); for (const e of d.events) byDay.set(e.date, [...(byDay.get(e.date) ?? []), e]);
  const first = `${month}-01`; const pad = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  const cells: (string | null)[] = [...Array(pad).fill(null), ...Array.from({ length: days }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`)]; while (cells.length % 7) cells.push(null);
  const title = new Date(`${first}T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const q = (m: string, v = sp.view) => `/calendar?month=${m}${v ? `&view=${v}` : ''}`;
  return (<>
    <PageHead title="Calendar" desc="Planned trips, expected and actual deliveries, POD deadlines and payment due dates you are permitted to see. Each entry opens its record." />
    <div className="toolbar" role="navigation" aria-label="Calendar controls"><Link className="btn secondary" href={q(shift(month, -1))}>← Previous</Link><strong aria-live="polite">{title}</strong><Link className="btn secondary" href={q(shift(month, 1))}>Next →</Link><Link className="btn secondary" href={q(today.slice(0, 7))}>Today</Link>
      <span className="muted">View:</span> {[['auto', 'Automatic'], ['grid', 'Month'], ['agenda', 'Agenda']].map(([k, l]) => <Link key={k} href={q(month, k === 'auto' ? undefined : k)} aria-current={view === k ? 'page' : undefined} className="btn secondary">{l}</Link>)}</div>
    <ul className="legend" aria-label="What the labels mean">{(Object.keys(KIND) as (keyof typeof KIND)[]).map((k) => <li key={k} className={`ev-${KIND[k].state}`}><span className="evk">{KIND[k].label}</span></li>)}</ul>
    <p className="muted">“Planned” and “Expected” are forecasts (expected = trip date + the route’s transit days, shown only until a delivery is recorded). “Delivered (actual)” is a recorded date. Deadlines come from the POD and credit-day rules.</p>
    {d.missingDate && <div className={d.missingDate.count ? 'next' : 'card'} role="status"><strong>{d.missingDate.count}</strong> sent invoice{d.missingDate.count === 1 ? '' : 's'} with no client-booked date. They have no due date, so they are not on the calendar. <Link href={d.missingDate.href}>Open the missing-date queue →</Link></div>}
    <div className={`cal cal-${view}`}>
      <div className="cal-gridwrap scrollx"><table className="calgrid" aria-label={`Month of ${title}`}><thead><tr>{WEEK.map((w) => <th key={w} scope="col">{w}</th>)}</tr></thead><tbody>
        {Array.from({ length: cells.length / 7 }, (_, r) => <tr key={r}>{cells.slice(r * 7, r * 7 + 7).map((c, i) => <td key={i} className={c === today ? 'today' : ''}>{c && <><span className="dn">{Number(c.slice(8))}</span><ul>{(byDay.get(c) ?? []).map((e, n) => <li key={n}><Ev e={e} /></li>)}</ul></>}</td>)}</tr>)}</tbody></table></div>
      <div className="cal-agendawrap">{[...byDay.entries()].map(([day, es]) => <section key={day} aria-label={fmtDay(day)} className={day === today ? 'agday today' : 'agday'}><h3>{fmtDay(day)}{day === today && ' · today'}</h3><ul className="plainlist">{es.map((e, n) => <li key={n}><Ev e={e} /></li>)}</ul></section>)}
        {!byDay.size && <Panel title="Nothing scheduled"><p className="muted">No dated events in {title} for your role.</p></Panel>}</div>
    </div>
  </>);
}
