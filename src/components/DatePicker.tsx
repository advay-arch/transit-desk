'use client';
import { useEffect, useRef, useState } from 'react';

const SEL = 'input[type=date], input[type=datetime-local], input[type=month]';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const two = (n: number) => String(n).padStart(2, '0');
const ymd = (y: number, m: number, d: number) => `${y}-${two(m + 1)}-${two(d)}`;
const todayIst = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/** One calendar for every date box. The boxes stay real inputs (typing, form posting and saved drafts are unchanged);
 *  a click on one opens this panel instead of the browser's own picker. */
export function DatePicker() {
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  const [view, setView] = useState({ y: 2000, m: 0 });
  const [value, setValue] = useState('');
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const open = (el: HTMLInputElement) => {
      if (el.disabled || el.readOnly) return;
      const at = el.value || todayIst();
      setValue(el.value); setView({ y: Number(at.slice(0, 4)), m: Number(at.slice(5, 7)) - 1 }); setInput(el);
    };
    const click = (e: MouseEvent) => {
      const t = e.target as Element;
      if (t.matches?.(SEL)) { e.preventDefault(); open(t as HTMLInputElement); }
      else if (!panel.current?.contains(t)) setInput(null);
    };
    const key = (e: KeyboardEvent) => {
      const t = e.target as Element;
      if (e.key === 'Escape') setInput(null);
      else if (t.matches?.(SEL) && (e.key === ' ' || (e.key === 'ArrowDown' && e.altKey))) { e.preventDefault(); open(t as HTMLInputElement); }
    };
    document.addEventListener('click', click, true); document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('click', click, true); document.removeEventListener('keydown', key, true); };
  }, []);

  useEffect(() => {
    const el = panel.current;
    if (!input || !el) return;
    el.showPopover();
    const place = () => {
      if (!input.isConnected) return setInput(null);
      const r = input.getBoundingClientRect(); const h = el.offsetHeight; const w = el.offsetWidth;
      el.style.top = `${r.bottom + h + 8 > innerHeight && r.top > h + 8 ? r.top - h - 6 : r.bottom + 6}px`;
      el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    };
    place();
    addEventListener('scroll', place, true); addEventListener('resize', place);
    return () => { removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, [input, view]);

  if (!input) return null;
  const type = input.type;
  const min = input.min.slice(0, type === 'month' ? 7 : 10), max = input.max.slice(0, type === 'month' ? 7 : 10);
  const off = (s: string) => (!!min && s < min) || (!!max && s > max);
  const write = (v: string, close = true) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
    input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    setValue(v);
    if (close) { setInput(null); input.focus(); }
  };
  const time = value.slice(11, 16) || '09:00';
  const [hh, mm] = time.split(':');
  const pick = (day: string) => (type === 'datetime-local' ? write(`${day}T${time}`, false) : write(day));
  const step = (n: number) => setView(({ y, m }) => (type === 'month' ? { y: y + n, m } : { y: y + Math.floor((m + n) / 12), m: (((m + n) % 12) + 12) % 12 }));
  const lead = (new Date(view.y, view.m, 1).getDay() + 6) % 7; // weeks start on Monday
  const days = new Date(view.y, view.m + 1, 0).getDate();
  const today = todayIst();
  const years = Array.from({ length: 41 }, (_, i) => Number(today.slice(0, 4)) - 30 + i);
  if (!years.includes(view.y)) years.push(view.y);
  const year = <select aria-label="Year" value={view.y} onChange={(e) => setView((v) => ({ ...v, y: Number(e.target.value) }))}>{years.sort().map((y) => <option key={y}>{y}</option>)}</select>;

  return (
    <div ref={panel} popover="manual" className="dp" role="dialog" aria-label="Choose a date">
      <div className="dp-head">
        <button type="button" className="dp-nav" aria-label="Previous" onClick={() => step(-1)}>‹</button>
        {type !== 'month' && <select aria-label="Month" value={view.m} onChange={(e) => setView((v) => ({ ...v, m: Number(e.target.value) }))}>{MONTHS.map((n, i) => <option key={n} value={i}>{n}</option>)}</select>}
        {year}
        <button type="button" className="dp-nav" aria-label="Next" onClick={() => step(1)}>›</button>
      </div>
      {type === 'month' ? (
        <div className="dp-months">{MONTHS.map((n, i) => { const v = `${view.y}-${two(i + 1)}`; return <button type="button" key={n} disabled={off(v)} aria-pressed={v === value} onClick={() => write(v)}>{n.slice(0, 3)}</button>; })}</div>
      ) : (
        <div className="dp-grid">
          {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <span key={d} aria-hidden>{d}</span>)}
          {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
          {Array.from({ length: days }, (_, i) => { const day = ymd(view.y, view.m, i + 1); return (
            <button type="button" key={day} disabled={off(day)} aria-pressed={day === value.slice(0, 10)} aria-current={day === today ? 'date' : undefined}
              aria-label={`${i + 1} ${MONTHS[view.m]} ${view.y}`} onClick={() => pick(day)}>{i + 1}</button>); })}
        </div>
      )}
      {type === 'datetime-local' && <div className="dp-time"><span>Time (24 h)</span>
        <select aria-label="Hour" value={hh} onChange={(e) => write(`${value.slice(0, 10) || today}T${e.target.value}:${mm}`, false)}>{Array.from({ length: 24 }, (_, i) => <option key={i}>{two(i)}</option>)}</select>
        <b>:</b>
        <select aria-label="Minute" value={mm} onChange={(e) => write(`${value.slice(0, 10) || today}T${hh}:${e.target.value}`, false)}>{Array.from({ length: 60 }, (_, i) => <option key={i}>{two(i)}</option>)}</select>
      </div>}
      <div className="dp-foot">
        <button type="button" className="secondary sm" onClick={() => write('')}>Clear</button>
        {type === 'datetime-local'
          ? <button type="button" className="sm" onClick={() => { if (!value) write(`${today}T${time}`); else setInput(null); }}>Done</button>
          : <button type="button" className="sm" disabled={off(today.slice(0, type === 'month' ? 7 : 10))} onClick={() => write(today.slice(0, type === 'month' ? 7 : 10))}>{type === 'month' ? 'This month' : 'Today'}</button>}
      </div>
    </div>
  );
}
