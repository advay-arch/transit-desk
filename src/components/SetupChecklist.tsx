import Link from 'next/link';

/** For the Administrator: what is still blank in Settings and what it will stop. */
export function SetupChecklist({ items }: { items: { label: string; stops: string; href: string }[] }) {
  if (!items.length) return null;
  return <div className="blocker" role="status"><strong>Finish setup.</strong> Until these are filled in, part of the trip-to-payment path will stop:
    <ul>{items.map((i) => <li key={i.label}><Link href={i.href}>{i.label}</Link>: without it, {i.stops}.</li>)}</ul></div>;
}
