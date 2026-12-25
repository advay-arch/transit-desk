import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { signV4, putObject, getObject, storageMode } from '../src/lib/objectstore';

const EMPTY = createHash('sha256').update('').digest('hex');
describe('object store', () => {
  it('signs requests with AWS Signature V4 (the published "get-vanilla" test vector)', () => {
    const auth = signV4('GET', '/', '', { host: 'example.amazonaws.com', 'x-amz-date': '20150830T123600Z' }, EMPTY, { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service' });
    expect(auth).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  });
  const keep = { ...process.env }; afterEach(() => { for (const k of Object.keys(process.env)) if (k.startsWith('S3_')) delete process.env[k]; Object.assign(process.env, keep); });
  it('keeps files on local disk without S3_ENDPOINT, refuses keys that climb out, and reports a missing object as ENOENT', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'td-os-')); process.env.STORAGE_DIR = dir;
    try { expect(storageMode()).toBe('local'); await putObject('private/o/a.bin', Buffer.from('hi')); expect((await getObject('private/o/a.bin')).toString()).toBe('hi');
      await expect(getObject('private/o/none')).rejects.toMatchObject({ code: 'ENOENT' }); await expect(putObject('../escape', Buffer.from('x'))).rejects.toThrow(/Invalid storage key/); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  it('talks to an S3-compatible endpoint: signed PUT and GET, a missing object is ENOENT, a refused upload is an error', async () => {
    const store = new Map<string, Buffer>(); const seen: string[] = [];
    const srv = http.createServer((req, res) => { const chunks: Buffer[] = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
      seen.push(`${req.method} ${req.url} ${/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/.test(String(req.headers.authorization))}`);
      if (req.url!.includes('refuse')) { res.statusCode = 403; return res.end(); }
      if (req.method === 'PUT') { store.set(req.url!, Buffer.concat(chunks)); return res.end(); }
      const b = store.get(req.url!); if (!b) { res.statusCode = 404; return res.end(); } res.end(b); }); });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r)); const port = (srv.address() as import('node:net').AddressInfo).port;
    Object.assign(process.env, { S3_ENDPOINT: `http://127.0.0.1:${port}`, S3_BUCKET: 'td-private', S3_ACCESS_KEY_ID: 'AK', S3_SECRET_ACCESS_KEY: 'SK', S3_REGION: 'auto' });
    try { expect(storageMode()).toBe('s3'); await putObject('private/org1/p.pdf', Buffer.from('%PDF')); expect((await getObject('private/org1/p.pdf')).toString()).toBe('%PDF');
      await expect(getObject('private/org1/none.pdf')).rejects.toMatchObject({ code: 'ENOENT' }); await expect(putObject('private/org1/refuse', Buffer.from('x'))).rejects.toThrow(/refused the upload \(403\)/);
      expect(seen.every((l) => l.endsWith('true'))).toBe(true); expect(seen[0]).toContain('/td-private/private/org1/p.pdf'); }
    finally { srv.close(); }
  });
  it('requires its settings together', async () => { process.env.S3_ENDPOINT = 'http://x'; delete process.env.S3_BUCKET; await expect(putObject('a', Buffer.from('x'))).rejects.toThrow(/S3_BUCKET/); });
});
