import { canImport } from '@/lib/masters/service';
import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { buildTemplate } from '@/lib/imports';
import { requireAbility } from '@/lib/access';
import { masterDef } from '@/lib/masters/registry';
import { AppError } from '@/lib/errors';
import { historyTemplate, isHistoryKind, kindAbility } from '@/lib/history-import';

export const dynamic = 'force-dynamic';
export async function GET(req: Request) {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const u = new URL(req.url); const master = u.searchParams.get('master') ?? ''; const format = u.searchParams.get('format') === 'csv' ? 'csv' : 'xlsx';
  try {
    await withActor(s, async (_db, actor) => { if (isHistoryKind(master)) requireAbility(actor, kindAbility(master)); else if (!canImport(actor, master)) requireAbility(actor, masterDef(master).writeAbility); });
    const t = isHistoryKind(master) ? await historyTemplate(master, format) : await buildTemplate(master, format);
    return new NextResponse(new Uint8Array(t.bytes), { headers: { 'content-type': t.mime, 'content-disposition': `attachment; filename="${t.filename}"`, 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.code === 'forbidden' ? 403 : 422 });
    return NextResponse.json({ error: 'Unknown master' }, { status: 404 });
  }
}
