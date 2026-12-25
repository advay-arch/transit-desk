import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { AppError } from '@/lib/errors';
import { istDate } from '@/lib/time';
import { overdueVendorBalances } from '@/lib/settlements';

export const dynamic = 'force-dynamic';
// Overdue vendor balances for the dashboard popup. Same ability and scope rules as the settlements page; read-only JSON.
export async function GET() {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try { return NextResponse.json({ asOf: istDate(new Date()), overdue: await withActor(s, (db, a) => overdueVendorBalances(db, a, istDate(new Date()))) }); }
  catch (e) { if (e instanceof AppError) return NextResponse.json({ error: e.message }, { status: e.code === 'forbidden' ? 403 : 400 }); throw e; }
}
