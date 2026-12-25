import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { readAttachment } from '@/lib/files';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
const status = { validation: 422, forbidden: 403, not_found: 404, conflict: 409, unauthenticated: 401 } as const;

/** Authenticated, scope-checked download. Never a public URL; optional short-lived signed link bound to the user. */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const { id } = await ctx.params;
  const u = new URL(req.url);
  const link = u.searchParams.get('sig') ? { exp: Number(u.searchParams.get('exp')), sig: u.searchParams.get('sig')! } : undefined;
  try {
    const { meta, bytes } = await withActor(s, (db, actor) => readAttachment(db, actor, id, { link }));
    return new NextResponse(new Uint8Array(bytes), { headers: {
      'content-type': meta.mime, 'content-length': String(bytes.length), 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
      'content-disposition': `attachment; filename="${meta.original_name}"`, 'content-security-policy': "default-src 'none'; sandbox" } });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: status[e.code] });
    throw e;
  }
}
