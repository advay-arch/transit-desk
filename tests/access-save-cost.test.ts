import { expect, it } from 'vitest';
import { accessSnapshot, saveAccessChanges } from '../src/lib/access-admin';
import { FIX, as } from './helpers';

// One query per switch ran to hundreds per save, which a remote database cannot answer inside the hosting time limit: the save failed and rolled back.
it('saving several people costs a few queries each, not one per permission', () => as(FIX.emp.asha, async (db, a) => {
  const people = (await accessSnapshot(db, a)).people.slice(0, 5);
  let n = 0; const real = db.query.bind(db); (db as any).query = (...x: any[]) => { n++; return (real as any)(...x); };
  try { await saveAccessChanges(db, a, { people: people.map((p) => ({ id: p.id, set: { 'bank.view': true } })) }); } finally { (db as any).query = real; }
  expect(n).toBeLessThan(90);
}));
