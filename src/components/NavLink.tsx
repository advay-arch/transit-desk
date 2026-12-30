'use client';
import Link from 'next/link';
export function NavLink({ href, children, current }: { href: string; children: React.ReactNode; current: boolean }) {
  return <Link href={href} aria-current={current ? 'page' : undefined}>{children}</Link>;
}
