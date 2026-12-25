// Private file storage behind one door. With S3_ENDPOINT set (staging/production: the private BookMyHost S3-compatible bucket, path-style, SigV4) files go to the
// bucket; otherwise they stay on the local disk under STORAGE_DIR. Keys look like "private/<org>/<file>", "bank/<org>/<batch>.csv", "tally/<org>/<export>.csv".
// Nothing here is ever public: the app serves files only through its authenticated routes.
import { createHash, createHmac } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const hex = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, d: string) => createHmac('sha256', k).update(d).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export interface Creds { accessKeyId: string; secretAccessKey: string; region: string; service: string }
/** AWS Signature V4. `headers` must already include host and x-amz-date (and x-amz-content-sha256 for S3). Returns the Authorization header value. */
export function signV4(method: string, path: string, query: string, headers: Record<string, string>, payloadHash: string, c: Creds): string {
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort(); const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
  const canonicalPath = path.split('/').map(enc).join('/') || '/';
  const canonical = `${method}\n${canonicalPath}\n${query}\n${names.map((n) => `${n}:${lower[n]}\n`).join('')}\n${names.join(';')}\n${payloadHash}`;
  const date = lower['x-amz-date'].slice(0, 8); const scope = `${date}/${c.region}/${c.service}/aws4_request`;
  const toSign = `AWS4-HMAC-SHA256\n${lower['x-amz-date']}\n${scope}\n${hex(canonical)}`;
  const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, date), c.region), c.service), 'aws4_request');
  return `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${createHmac('sha256', key).update(toSign).digest('hex')}`;
}

interface S3 { endpoint: URL; bucket: string; creds: Creds }
function s3(env = process.env): S3 | null {
  if (!env.S3_ENDPOINT) return null;
  for (const k of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY']) if (!env[k]) throw new Error(`${k} is required when S3_ENDPOINT is set`);
  return { endpoint: new URL(env.S3_ENDPOINT), bucket: env.S3_BUCKET!, creds: { accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY!, region: env.S3_REGION ?? 'us-east-1', service: 's3' } };
}
async function s3Call(s: S3, method: 'PUT' | 'GET', key: string, body?: Buffer) {
  const path = `${s.endpoint.pathname.replace(/\/$/, '')}/${s.bucket}/${key}`; const stamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
  const payloadHash = hex(body ?? ''); const headers: Record<string, string> = { host: s.endpoint.host, 'x-amz-date': stamp, 'x-amz-content-sha256': payloadHash };
  const auth = signV4(method, path, '', headers, payloadHash, s.creds);
  return fetch(`${s.endpoint.origin}${path.split('/').map(enc).join('/')}`, { method, headers: { ...headers, authorization: auth }, body: body ? new Uint8Array(body) : undefined, signal: AbortSignal.timeout(30000) });
}

const localPath = (key: string) => { const root = resolve(process.env.STORAGE_DIR ?? '.storage'); const p = resolve(root, key); if (!p.startsWith(root + '/')) throw new Error('Invalid storage key'); return p; };
export const storageMode = () => (process.env.S3_ENDPOINT ? 's3' : 'local');

export async function putObject(key: string, bytes: Buffer): Promise<void> {
  const s = s3(); if (!s) { const p = localPath(key); await mkdir(dirname(p), { recursive: true }); await writeFile(p, bytes, { mode: 0o600 }); return; }
  const r = await s3Call(s, 'PUT', key, bytes); if (!r.ok) throw new Error(`Object store refused the upload (${r.status})`);
}
/** Throws an Error with code ENOENT when the object does not exist (the same for the local disk and the bucket). */
export async function getObject(key: string): Promise<Buffer> {
  const s = s3(); if (!s) return readFile(localPath(key));
  const r = await s3Call(s, 'GET', key); if (r.status === 404) throw Object.assign(new Error('Object not found'), { code: 'ENOENT' });
  if (!r.ok) throw new Error(`Object store refused the download (${r.status})`); return Buffer.from(await r.arrayBuffer());
}
