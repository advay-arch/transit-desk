import { describe, expect, it } from 'vitest';
import { formToRaw } from '@/lib/form';
import { MASTERS } from '@/lib/masters/registry';

describe('formToRaw', () => {
  it('leaves out a locked field the browser did not send, so editing is not read as blanking it', () => {
    const raw = formToRaw(MASTERS.rate_line, new FormData());
    expect('line_ref' in raw).toBe(false);
    expect('client_id' in raw).toBe(false);
    expect(raw.signed_ref).toBe('');
  });
  it('keeps a locked field that was sent (a new record)', () => {
    const fd = new FormData(); fd.set('client_id', 'abc');
    expect(formToRaw(MASTERS.rate_line, fd).client_id).toBe('abc');
  });
});
