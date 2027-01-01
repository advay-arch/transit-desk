import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { MASTERS } from '@/lib/masters/registry';
import { listRecords } from '@/lib/masters/service';
import { cell, refNames } from '@/lib/display';
import { audit } from '@/lib/audit';
import { AppError } from '@/lib/errors';

export const dynamic = 'force-dynamic';
// CSV of the same rows the list shows: scope applied by listRecords, list columns only (no hidden or sensitive fields), formula-safe.
const safe = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
export async function GET(req: Request, ctx: { params: Promise<{ entity: string }> }) {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const { entity } = await ctx.params;
  const def = MASTERS[entity];
  if (!def || entity === 'vendor_bank') return NextResponse.json({ error: 'Unknown master' }, { status: 404 });
  const u = new URL(req.url); const st = u.searchParams.get('status');
  try {
    const csv = await withActor(s, async (db, actor) => {
      const rows: Record<string, any>[] = []; // every matching row: listRecords returns at most 200 at a time
      for (let total = 1; rows.length < total;) {
        const page = await listRecords(db, actor, entity, { filter: u.searchParams.get('filter') ?? undefined, q: u.searchParams.get('q') ?? undefined, clientId: u.searchParams.get('client') || undefined, status: st === 'archived' || st === 'all' ? st : 'active', limit: 200, offset: rows.length });
        if (!page.rows.length) break;
        rows.push(...page.rows); total = page.total;
      }
      const names = await refNames(db, def, rows);
      const cols = def.fields.filter((f) => f.list && !f.sensitive);
      await audit(db, actor, { entityType: def.entity, entityId: actor.employeeId, action: 'export', detail: { rows: rows.length } });
      return [cols.map((c) => safe(c.label)).join(','), ...rows.map((r) => cols.map((c) => safe(String(cell(c, r, names) ?? ''))).join(','))].join('\n');
    });
    return new NextResponse('\uFEFF' + csv, // the mark that makes Excel read ₹ and Hindi names correctly
      { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${entity}_export.csv"`, 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.code === 'forbidden' ? 403 : 422 });
    throw e;
  }
}
