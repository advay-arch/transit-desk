'use server';
import { revalidatePath } from 'next/cache';
import { run, toState, type FormState } from '@/lib/server';
import { AppError } from '@/lib/errors';
import { saveAccessChanges, type AccessChanges } from '@/lib/access-admin';

export async function saveAccessAction(_p: FormState, fd: FormData): Promise<FormState> {
  try {
    const changes = JSON.parse(String(fd.get('changes') ?? '{}')) as AccessChanges;
    const r = await run((db, a) => saveAccessChanges(db, a, changes, String(fd.get('reason') ?? '') || undefined));
    revalidatePath('/admin/access-control');
    return { ok: true, message: `Saved for ${r.people + r.roles} ${r.people === 1 ? 'person' : 'people'}. It applies from the next page they open.` };
  } catch (e) {
    if (e instanceof AppError) return toState(e);
    const ref = Math.random().toString(36).slice(2, 8).toUpperCase(); // unexpected failure: say so plainly instead of the generic page error, and leave a trail in the server log
    console.error(`[access save ${ref}]`, e);
    return { ok: false, message: `The save did not go through (reference ${ref}). Nothing was changed. ${e instanceof Error ? e.message : ''}`.trim() };
  }
}
