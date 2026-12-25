import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { batchWorkbook } from '@/lib/advances';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
const status = { validation: 422, forbidden: 403, not_found: 404, conflict: 409, unauthenticated: 401 } as const;
// Finance-only, masked bank detail, audited. Authorisation lives in batchWorkbook, not in the UI.
export async function GET(_req: Request, ctx: { params: Promise<{ batch: string }> }) {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const { batch } = await ctx.params;
  try {
    const bytes = await withActor(s, (db, actor) => batchWorkbook(db, actor, batch));
    return new NextResponse(new Uint8Array(bytes), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="advance-sheet-${batch.slice(0, 8)}.xlsx"`, 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: status[e.code] });
    throw e;
  }
}
