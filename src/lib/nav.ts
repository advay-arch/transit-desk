// Which one sidebar link is the current page. Only one: the most specific match wins.
const PICKS = ['master', 'view', 'party']; // query keys that make two links to one path different pages
export function currentHref(items: { href: string; exact?: boolean }[], path: string, params: { get(k: string): string | null }): string | null {
  // pages that sit under another tab
  path = path.replace(/^\/masters\/business_sub_type/, '/masters/business_type').replace(/^\/masters\/petrol_pump/, '/fuel');
  if (path.startsWith('/masters/rate_line') && !items.some((i) => i.href === '/masters/rate_line')) path = '/masters/client';
  let best: string | null = null, top = -1;
  for (const i of items) {
    const [h, q] = i.href.split('?'); const want = new URLSearchParams(q);
    const at = path === h || (!i.exact && path.startsWith(h + '/')) || (h === '/time' && path === '/');
    const keys = PICKS.filter((k) => want.has(k));
    if (!at || !keys.every((k) => (params.get(k) ?? (k === 'party' ? 'client' : null)) === want.get(k))) continue;
    const score = h.length * 10 + keys.length;
    if (score > top) { best = i.href; top = score; }
  }
  return best;
}
