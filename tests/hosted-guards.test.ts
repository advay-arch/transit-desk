import { describe, it, expect } from 'vitest';
import { assertSameTarget, assertResetAllowed, isTransactionPooler, parseTarget } from '../src/lib/db-target';

describe('hosted database guards', () => {
  it('rejects mixed database targets (the reminder job refuses to run) and accepts the same project through direct or pooler hosts', () => {
    expect(() => assertSameTarget('postgres://a:b@localhost:54329/transit_desk', 'postgres://o@localhost:54329/transit_desk')).not.toThrow();
    expect(() => assertSameTarget('postgres://a:b@localhost:54329/transit_desk', 'postgres://o@localhost:54329/transit_desk_test')).toThrow(/different databases/);
    expect(() => assertSameTarget('postgres://app:x@db.abcdefghijklmno.supabase.co:5432/postgres', 'postgres://postgres:x@db.zzzzzzzzzzzzzzz.supabase.co:5432/postgres')).toThrow(/different databases/);
    expect(() => assertSameTarget('postgres://app.abcdefghijklmno:x@aws-0-ap-south-1.pooler.supabase.com:6543/postgres', 'postgres://postgres:x@db.abcdefghijklmno.supabase.co:5432/postgres')).not.toThrow();
    expect(() => assertSameTarget('postgres://app:x@staging.example:5432/db', 'postgres://o:x@production.example:5432/db')).toThrow();
  });
  it('allows a destructive reset only on a local server and recognises the transaction pooler', () => {
    expect(() => assertResetAllowed('postgres://o@localhost:54329/x')).not.toThrow(); expect(() => assertResetAllowed('postgres://o:p@db.abcdefghijklmno.supabase.co:5432/postgres')).toThrow(/local/);
    expect(isTransactionPooler('postgres://u:p@h.pooler.supabase.com:6543/postgres')).toBe(true); expect(isTransactionPooler('postgres://u:p@h:5432/postgres')).toBe(false);
    expect(parseTarget('postgres://u:p%40@h:5432/db?sslmode=require')).toMatchObject({ host: 'h', db: 'db', ssl: 'require', user: 'u' });
  });
});
