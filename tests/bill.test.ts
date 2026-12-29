import { describe, expect, it } from 'vitest';
import { billEdits, billTotals, freightFor, rateOf, rupeesInWords, shortQty } from '../src/lib/bill';

describe('JSW freight bill arithmetic (figures from the client sheet)', () => {
  it('splits GST, rounds the total to the rupee and writes it in words', () => {
    const t = billTotals(29560800n, '18', 'jsw_cement');
    expect([t.sgst, t.cgst, t.tax, t.roundOff, t.gross]).toEqual([2660472n, 2660472n, 5320944n, 44n, 34881700n]);
    expect(rupeesInWords(t.gross)).toBe('( RUPEES : THREE LAKH FORTY EIGHT THOUSAND EIGHT HUNDRED SEVENTEEN ONLY )');
    expect(billTotals(29560800n, '18', 'jsw_cement', false)).toMatchObject({ sgst: 0n, igst: 5320944n, gross: 34881700n });
    expect(billTotals(100005n, '18', 'standard')).toMatchObject({ tax: 18001n, gross: 118006n, roundOff: 0n });
  });
  it('pays the per-tonne rate on the delivered quantity and leaves a lump sum alone', () => {
    expect(freightFor(1927500n, '25.000', '24.500')).toEqual({ rate: 77100n, freight: 1888950n });
    expect(rateOf(1000001n, '25')).toBeNull();
    expect(freightFor(1000001n, '25', '20')).toEqual({ rate: null, freight: 1000001n });
    expect(freightFor(1927500n, '25', '20', true)).toEqual({ rate: null, freight: 1927500n }); // a typed total is never pro-rated
    expect(shortQty('25', '24.5')).toBe('0.500');
  });
});

describe('bill column form fields', () => {
  it('ignores names that are not a line id and a known column', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    expect(billEdits([[`${id}.delivered`, '9'], ['__proto__.polluted', 'x'], ['constructor.prototype', 'x'], [`${id}.__proto__`, 'x'], [`${id}.rate_paise`, '1']])).toEqual({ [id]: { delivered: '9' } });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
