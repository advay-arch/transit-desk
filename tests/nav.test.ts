import { describe, expect, it } from 'vitest';
import { currentHref } from '../src/lib/nav';

const items = [{ href: '/trips/new' }, { href: '/trips?from=2026-04-01&to=2027-03-31' }, { href: '/imports?master=daily_trips' }, { href: '/imports' }, { href: '/billing?view=pod' }, { href: '/ledger?party=vendor' }, { href: '/ledger?party=client' }, { href: '/admin', exact: true }, { href: '/admin/settings' }];
const at = (url: string) => { const [p, q] = url.split('?'); return currentHref(items, p, new URLSearchParams(q)); };

describe('sidebar highlight', () => {
  it('marks exactly the most specific link', () => {
    expect(at('/trips/new')).toBe('/trips/new');
    expect(at('/trips/abc')).toBe(items[1].href);
    expect(at('/imports?master=daily_trips')).toBe('/imports?master=daily_trips');
    expect(at('/imports?master=client')).toBe('/imports');
    expect(at('/billing?view=ready')).toBeNull();
    expect(at('/ledger')).toBe('/ledger?party=client');
    expect(at('/admin/settings')).toBe('/admin/settings');
  });
});
