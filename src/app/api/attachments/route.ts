import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { saveAttachment } from '@/lib/files';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
const status = { validation: 422, forbidden: 403, not_found: 404, conflict: 409, unauthenticated: 401 } as const;

/** POST multipart: ownerType, ownerId, kind, file [, returnTo]. Auth, scope and ability are checked server-side. */
export async function POST(req: Request) {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== req.headers.get('host')) return NextResponse.json({ error: 'Cross-origin upload refused' }, { status: 403 });
  const fd = await req.formData();
  const file = fd.get('file');
  const returnTo = String(fd.get('returnTo') ?? '');
  const safeReturn = returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '';
  try {
    if (!(file instanceof File)) throw new AppError('validation', 'Choose a file', { file: 'Required' });
    const bytes = Buffer.from(await file.arrayBuffer());
    const att = await withActor(s, (db, actor) => saveAttachment(db, actor, { ownerType: String(fd.get('ownerType')), ownerId: String(fd.get('ownerId')), kind: String(fd.get('kind')), filename: file.name, bytes }));
    if (safeReturn) return NextResponse.redirect(new URL(`${safeReturn}?uploaded=1`, req.url), 303);
    return NextResponse.json({ id: att.id, sha256: att.sha256, mime: att.mime, size: Number(att.size_bytes), name: att.original_name }, { status: 201 });
  } catch (e) {
    if (e instanceof AppError) {
      if (safeReturn) return NextResponse.redirect(new URL(`${safeReturn}?error=${encodeURIComponent(Object.values(e.fields)[0] ?? e.message)}`, req.url), 303);
      return NextResponse.json({ error: e.message, fields: e.fields }, { status: status[e.code] });
    }
    throw e;
  }
}
