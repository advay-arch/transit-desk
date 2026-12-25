import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

function key(): Buffer {
  if (process.env.NODE_ENV === 'production' && !process.env.BANK_ENC_KEY) throw new Error('BANK_ENC_KEY is required in production');
  const hex = process.env.BANK_ENC_KEY ?? '0'.repeat(64);
  if (!/^[0-9a-f]{64}$/i.test(hex)) throw new Error('BANK_ENC_KEY must be 64 hex chars');
  return Buffer.from(hex, 'hex');
}
export function encryptText(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${enc.toString('base64')}`;
}
export function decryptText(blob: string): string {
  const [v, iv, tag, enc] = blob.split('.');
  if (v !== 'v1') throw new Error('bad ciphertext');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
}
export const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export function appSecret(): string {
  if (process.env.NODE_ENV === 'production' && !process.env.APP_SECRET) throw new Error('APP_SECRET is required in production');
  const s = process.env.APP_SECRET ?? 'dev-only-secret-dev-only-secret-dev';
  if (s.length < 32) throw new Error('APP_SECRET too short');
  return s;
}
export function sign(payload: string): string {
  return createHmac('sha256', appSecret()).update(payload).digest('base64url');
}
export function verifySig(payload: string, sig: string): boolean {
  const a = Buffer.from(sign(payload)); const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}
export const randomToken = () => randomBytes(32).toString('base64url');
export function maskAccount(n: string): string { return n.length <= 4 ? '****' : `${'•'.repeat(Math.max(4, n.length - 4))}${n.slice(-4)}`; }
