import Link from 'next/link';

export interface Paged<T> { rows: T[]; page: number; pages: number; total: number }
export const PER_PAGE = 20;

/** One page of a list, cut on the server. A page number out of range lands on the nearest real page; "last" opens the newest end of an oldest-first list. */
export function pageOf<T>(all: T[], raw?: string, open: 'first' | 'last' = 'first'): Paged<T> {
  const pages = Math.max(1, Math.ceil(all.length / PER_PAGE));
  const page = Math.min(pages, Math.max(1, Math.trunc(Number(raw)) || (open === 'last' ? pages : 1)));
  return { rows: all.slice((page - 1) * PER_PAGE, page * PER_PAGE), page, pages, total: all.length };
}

export function Pager({ of: p, path, sp, param = 'page' }: { of: Paged<unknown>; path: string; sp: Record<string, string | undefined>; param?: string }) {
  if (p.pages < 2) return null;
  const link = (n: number) => `${path}?${new URLSearchParams([...Object.entries(sp).filter((e): e is [string, string] => !!e[1] && e[0] !== param), [param, String(n)]])}`;
  const btn = (n: number, label: string, on: boolean) => on ? <Link className="btn secondary sm" href={link(n)} scroll={false}>{label}</Link> : <span aria-disabled="true" className="btn secondary sm">{label}</span>;
  return <nav className="pager noprint" aria-label="Pages"><span>{(p.page - 1) * PER_PAGE + 1}–{Math.min(p.total, p.page * PER_PAGE)} of {p.total}</span>
    <span className="btns">{btn(p.page - 1, 'Previous', p.page > 1)}<b>Page {p.page} of {p.pages}</b>{btn(p.page + 1, 'Next', p.page < p.pages)}</span></nav>;
}
