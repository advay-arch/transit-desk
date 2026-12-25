import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { downloadBankBatch } from '@/lib/bank';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
const status = { validation: 422, forbidden: 403, not_found: 404, conflict: 409, unauthenticated: 401 } as const;

/** Finance only, audited, checksum re-verified. The file is a labelled synthetic placeholder until Finance supplies the real template. */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const { id } = await ctx.params;
  try {
    const f = await withActor(s, (db, a) => downloadBankBatch(db, a, id));
    return new NextResponse(new Uint8Array(f.body), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-length': String(f.body.length), 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store', 'content-disposition': `attachment; filename="${f.name}"` } });
  } catch (e) { if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: status[e.code] }); throw e; }
}
