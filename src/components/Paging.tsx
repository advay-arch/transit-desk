'use client';
import { useEffect } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';

export const PER_PAGE = 20;
// Lists that page on the screen. The access grid, the consignment note and printed bills always show whole.
const LISTS = 'main table tbody, main ul.inbox';
const SKIP = '.lr, .print-sheet, .acl, [data-nopage], details.moregoods';

/** On-screen paging for the lists the server sends whole: tick-box lists (hidden rows stay in their form, so ticks still submit)
 *  and the lines inside one record. Every other list is cut to 20 rows on the server by <Pager>, which leaves nothing to do here. */
export function Paging() {
  const route = `${usePathname()}?${useSearchParams()}`;
  useEffect(() => {
    const pages = new Map<Element, { at: number; bar: HTMLElement }>();
    const main = document.querySelector('main');
    if (!main) return;
    const draw = (list: Element) => {
      const rows = [...list.children] as HTMLElement[];
      let p = pages.get(list);
      if (rows.length <= PER_PAGE) { p?.bar.remove(); pages.delete(list); rows.forEach((r) => r.classList.remove('pg-off')); return; }
      if (!p) {
        const bar = document.createElement('nav'); bar.className = 'pager noprint'; bar.setAttribute('aria-label', 'Pages');
        bar.innerHTML = '<span></span><span class="btns"><button type="button" class="secondary sm">Previous</button><b></b><button type="button" class="secondary sm">Next</button></span>';
        p = { at: 0, bar }; pages.set(list, p);
        const [prev, next] = bar.querySelectorAll('button');
        prev.onclick = () => { p!.at--; draw(list); }; next.onclick = () => { p!.at++; draw(list); };
      }
      const last = Math.ceil(rows.length / PER_PAGE) - 1;
      p.at = Math.max(0, Math.min(p.at, last));
      rows.forEach((r, i) => r.classList.toggle('pg-off', i < p!.at * PER_PAGE || i >= (p!.at + 1) * PER_PAGE));
      const host = list.tagName === 'TBODY' ? list.closest('.scrollx') ?? list.parentElement! : list;
      if (p.bar.previousElementSibling !== host) host.after(p.bar);
      const set = (el: Element, v: string) => { if (el.textContent !== v) el.textContent = v; };
      set(p.bar.firstElementChild!, `${p.at * PER_PAGE + 1}–${Math.min(rows.length, (p.at + 1) * PER_PAGE)} of ${rows.length}`);
      set(p.bar.querySelector('b')!, `Page ${p.at + 1} of ${last + 1}`);
      const [prev, next] = p.bar.querySelectorAll('button');
      prev.disabled = p.at === 0; next.disabled = p.at === last;
    };
    const scan = () => {
      for (const [list, p] of pages) if (!list.isConnected) { p.bar.remove(); pages.delete(list); }
      main.querySelectorAll(LISTS).forEach((l) => { if (l.closest(SKIP)) return; if (Object.keys(l).some((k) => k.startsWith('__reactFiber'))) draw(l); else later(); });
    };
    // Only touch the page once React has finished attaching to it: wait for an idle moment, and for each list to be React's.
    let timer = 0;
    const later = () => { clearTimeout(timer); timer = window.setTimeout(() => ('requestIdleCallback' in window ? requestIdleCallback(scan) : scan()), 80); };
    later();
    const watch = new MutationObserver(later);
    watch.observe(main, { childList: true, subtree: true });
    return () => { clearTimeout(timer); watch.disconnect(); pages.forEach((p, list) => { p.bar.remove(); [...list.children].forEach((r) => r.classList.remove('pg-off')); }); };
  }, [route]);
  return null;
}
