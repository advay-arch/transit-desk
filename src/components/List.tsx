import Link from 'next/link';

/** Two buttons: the latest 15 months, or the full online history. */
export function RangeSwitch({ path, full }: { path: string; full: boolean }) {
  return (<nav className="seg2" aria-label="How far back">
    <Link href={path} aria-current={!full ? 'true' : undefined}>Latest 15 months</Link>
    <Link href={`${path}?history=1`} aria-current={full ? 'true' : undefined}>Full history</Link></nav>);
}

/** The filters in force, with one button to drop them. */
export function FilterChips({ chips, clear }: { chips: (string | false | null | undefined)[]; clear: string }) {
  const shown = chips.filter(Boolean) as string[];
  if (!shown.length) return null;
  return <div className="filterchips" role="note">{shown.map((c) => <span key={c}>{c}</span>)}<Link className="btn secondary sm" href={clear}>Clear filters</Link></div>;
}
