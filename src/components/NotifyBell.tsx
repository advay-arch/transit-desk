'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
// Polls the unread count; when it rises and sound is on, plays one short tone. Sound is a per-browser choice and starts off.
export function NotifyBell({ initial }: { initial: number }) {
  const [n, setN] = useState(initial); const [sound, setSound] = useState(false); const last = useRef(initial);
  useEffect(() => { setSound(localStorage.getItem('td_sound') === 'on'); }, []);
  useEffect(() => {
    const tick = async () => {
      try { const r = await fetch('/api/notifications', { cache: 'no-store' }); if (!r.ok) return; const { unread } = await r.json();
        if (unread > last.current && localStorage.getItem('td_sound') === 'on') beep(); last.current = unread; setN(unread); } catch { /* offline: try again next tick */ }
    };
    const t = setInterval(tick, 30000); return () => clearInterval(t);
  }, []);
  const toggle = () => { const v = !sound; setSound(v); localStorage.setItem('td_sound', v ? 'on' : 'off'); if (v) beep(); };
  return <span className="bell"><Link href="/notifications" aria-label={`Notifications, ${n} unread`}>Inbox{n > 0 && <span className="count" aria-hidden>{n}</span>}</Link>
    <button type="button" className="linkish" aria-pressed={sound} onClick={toggle} title="Play a sound for new notifications">Sound {sound ? 'on' : 'off'}</button></span>;
}
function beep() { try { const c = new AudioContext(); const o = c.createOscillator(); const g = c.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(0.08, c.currentTime); g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.25); o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 0.25); } catch { /* no audio available */ } }
