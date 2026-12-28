import Link from 'next/link';

const TABS: [string, string, string][] = [['people', '/admin/access', 'People'], ['roles', '/admin/access/roles', 'Role presets'], ['managers', '/admin/access/managers', 'Who reports to whom'], ['work', '/admin/work-allocation', 'Work allocation and overrides']];
/** Sub-navigation for everything under People & Access. */
export function AccessTabs({ current }: { current: 'people' | 'roles' | 'managers' | 'work' }) {
  return <nav className="tabs" aria-label="People and access sections">{TABS.map(([k, h, l]) => <Link key={k} href={h} aria-current={current === k ? 'page' : undefined}>{l}</Link>)}</nav>;
}
