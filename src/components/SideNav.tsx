'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { currentHref } from '@/lib/nav';
import { Icon, type IconName } from './Icons';
import { NavLink } from './NavLink';
import { gsap, motionOk, useGSAP } from './motion';

export interface NavItem { href: string; label: string; exact?: boolean; icon?: IconName }
/** `flat` sections put each page in the sidebar; the others get one sidebar entry and a row of pages above the content. */
export interface NavSection { title: string; icon: IconName; items: NavItem[]; flat?: boolean }

function useHere(sections: NavSection[]) {
  const p = usePathname(); const here = currentHref(sections.flatMap((s) => s.items), p, useSearchParams());
  return { p, here, area: sections.find((s) => s.items.some((i) => i.href === here)) };
}

/** A short list of areas plus a "Find a page" filter. On narrow screens a "Menu" button opens it; it closes after navigating or on Escape. */
export function SideNav({ sections }: { sections: NavSection[] }) {
  const router = useRouter(); const root = useRef<HTMLElement>(null);
  const { p, here, area } = useHere(sections);
  const [menu, setMenu] = useState(false); const [q, setQ] = useState('');
  useEffect(() => { setMenu(false); setQ(''); const d = document.querySelector<HTMLDetailsElement>('details.acct[open]'); if (d) d.open = false; }, [p, here]);
  useEffect(() => { if (!menu) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [menu]);
  // The account menu is a native <details> in the header; close it on an outside click or Escape.
  useEffect(() => {
    const close = (e: Event) => { const d = document.querySelector<HTMLDetailsElement>('details.acct[open]'); if (d && (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !d.contains(e.target as Node))) d.open = false; };
    document.addEventListener('click', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', close); };
  }, []);
  useGSAP(() => { if (menu && motionOk()) gsap.from('.navlist a', { x: -8, opacity: 0, duration: 0.2, ease: 'power3.out', stagger: 0.025, clearProps: 'all' }); }, { dependencies: [menu], scope: root });
  const term = q.trim().toLowerCase();
  const found = term ? sections.flatMap((s) => s.items).filter((i, n, all) => i.label.toLowerCase().includes(term) && all.findIndex((x) => x.href === i.href) === n) : [];
  return (
    <nav ref={root} className="side" aria-label="Main" data-open={menu}>
      <div className="sidehead"><h1>TripPe</h1><button type="button" className="menu-toggle secondary sm" aria-expanded={menu} aria-controls="sidebody" onClick={() => setMenu((o) => !o)}>{menu ? 'Close menu' : 'Menu'}</button></div>
      <div id="sidebody" className="sidebody">
        <form className="navfind" onSubmit={(e) => { e.preventDefault(); if (found[0]) router.push(found[0].href); }}><Icon name="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a page" aria-label="Find a page" /></form>
        {term ? <div className="found navlist">{found.length ? found.map((i) => <Link key={i.href} href={i.href}>{i.label}</Link>) : <p>No page matches.</p>}</div>
          : <div className="navlist">{sections.flatMap((s) => (s.flat
            ? s.items.map((i) => <NavLink key={i.href} href={i.href} current={i.href === here}><Icon name={i.icon ?? s.icon} />{i.label}</NavLink>)
            : [<Link key={s.title} href={s.items[0].href} aria-current={area === s ? 'true' : undefined}><Icon name={s.icon} />{s.title}</Link>]))}</div>}
      </div>
    </nav>
  );
}

export function SubNav({ sections }: { sections: NavSection[] }) {
  const { here, area } = useHere(sections);
  if (!area || area.flat || area.items.length < 2) return null;
  return <nav className="subnav noprint" aria-label={`${area.title} pages`}>{area.items.map((i) => <NavLink key={i.href} href={i.href} current={i.href === here}>{i.label}</NavLink>)}</nav>;
}
