import { describe, it, expect } from 'vitest';
import net from 'node:net';
import { mailConfig, sendMail, sendLink, appBaseUrl, showCodeOnScreen } from '../src/lib/mailer';

/** A tiny fake SMTP server: records what the client says, answers like a normal server. */
function fake(opts: { rejectRcpt?: boolean } = {}) {
  const seen: string[] = []; let data = false; let msg = '';
  const srv = net.createServer((s) => {
    s.write('220 fake ESMTP\r\n'); let buf = '';
    s.on('data', (d) => { buf += d.toString(); let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (data) { if (line === '.') { data = false; seen.push(`BODY:${msg}`); msg = ''; s.write('250 queued\r\n'); } else msg += line + '\n'; continue; }
      seen.push(line); const c = line.slice(0, 4).toUpperCase();
      if (c === 'EHLO') s.write('250 ok\r\n'); else if (c === 'AUTH') s.write('235 ok\r\n'); else if (c === 'MAIL') s.write('250 ok\r\n');
      else if (c === 'RCPT') s.write(opts.rejectRcpt ? '550 no\r\n' : '250 ok\r\n'); else if (c === 'DATA') { data = true; s.write('354 go\r\n'); } else if (c === 'QUIT') { s.write('221 bye\r\n'); s.end(); } } });
  });
  return new Promise<{ port: number; seen: string[]; close: () => void }>((res) => srv.listen(0, '127.0.0.1', () => res({ port: (srv.address() as net.AddressInfo).port, seen, close: () => srv.close() })));
}

describe('mailer (SMTP, no third-party package)', () => {
  it('is off without SMTP_HOST, needs a sender when on, and prefers the configured public URL over a request-supplied host', () => {
    expect(mailConfig({} as any)).toBeNull(); expect(() => mailConfig({ SMTP_HOST: 'h' } as any)).toThrow(/MAIL_FROM/);
    expect(appBaseUrl('http://evil.example', { APP_BASE_URL: 'https://app.example.com/' } as any)).toBe('https://app.example.com'); expect(appBaseUrl('http://localhost:3100', {} as any)).toBe('http://localhost:3100');
  });
  it('never shows the sign-in code on screen once a real mail server is set', () => {
    expect(showCodeOnScreen({ SHOW_DEV_LINKS: 'true' } as any)).toBe(true); expect(showCodeOnScreen({ SHOW_DEV_LINKS: 'true', SMTP_HOST: 'smtp.example' } as any)).toBe(false); expect(showCodeOnScreen({} as any)).toBe(false);
  });
  it('delivers a message with AUTH, dot-stuffing and a clean envelope; refuses header injection and bad addresses', async () => {
    const f = await fake(); const cfg = { host: '127.0.0.1', port: f.port, secure: false, user: 'resend', pass: 'secret', from: 'no-reply@company.example' };
    await sendMail(cfg, { to: 'asha@company.example', subject: 'Hi', text: 'line one\n.starts with a dot\nlink' }); f.close();
    expect(f.seen.some((l) => l.startsWith('AUTH PLAIN'))).toBe(true); expect(f.seen).toContain('MAIL FROM:<no-reply@company.example>'); expect(f.seen).toContain('RCPT TO:<asha@company.example>');
    expect(f.seen.find((l) => l.startsWith('BODY:'))).toContain('..starts with a dot'); // stuffed on the wire; the server un-stuffs it
    await expect(sendMail(cfg, { to: 'a@b.example', subject: 'x\r\nBcc: evil@x.example', text: 't' })).rejects.toThrow(/Line breaks/);
    await expect(sendMail(cfg, { to: 'a@b.example\r\nRCPT TO:<x@y.example>', subject: 's', text: 't' })).rejects.toThrow(/Invalid address/);
  });
  it('a refused recipient or a dead server is a quiet false, never a thrown detail', async () => {
    const f = await fake({ rejectRcpt: true }); const save = { ...process.env };
    Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(f.port), SMTP_SECURE: 'false', MAIL_FROM: 'no-reply@company.example' });
    expect(await sendLink('a@b.example', 'signin', 'http://x/auth/accept?token=T')).toBe(false); f.close();
    process.env.SMTP_PORT = '1'; expect(await sendLink('a@b.example', 'invite', 'http://x')).toBe(false);
    for (const k of ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'MAIL_FROM']) { if (save[k] === undefined) delete process.env[k]; else process.env[k] = save[k]; }
  });
  it('the test adapter writes to an outbox only when no SMTP host is set; a real host always wins; production-clean env writes nothing', async () => {
    const { mkdtemp, readdir, readFile, rm } = await import('node:fs/promises'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
    const { sendCode, mailMode } = await import('../src/lib/mailer');
    const dir = await mkdtemp(join(tmpdir(), 'td-mail-')); const save = { ...process.env };
    try {
      process.env.STORAGE_DIR = dir; delete process.env.SMTP_HOST; delete process.env.MAIL_ADAPTER;
      expect(mailMode()).toBeNull(); expect(await sendCode('a@b.example', '123456')).toBe(false); await expect(readdir(join(dir, 'mail-outbox'))).rejects.toThrow(); // nothing configured: nothing written
      process.env.MAIL_ADAPTER = 'test'; expect(mailMode()).toBe('test'); expect(await sendCode('a@b.example', '123456')).toBe(true);
      const f = await readdir(join(dir, 'mail-outbox')); expect(f).toHaveLength(1); expect(JSON.parse(await readFile(join(dir, 'mail-outbox', f[0]), 'utf8')).to).toBe('a@b.example');
      process.env.SMTP_HOST = '127.0.0.1'; expect(mailMode()).toBe('smtp');
    } finally { for (const k of ['STORAGE_DIR', 'SMTP_HOST', 'MAIL_ADAPTER']) { if (save[k] === undefined) delete process.env[k]; else process.env[k] = save[k]; } await rm(dir, { recursive: true, force: true }); }
  });
});
