'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Icon, type IconName } from './Icons';
import { NavLink } from './NavLink';
import { gsap, motionOk } from './motion';

export interface NavItem { href: string; label: string; exact?: boolean; head?: string; depth?: number }
export interface NavSection { title: string; icon: IconName; items: NavItem[] }
const holds = (p: string) => (i: NavItem) => { const h = i.href.split('?')[0]; return i.exact ? p === h : p === h || p.startsWith(h + '/') || (h === '/time' && p === '/'); };

/** One open section at a time (Home, Operations, Finance, Settings), in the order work moves, plus a "Find a page" filter.
 *  On narrow screens a "Menu" button opens the same links as a panel; it closes after navigating or on Escape. */
export function SideNav({ sections }: { sections: NavSection[] }) {
  const p = usePathname(); const router = useRouter(); const root = useRef<HTMLElement>(null);
  const active = sections.find((s) => s.items.some(holds(p)))?.title;
  const [menu, setMenu] = useState(false); const [open, setOpen] = useState(active ?? sections[0]?.title ?? ''); const [q, setQ] = useState('');
  useEffect(() => { setMenu(false); setQ(''); if (active) setOpen(active); }, [p, active]);
  useEffect(() => { if (!menu) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [menu]);
  // The account menu is a native <details> in the header; close it on an outside click or Escape.
  useEffect(() => {
    const close = (e: Event) => { const d = document.querySelector<HTMLDetailsElement>('details.acct[open]'); if (d && (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !d.contains(e.target as Node))) d.open = false; };
    document.addEventListener('click', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', close); };
  }, []);
  const toggle = (title: string) => {
    const next = open === title ? '' : title; setOpen(next);
    // Only a user's own open animates; arriving on a page never does.
    if (next && motionOk()) requestAnimationFrame(() => gsap.fromTo(root.current!.querySelectorAll(`[data-section="${next}"] a`), { x: -6, opacity: 0 }, { x: 0, opacity: 1, duration: 0.18, ease: 'power3.out', stagger: 0.018, clearProps: 'all' }));
  };
  const term = q.trim().toLowerCase();
  const found = term ? sections.flatMap((s) => s.items).filter((i, n, all) => i.label.toLowerCase().includes(term) && all.findIndex((x) => x.href === i.href) === n) : [];
  return (
    <nav ref={root} className="side" aria-label="Main" data-open={menu}>
      <div className="sidehead"><h1>Transit Desk</h1><button type="button" className="menu-toggle secondary sm" aria-expanded={menu} aria-controls="sidebody" onClick={() => setMenu((o) => !o)}>{menu ? 'Close menu' : 'Menu'}</button></div>
      <div id="sidebody" className="sidebody">
        <form className="navfind" onSubmit={(e) => { e.preventDefault(); if (found[0]) router.push(found[0].href); }}><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a page" aria-label="Find a page" /></form>
        {term ? <div className="found">{found.length ? found.map((i) => <Link key={i.href} href={i.href}>{i.label}</Link>) : <p>No page matches.</p>}</div> : <>
          {sections.map((s) => { const isOpen = open === s.title; return (
            <div key={s.title} className={`navgroup${isOpen ? '' : ' closed'}`} data-section={s.title}>
              <button type="button" aria-expanded={isOpen} onClick={() => toggle(s.title)}><Icon name={s.icon} /><span>{s.title}</span></button>
              <div className="items"><div>{s.items.map((i) => <div key={i.href} className={i.depth ? 'sub' : undefined}>{i.head && <p className="navhead">{i.head}</p>}<NavLink href={i.href} exact={i.exact}>{i.label}</NavLink></div>)}</div></div>
            </div>); })}
        </>}
      </div>
    </nav>
  );
}
