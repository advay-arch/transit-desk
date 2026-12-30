// Outgoing email for invite and sign-in links, over plain SMTP (staging/production: Resend SMTP with the approved company-domain sender).
// Nothing is sent unless SMTP_HOST is set. The message body (it carries a one-time link) is never logged. No third-party package: a small SMTP client.
import net from 'node:net';
import tls from 'node:tls';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export interface MailConfig { host: string; port: number; secure: boolean; user?: string; pass?: string; from: string }
export function mailConfig(env = process.env): MailConfig | null {
  if (!env.SMTP_HOST) return null;
  if (!env.MAIL_FROM) throw new Error('MAIL_FROM (the approved sender address) is required when SMTP_HOST is set');
  return { host: env.SMTP_HOST, port: Number(env.SMTP_PORT ?? (env.SMTP_SECURE === 'false' ? 587 : 465)), secure: env.SMTP_SECURE !== 'false', user: env.SMTP_USER, pass: env.SMTP_PASS, from: env.MAIL_FROM };
}
/** Public base URL for links in email. Prefer the configured one: a Host header the caller controls must never decide where a sign-in link points. */
/** Test adapter: with MAIL_ADAPTER=test and no SMTP_HOST, messages are written to <STORAGE_DIR>/mail-outbox instead of sent. A real SMTP_HOST always wins. */
export const mailMode = (env = process.env): 'smtp' | 'test' | null => env.SMTP_HOST ? 'smtp' : env.MAIL_ADAPTER === 'test' ? 'test' : null;
/** Staging aid: show the sign-in code on the page. Never once a real mail server is set, or knowing a staff email would be enough to sign in. */
export const showCodeOnScreen = (env = process.env) => env.SHOW_DEV_LINKS === 'true' && !env.SMTP_HOST;
async function outbox(m: { to: string; subject: string; text: string }) {
  const dir = join(resolve(process.env.STORAGE_DIR ?? '.storage'), 'mail-outbox'); await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${Date.now()}-${randomUUID()}.json`), JSON.stringify({ ...m, at: new Date().toISOString() }));
}
export const appBaseUrl = (requestOrigin: string, env = process.env) => (env.APP_BASE_URL ?? requestOrigin).replace(/\/+$/, '');

const ADDR = /^[^\s<>@,;:"\r\n]+@[^\s<>@,;:"\r\n]+\.[^\s<>@,;:"\r\n]+$/;
const clean = (s: string) => { if (/[\r\n]/.test(s)) throw new Error('Line breaks are not allowed in a header'); return s; };

export async function sendMail(cfg: MailConfig, m: { to: string; subject: string; text: string }): Promise<void> {
  if (!ADDR.test(m.to) || !ADDR.test(cfg.from)) throw new Error('Invalid address');
  clean(m.subject); // refuse before connecting
  const sock: net.Socket = await new Promise((resolve, reject) => {
    const s = cfg.secure ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, () => resolve(s)) : net.connect({ host: cfg.host, port: cfg.port }, () => resolve(s));
    s.setTimeout(10000, () => { s.destroy(new Error('SMTP timeout')); }); s.once('error', reject);
  });
  let buf = ''; const waiters: ((l: string) => void)[] = []; let fail: ((e: Error) => void) | null = null;
  sock.on('data', (d) => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\r\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 2); if (/^\d{3} /.test(line)) waiters.shift()?.(line); } });
  sock.on('error', (e) => fail?.(e)); sock.on('close', () => fail?.(new Error('SMTP connection closed')));
  const reply = (): Promise<string> => new Promise((res, rej) => { fail = rej; waiters.push(res); });
  const say = async (cmd: string, ok: RegExp) => { const p = reply(); sock.write(cmd + '\r\n'); const r = await p; if (!ok.test(r)) throw new Error(`SMTP refused: ${r.slice(0, 3)}`); };
  try {
    const greet = await reply(); if (!/^220/.test(greet)) throw new Error('SMTP greeting refused');
    await say(`EHLO transit-desk`, /^250/);
    if (cfg.user) await say(`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.pass ?? ''}`).toString('base64')}`, /^235/);
    await say(`MAIL FROM:<${cfg.from}>`, /^250/); await say(`RCPT TO:<${m.to}>`, /^25[01]/); await say('DATA', /^354/);
    const body = m.text.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
    const p = reply(); sock.write(`From: ${clean(cfg.from)}\r\nTo: ${clean(m.to)}\r\nSubject: ${clean(m.subject)}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n.\r\n`); if (!/^250/.test(await p)) throw new Error('SMTP did not accept the message');
    await say('QUIT', /^221/).catch(() => undefined);
  } finally { sock.destroy(); }
}

/** Sends the 6-digit sign-in code; same silent-failure contract as sendLink. */
export async function sendCode(to: string, code: string): Promise<boolean> {
  try {
    const msg = { to, subject: `Your TripPe code: ${code}`, text: `Your TripPe sign-in code is ${code}\n\nIt works once and expires in 15 minutes. Never share it. If you did not try to sign in, ignore this email.\n` };
    if (mailMode() === 'test') { await outbox(msg); return true; }
    const cfg = mailConfig(); if (!cfg) return false;
    await sendMail(cfg, msg);
    return true;
  } catch (e) { console.error(`mail not sent (${(e as Error).message})`); return false; }
}

/** Sends a one-time link; returns false (never throws, never says why to the caller) so the page cannot reveal whether an address exists. */
export async function sendLink(to: string, kind: 'signin' | 'invite', link: string): Promise<boolean> {
  try {
    const cfg0 = mailMode() === 'test'; const cfg = cfg0 ? null : mailConfig(); if (!cfg && !cfg0) return false;
    const msg = { to, subject: kind === 'invite' ? 'Your TripPe invitation' : 'Your TripPe sign-in link',
      text: `${kind === 'invite' ? 'You have been invited to TripPe.' : 'Use this link to sign in to TripPe.'}\n\n${link}\n\nThe link works once and expires. If you did not expect this email, ignore it.\n` };
    if (cfg0) { await outbox(msg); return true; }
    await sendMail(cfg!, msg);
    return true;
  } catch (e) { console.error(`mail not sent (${(e as Error).message})`); return false; }
}
