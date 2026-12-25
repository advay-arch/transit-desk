import { createNeonAuth } from '@neon/auth/next/server';

export function isNeonAuthEnabled(): boolean {
  return Boolean(process.env.NEON_AUTH_BASE_URL?.trim());
}

let cached: ReturnType<typeof createNeonAuth> | undefined;

export function getNeonAuth() {
  if (!cached) {
    const baseUrl = process.env.NEON_AUTH_BASE_URL?.trim();
    if (!baseUrl) throw new Error('NEON_AUTH_BASE_URL is not configured');
    const secret = process.env.NEON_AUTH_COOKIE_SECRET?.trim() || process.env.APP_SECRET?.trim();
    if (process.env.NODE_ENV === 'production' && !secret) {
      throw new Error('NEON_AUTH_COOKIE_SECRET or APP_SECRET is required in production');
    }
    cached = createNeonAuth({
      baseUrl,
      cookies: { secret: secret || 'dev-only-secret-dev-only-secret-dev' },
    });
  }
  return cached;
}
