'use client';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
export function NavLink({ href, children, exact }: { href: string; children: React.ReactNode; exact?: boolean }) {
  const p = usePathname(); const sp = useSearchParams(); const [h, q] = href.split('?');
  // Two links to one page (client and vendor ledger) differ by 'party'; it defaults to client.
  const party = new URLSearchParams(q).get('party'); const same = !party || (sp.get('party') ?? 'client') === party;
  const on = (href === '/' || exact ? p === '/' : p === h || p.startsWith(h + '/') || (h === '/time' && p === '/')) && same;
  return <Link href={href} aria-current={on ? 'page' : undefined}>{children}</Link>;
}
