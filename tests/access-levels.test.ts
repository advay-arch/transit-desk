import { describe, expect, it } from 'vitest';
import { ABILITIES, can, loadActor, type Actor } from '../src/lib/access';
import type { Db } from '../src/lib/db';
import { CATALOGUE } from '../src/lib/ability-catalogue';
import { TASKS, withViews } from '../src/lib/access-matrix';
import { accessSnapshot, saveAccessChanges } from '../src/lib/access-admin';
import { createRecord, deleteRecord, updateRecord } from '../src/lib/masters/service';
import { FIX, as, expectAppError } from './helpers';

/** Runs as the Administrator in one rolled-back transaction; `who` reloads anyone inside it, after changes. */
type Ctx = { db: Db; admin: Actor; who: (id: string) => Promise<Actor>; save: (c: Parameters<typeof saveAccessChanges>[2]) => ReturnType<typeof saveAccessChanges> };
const admin = (fn: (c: Ctx) => Promise<void>) => as(FIX.emp.asha, (db, a) => fn({ db, admin: a, who: (id) => loadActor(db, id), save: (c) => saveAccessChanges(db, a, c) }));
const town = (name: string) => ({ name, state: 'Delhi', allowed_as: 'both' });

describe('access control levels', () => {
  it('puts every grantable permission in exactly one tick box, each with its own name', () => {
    const tasks = TASKS.flatMap((g) => g.tasks); const keys = tasks.flatMap((t) => t.keys);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(Object.keys(CATALOGUE).sort());
    expect(new Set(tasks.map((t) => t.label)).size).toBe(tasks.length);
  });

  it('never groups permissions that job types get differently, so ticking one box does not quietly widen access', () => {
    const roles = (k: string) => [...ABILITIES[k as keyof typeof ABILITIES]].filter((r) => r !== 'administrator').sort().join();
    const mixed = TASKS.flatMap((g) => g.tasks).filter((t) => new Set(t.keys.map(roles)).size > 1).map((t) => t.label);
    expect(mixed).toEqual([]);
  });

  // Flip each box exactly as the screen does (only the changed switches are sent), save, and read the grid again.
  it('every box stays the way it was saved, for every person and task', () => admin(async ({ db, admin: a, save }) => {
    const bad: string[] = [];
    for (const person of (await accessSnapshot(db, a)).people) {
      for (const task of TASKS.flatMap((g) => g.tasks)) {
        const now = (await accessSnapshot(db, a)).people.find((p) => p.id === person.id)!;
        const to = !task.keys.every((k) => now.on.includes(k));
        const moved = withViews(task.keys, to); // what the screen ticks for this click
        const sent = moved.filter((k) => now.on.includes(k) !== to);
        await db.query('savepoint box');
        await save({ people: [{ id: person.id, set: Object.fromEntries(sent.map((k) => [k, to])) }] });
        const after = (await accessSnapshot(db, a)).people.find((p) => p.id === person.id)!;
        const wrong = moved.filter((k) => after.on.includes(k) !== to);
        if (wrong.length) bad.push(`${person.name}: "${task.label}" turned ${to ? 'on' : 'off'} came back ${to ? 'off' : 'on'} (${wrong.join()})`);
        const spill = [...after.on.filter((k) => !now.on.includes(k)), ...now.on.filter((k) => !after.on.includes(k))].filter((k) => !moved.includes(k));
        if (spill.length) bad.push(`${person.name}: "${task.label}" also changed ${spill.join()}`);
        await db.query('rollback to savepoint box');
      }
    }
    expect(bad).toEqual([]);
  }), 120_000);

  it('a screen switched off stays off, and its actions go with it', () => admin(async ({ who, save }) => {
    const set = (keys: string[], to: boolean) => save({ people: [{ id: FIX.emp.omar, set: Object.fromEntries(withViews(keys as any, to).map((k) => [k, to])) }] });
    await set(['invoice.create', 'invoice.submit'], true);
    expect(can(await who(FIX.emp.omar), 'invoice.view')).toBe(true);
    await set(['invoice.view'], false);
    const a = await who(FIX.emp.omar);
    expect([can(a, 'invoice.view'), can(a, 'invoice.create')]).toEqual([false, false]);
  }));

  it('a job type change with every switch sent leaves the person exactly as shown', () => admin(async ({ who, save }) => {
    const all = Object.keys(CATALOGUE); const keep = withViews(['report.counts', 'trip.create'], true) as string[]; // what the grid sends: an action brings its screen
    await save({ people: [{ id: FIX.emp.ines, role: 'operations_head', set: Object.fromEntries(all.map((k) => [k, keep.includes(k)])) }] });
    const a = await who(FIX.emp.ines);
    expect(a.role).toBe('operations_head');
    expect(all.filter((k) => can(a, k as any)).sort()).toEqual([...keep].sort());
  }));

  it('making someone an Operations Manager needs the trips they approve, and saves once given', () => admin(async ({ who, save }) => {
    await expectAppError(save({ people: [{ id: FIX.emp.omar, role: 'operations_manager', set: {} }] }), 'validation');
    await save({ people: [{ id: FIX.emp.omar, role: 'operations_manager', scope: 'all', set: {} }] });
    expect(await who(FIX.emp.omar)).toMatchObject({ role: 'operations_manager', managerScopeType: 'all' });
  }));

  it('one bad person in a save changes nobody, and the message names them', () => admin(async ({ who, save }) => {
    const before = (await who(FIX.emp.hari)).overrides;
    await expectAppError(save({ people: [{ id: FIX.emp.hari, set: { 'place.edit': true } as any }] }), 'validation');
    expect((await who(FIX.emp.hari)).overrides).toEqual(before);
  }));

  it('has no route permission or route wording', () => {
    expect(Object.keys(ABILITIES).filter((k) => k.startsWith('route'))).toEqual([]);
    const words = [...Object.values(CATALOGUE).map((v) => v[1]), ...TASKS.flatMap((g) => g.tasks.map((t) => t.label))];
    expect(words.filter((w) => /\broutes?\b|\blanes?\b/i.test(w))).toEqual([]);
  });

  it('keeps Add defaults equal to Edit, and Delete for the Administrator only', () => {
    for (const p of ['client', 'vendor', 'place', 'driver', 'vehicle', 'petrol_pump', 'rate'] as const) {
      expect([...ABILITIES[`${p}.add`]]).toEqual([...ABILITIES[`${p}.write`]]);
      expect([...ABILITIES[`${p}.delete`]]).toEqual([]);
    }
  });

  it('switches Add and Edit independently', () => admin(async ({ db, who, save }) => {
    await save({ people: [{ id: FIX.emp.hari, set: { 'place.write': false } }] });
    const made = await createRecord(db, await who(FIX.emp.hari), 'place', town('Addonlytown'));
    await expectAppError(updateRecord(db, await who(FIX.emp.hari), 'place', made.id, { state: 'Haryana' }), 'forbidden');
    await save({ people: [{ id: FIX.emp.hari, set: { 'place.write': true, 'place.add': false } }] });
    await expectAppError(createRecord(db, await who(FIX.emp.hari), 'place', town('Nope')), 'forbidden');
    await updateRecord(db, await who(FIX.emp.hari), 'place', made.id, { state: 'Haryana' });
  }));

  it('lets a person delete only once Delete is switched on, and never what the Administrator set', () => admin(async ({ db, admin: a, who, save }) => {
    const mine = await createRecord(db, await who(FIX.emp.hari), 'place', town('Deletable'));
    const locked = await createRecord(db, await who(FIX.emp.hari), 'place', town('Lockedtown'));
    await updateRecord(db, a, 'place', locked.id, { state: 'Punjab' });
    await expectAppError(deleteRecord(db, await who(FIX.emp.hari), 'place', mine.id), 'forbidden');
    await save({ people: [{ id: FIX.emp.hari, set: { 'place.delete': true } }] });
    await deleteRecord(db, await who(FIX.emp.hari), 'place', mine.id);
    await expectAppError(deleteRecord(db, await who(FIX.emp.hari), 'place', locked.id), 'forbidden');
  }));

  it('mass edits several people at once, leaving what was not changed alone', () => admin(async ({ db, admin: a, who, save }) => {
    const r = await save({ people: [{ id: FIX.emp.ines, set: { 'bank.view': true } }, { id: FIX.emp.omar, set: { 'bank.view': true } }] });
    expect(r).toMatchObject({ people: 2, roles: 0 });
    for (const id of [FIX.emp.ines, FIX.emp.omar]) expect(can(await who(id), 'bank.view')).toBe(true);
    expect(can(await who(FIX.emp.ines), 'invoice.create')).toBe(true);
    const snap = await accessSnapshot(db, a);
    expect(snap.people.find((p) => p.id === FIX.emp.ines)!.on).toContain('bank.view');
    expect(snap.people.map((p) => p.id)).not.toContain(FIX.emp.asha); // the Administrator is not reducible
  }));

  it('changes job type defaults for everyone in the job type', () => admin(async ({ who, save }) => {
    await save({ roles: [{ role: 'invoicing', set: { 'tally.view': true } }] });
    expect(can(await who(FIX.emp.ines), 'tally.view')).toBe(true);
    await save({ roles: [{ role: 'invoicing', set: { 'tally.view': false } }] });
    expect(can(await who(FIX.emp.ines), 'tally.view')).toBe(false);
  }));

  it('changes job type in bulk and applies ticks on top of the new one', () => admin(async ({ who, save }) => {
    await save({ people: [{ id: FIX.emp.omar, role: 'finance_executive', set: { 'bank.prepare': false } }] });
    const o = await who(FIX.emp.omar);
    expect(o.role).toBe('finance_executive'); expect(can(o, 'receipt.record')).toBe(true); expect(can(o, 'bank.prepare')).toBe(false);
  }));

  it('refuses bad input, naming the person', async () => {
    const refuses = (c: Parameters<typeof saveAccessChanges>[2], field?: string) => admin(async ({ save }) => { await expectAppError(save(c), 'validation', field); });
    await refuses({ people: [{ id: FIX.emp.omar, set: { 'employee.manage': true } }] });
    await refuses({ people: [{ id: FIX.emp.ines, role: 'administrator', set: {} }] });
    await refuses({ people: [{ id: FIX.emp.ines, role: 'operations_manager', set: {} }] }, 'Ines');
    await refuses({ people: [{ id: FIX.emp.asha, set: { 'bank.view': false } }] });
    await as(FIX.emp.hari, async (db, a) => {
      await expectAppError(saveAccessChanges(db, a, { people: [] }), 'forbidden');
      await expectAppError(accessSnapshot(db, a), 'forbidden');
    });
  });
});
