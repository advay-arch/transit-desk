import { describe, it, expect } from 'vitest';
import { problem } from '@/components/LiveCheck';

describe('as-you-type checks outside the master forms', () => {
  it('judges a box by its name and keyboard type', () => {
    for (const [name, value, mode] of [['mobile', '12', ''], ['work_email', 'a@b', ''], ['vendor_gstin', 'ABC', ''], ['bank_ifsc', 'HDFC1', ''], ['bank_account_no', '12ab', 'numeric'], ['amount', '12x', 'decimal'], ['cement_pct', '101', 'decimal']])
      expect(problem(name, value, mode), name).not.toBe('');
    for (const [name, value, mode] of [['mobile', '9876543210', ''], ['pan', 'ABCDE1234F', ''], ['amount', '1,200.50', 'decimal'], ['note', 'anything', ''], ['amount', '', 'decimal']])
      expect(problem(name, value, mode), name).toBe('');
  });
});
