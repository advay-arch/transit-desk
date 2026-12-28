'use server';
import { revalidatePath } from 'next/cache';
import { run, toState, type FormState } from '@/lib/server';
import { saveAccessChanges, type AccessChanges } from '@/lib/access-admin';

export async function saveAccessAction(_p: FormState, fd: FormData): Promise<FormState> {
  try {
    const changes = JSON.parse(String(fd.get('changes') ?? '{}')) as AccessChanges;
    const r = await run((db, a) => saveAccessChanges(db, a, changes, String(fd.get('reason') ?? '') || undefined));
    revalidatePath('/admin/access-control');
    return { ok: true, message: `Saved for ${r.people + r.roles} ${r.people ? (r.people === 1 ? 'person' : 'people') : (r.roles === 1 ? 'job type' : 'job types')}. It applies from the next page they open.` };
  } catch (e) { return toState(e); }
}
