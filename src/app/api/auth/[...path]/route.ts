import type { NextRequest } from 'next/server';
import { getNeonAuth, isNeonAuthEnabled } from '@/lib/neon-auth';

type Method = 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';

function makeHandler(method: Method) {
  return async (req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) => {
    if (!isNeonAuthEnabled()) {
      return new Response('Neon Auth is not configured', { status: 404 });
    }
    return getNeonAuth().handler()[method](req, ctx);
  };
}

export const GET = makeHandler('GET');
export const POST = makeHandler('POST');
export const PUT = makeHandler('PUT');
export const DELETE = makeHandler('DELETE');
export const PATCH = makeHandler('PATCH');
