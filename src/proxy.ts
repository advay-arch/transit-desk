import { NextResponse, type NextRequest } from 'next/server';
import { getNeonAuth, isNeonAuthEnabled } from '@/lib/neon-auth';

export async function proxy(req: NextRequest) {
  if (!isNeonAuthEnabled()) return NextResponse.next();
  const hasVerifier = req.nextUrl.searchParams.has('neon_auth_session_verifier');
  if (req.cookies.has('td_session') && !hasVerifier) return NextResponse.next();
  if (req.nextUrl.pathname.startsWith('/api/') && !hasVerifier) return NextResponse.next();
  const mw = getNeonAuth().middleware({
    loginUrl: '/sign-in',
    publicRoutes: ['/sign-in', '/auth/accept', '/api/health'],
  });
  return mw(req);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
