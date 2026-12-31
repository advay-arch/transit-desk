import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { COOKIE, sessionFromCookie, withActor } from './auth';
import { AppError } from './errors';
import type { Actor } from './access';
import type { Db } from './db';

export const currentSession = cache(async () => {
  const jar = await cookies();
  const local = await sessionFromCookie(jar.get(COOKIE)?.value);
  return local; // a Google session alone never signs anyone in: the emailed code does
});
/** Runs a page/action body as the signed-in employee. Unauthenticated users go to /sign-in; forbidden is rendered by the caller. */
export async function run<T>(fn: (db: Db, actor: Actor) => Promise<T>): Promise<T> {
  const s = await currentSession();
  if (!s) redirect('/sign-in');
  try { return await withActor(s, fn); }
  catch (e) { if (e instanceof AppError && e.code === 'unauthenticated') redirect('/sign-in?expired=1'); throw e; }
}
export type FormState = { ok?: boolean; message?: string; errors?: Record<string, string>; devLink?: string; batchId?: string; master?: string; done?: boolean; counts?: { create: number; update: number; unchanged: number; blocked: number }; requiresApproval?: boolean; problems?: string[]; values?: Record<string, any> } | undefined;
export function toState(e: unknown, values?: Record<string, any>): FormState {
  if (e instanceof AppError) return { ok: false, message: e.message, errors: e.fields, values };
  throw e;
}

/** Like run(), but a forbidden or not-found result becomes null so the page can render an explicit "not permitted" (status and body never carry the data). */
export async function runOrDenied<T>(fn: (db: Db, actor: Actor) => Promise<T>): Promise<T | null> {
  try { return await run(fn); } catch (e) { if (e instanceof AppError && (e.code === 'forbidden' || e.code === 'not_found')) return null; throw e; }
}
