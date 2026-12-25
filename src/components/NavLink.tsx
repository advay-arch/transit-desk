'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
export function NavLink({ href, children, exact }: { href: string; children: React.ReactNode; exact?: boolean }) {
  const p = usePathname();
  const on = href === '/' || exact ? p === '/' : p === href || p.startsWith(href + '/');
  return <Link href={href} aria-current={on ? 'page' : undefined}>{children}</Link>;
}
