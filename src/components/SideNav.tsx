'use client';
import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { NavGroup, type NavItem } from './NavGroup';

/** Sidebar on desktop; on narrow screens a "Menu" button opens the same links as a panel. Closes after navigating or on Escape. */
export function SideNav({ groups }: { groups: { title: string; open: boolean; items: NavItem[] }[] }) {
  const p = usePathname(); const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [p]);
  useEffect(() => { if (!open) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [open]);
  // The account menu is a native <details> in the header; close it on an outside click or Escape.
  useEffect(() => {
    const close = (e: Event) => { const d = document.querySelector<HTMLDetailsElement>('details.acct[open]'); if (d && (e.type === 'keydown' ? (e as KeyboardEvent).key === 'Escape' : !d.contains(e.target as Node))) d.open = false; };
    document.addEventListener('click', close); document.addEventListener('keydown', close);
    return () => { document.removeEventListener('click', close); document.removeEventListener('keydown', close); };
  }, []);
  return (
    <nav className="side" aria-label="Main" data-open={open}>
      <div className="sidehead"><h1>Transit Desk</h1><button type="button" className="menu-toggle secondary sm" aria-expanded={open} aria-controls="sidebody" onClick={() => setOpen((o) => !o)}>{open ? 'Close menu' : 'Menu'}</button></div>
      <div id="sidebody" className="sidebody">{groups.map((g) => <NavGroup key={g.title} title={g.title} items={g.items} startOpen={g.open} />)}</div>
    </nav>
  );
}
