'use server';
import { revalidatePath } from 'next/cache';
import { run, toState, type FormState } from '@/lib/server';
import { resetPersonAccess, resetRolePreset, saveRolePreset, savePersonAccess } from '@/lib/access-admin';
import type { Role } from '@/lib/access';

const picked = (fd: FormData) => fd.getAll('ab').map(String);
const done = (message: string): FormState => { revalidatePath('/admin/access', 'layout'); return { ok: true, message }; };
const says = (r: { added: string[]; removed: string[] }, what: string) => r.added.length || r.removed.length ? `Saved. ${what}: ${r.added.length} turned on, ${r.removed.length} turned off. It applies from the next page they open.` : 'Nothing changed.';

export async function saveRolePresetAction(role: Role, _p: FormState, fd: FormData): Promise<FormState> {
  try { return done(says(await run((db, a) => saveRolePreset(db, a, role, picked(fd), String(fd.get('reason') ?? '') || undefined)), 'This role')); } catch (e) { return toState(e); }
}
export async function resetRolePresetAction(role: Role, _p: FormState, _fd: FormData): Promise<FormState> {
  try { await run((db, a) => resetRolePreset(db, a, role)); return done('This role is back to its built-in permissions.'); } catch (e) { return toState(e); }
}
export async function savePersonAccessAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { return done(says(await run((db, a) => savePersonAccess(db, a, id, picked(fd), String(fd.get('reason') ?? '') || undefined)), 'This person')); } catch (e) { return toState(e); }
}
export async function resetPersonAccessAction(id: string, _p: FormState, _fd: FormData): Promise<FormState> {
  try { await run((db, a) => resetPersonAccess(db, a, id)); return done('This person now has exactly what their role gives.'); } catch (e) { return toState(e); }
}
