import { describe, it, expect } from 'vitest';
import { tripDateProblem } from '@/lib/time';
import { cleanTripInput } from '@/lib/trips';

describe('requisition form checks', () => {
  it('the trip date is today; earlier only as a missing trip or an unchanged draft; never later', () => {
    const t = '2027-03-10';
    expect(tripDateProblem(t, t, false)).toBe('');
    expect(tripDateProblem('2027-03-11', t, true)).toMatch(/future/);
    expect(tripDateProblem('2027-03-09', t, false)).toMatch(/missing trip/);
    expect(tripDateProblem('2027-03-09', t, true)).toBe('');
    expect(tripDateProblem('2027-03-09', t, false, '2027-03-09')).toBe('');
  });
  it('gate-out is not before gate-in, and a party GSTIN is a real one', () => {
    const e = cleanTripInput({ extra: { gate_in: '2027-03-10T11:00', gate_out: '2027-03-10T09:00', consignee_gstin: 'abc', consignor_gstin: '08aaaac0001c1z5' } });
    expect(e.e['extra.gate_out']).toMatch(/before gate-in/);
    expect(e.e['extra.consignee_gstin']).toMatch(/GSTIN/);
    expect(e.e['extra.consignor_gstin']).toBeUndefined();
    expect(e.v.extra.consignor_gstin).toBe('08AAAAC0001C1Z5');
  });
});
