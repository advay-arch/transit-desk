import { NextResponse } from 'next/server';
import { currentSession } from '@/lib/server';
import { withActor } from '@/lib/auth';
import { unreadCount } from '@/lib/notify';

export const dynamic = 'force-dynamic';
// Unread count for the bell. Only ever the signed-in person's own count.
export async function GET() {
  const s = await currentSession();
  if (!s) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  return NextResponse.json({ unread: await withActor(s, (db, a) => unreadCount(db, a.employeeId)) });
}
