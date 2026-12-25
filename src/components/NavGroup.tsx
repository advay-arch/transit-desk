'use client';
import { useEffect, useId, useState } from 'react';
import { usePathname } from 'next/navigation';
import { NavLink } from './NavLink';

export interface NavItem { href: string; label: string; exact?: boolean }
/** A collapsible menu group. It opens by itself when the current page is inside it; the user's own toggle wins afterwards. */
export function NavGroup({ title, items, startOpen = true }: { title: string; items: NavItem[]; startOpen?: boolean }) {
  const p = usePathname(); const id = useId();
  const inside = items.some((i) => (i.exact ? p === i.href : p === i.href || p.startsWith(i.href + '/')));
  const [open, setOpen] = useState(startOpen || inside);
  useEffect(() => { if (inside) setOpen(true); }, [inside]);
  return (<div className={`navgroup${open ? '' : ' closed'}`}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>{title}</button>
    <div className="items" id={id}><div>{items.map((i) => <NavLink key={i.href} href={i.href} exact={i.exact}>{i.label}</NavLink>)}</div></div>
  </div>);
}
