import { describe, expect, it } from 'vitest';
import { pageOf } from '../src/components/Pager';

describe('pageOf', () => {
  const list = Array.from({ length: 45 }, (_, i) => i);
  it('cuts 20 rows and clamps the page number', () => {
    expect(pageOf(list).rows).toEqual(list.slice(0, 20));
    expect(pageOf(list, '3')).toMatchObject({ rows: list.slice(40), page: 3, pages: 3, total: 45 });
    expect(pageOf(list, '99').page).toBe(3); expect(pageOf(list, '-1').page).toBe(1); expect(pageOf(list, 'x').page).toBe(1);
    expect(pageOf(list, undefined, 'last').page).toBe(3);
    expect(pageOf([], '2')).toMatchObject({ rows: [], page: 1, pages: 1 });
  });
});
