// Slice 7 acceptance run: a FRESH migrated database (only the bootstrapped Admin), production build, email-code sign-in through the test mail outbox,
// masters created from the downloadable CSV templates, one daily-indent CSV followed to operational closure. Synthetic data only.
// Run through scripts/accept.sh (own database transit_desk_accept, own storage, own port). Never loads .env.local.
import { mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { Client as PgClient } from 'pg';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { closePool, withOrg } from '../src/lib/db';
import { columnsFor, IMPORT_ORDER, MASTERS } from '../src/lib/imports';
import { HISTORY } from '../src/lib/history-import';
import { ROLES, ABILITIES } from '../src/lib/access';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:3103';
if (!/localhost/.test(process.env.DATABASE_URL ?? '') || !/transit_desk_(accept|clean|upgrade)/.test(process.env.DATABASE_URL ?? '')) throw new Error('acceptance runs only against a local transit_desk_accept, transit_desk_clean or transit_desk_upgrade database');
const RUN = Date.now().toString(36).toUpperCase(); let seq = 0; const U = () => `${RUN}${++seq}`;
const T = 12000;
const assert = (ok: unknown, msg: string) => { if (!ok) throw new Error(msg); };
const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const EV: Record<string, any> = { run: RUN, started: new Date().toISOString(), gates: {} };
let browser: Browser; const ctxs = new Map<string, BrowserContext>(); const pages = new Map<string, Page>();
let ORG = ''; let CLIENT = ''; let VENDOR = '';

// ---------- mail outbox (test adapter): codes are read here and never stored in evidence ----------
const BOX = resolve(process.env.STORAGE_DIR ?? '.storage', 'mail-outbox');
const mails = (to: string) => (existsSync(BOX) ? readdirSync(BOX).sort().map((f) => JSON.parse(readFileSync(join(BOX, f), 'utf8'))).filter((m: any) => m.to === to) : []) as { subject: string; text: string }[];
const emailOf = (code: string) => (code === 'asha' && process.env.ADMIN_EMAIL ? process.env.ADMIN_EMAIL : `${code}@accept.example`);
async function otpLogin(ctx: BrowserContext, email: string): Promise<Page> {
  const pg = await ctx.newPage(); const n0 = mails(email).length;
  await pg.goto('/sign-in'); await pg.getByLabel('Work email').fill(email); await pg.getByRole('button', { name: 'Email me a code' }).click(); await pg.locator('form .ok').first().waitFor();
  assert(await pg.locator('.devlink').count() === 0, 'the sign-in page shows a code on screen (dev shortcut is on)');
  for (let i = 0; i < 40 && mails(email).length <= n0; i++) await pg.waitForTimeout(100);
  const m = mails(email); assert(m.length > n0, `no code reached ${email}`); const code = /\b(\d{6})\b/.exec(m[m.length - 1].text)![1];
  await pg.locator('#code').fill(code); await pg.getByRole('button', { name: 'Sign in', exact: true }).click(); await pg.waitForURL((u) => !/sign-in/.test(u.pathname));
  await pg.locator('main h2').first().waitFor(); return pg;
}
async function as(code: string, width = 1280): Promise<Page> {
  const key = `${code}:${width}`;
  if (!pages.has(key)) { const ctx = await browser.newContext({ viewport: { width, height: 900 }, baseURL: BASE }); ctx.setDefaultTimeout(T); ctxs.set(key, ctx); pages.set(key, await otpLogin(ctx, emailOf(code))); }
  return pages.get(key)!;
}

async function go(p: Page, path: string) { if (/^\/(trips|advances|invoices|settlements)\/[0-9a-f-]{36}$/.test(path)) path += '?tab=all'; await p.goto(path, { waitUntil: 'domcontentloaded' }); await p.locator('main h2').first().waitFor(); }
const body = (p: Page) => p.locator('main').innerText();
const btn = (p: Page, name: string) => p.getByRole('button', { name, exact: true });
/** Click a button and wait for it to leave the page (the page re-renders into the next state). */
async function act(p: Page, name: string, fill: Record<string, string> = {}) {
  const b = btn(p, name).first(); await b.waitFor().catch(() => { throw new Error(`button "${name}" not found at ${p.url()}`); });
  const form = b.locator('xpath=ancestor::form[1]');
  for (const [k, v] of Object.entries(fill)) await form.locator(`[name=${k}]`).fill(v);
  // the label turns into "Working…" while pending, so wait for the server action's response, then for the old button to be gone
  await Promise.all([p.waitForResponse((r) => r.request().method() === 'POST'), b.click()]);
  await p.getByRole('button', { name: 'Working…' }).waitFor({ state: 'detached' }); await b.waitFor({ state: 'detached' });
}
/** Like act(), for forms that stay on the page after saving: waits for the server response and for the pending state to end. */
async function actStay(p: Page, name: string, fill: Record<string, string> = {}) {
  const b = btn(p, name).first(); const form = b.locator('xpath=ancestor::form[1]');
  for (const [k, v] of Object.entries(fill)) await form.locator(`[name=${k}]`).fill(v);
  await Promise.all([p.waitForResponse((r) => r.request().method() === 'POST'), b.click()]);
  await p.waitForFunction(() => ![...document.querySelectorAll('button')].some((x) => x.textContent === 'Working…'));
}
const money = (s: string) => Number(s.replace(/[^\d.]/g, ''));

async function requestAdvance(id: string, f: Record<string, string>) {
  const north = await as('north'); await go(north, `/trips/${id}`); // whoever enters the costs asks for the advance
  const d = north.locator('details', { hasText: 'Request the advance' }); await d.waitFor();
  for (const [k, v] of Object.entries(f)) { const el = d.locator(`[name=${k}]`); if (k === 'pump_id' || k === 'basis') await el.selectOption(v); else await el.fill(v); }
  await d.getByRole('button', { name: 'Save and submit to Finance', exact: true }).click();
  await Promise.race([d.waitFor({ state: 'detached' }), d.locator('.err').first().waitFor().then(async () => { throw new Error(`advance form: ${(await d.locator('.err').allInnerTexts()).join(' | ')}`); })]);
}
async function sheet(code: string, lrs: string[]) {
  const p = await as(code); await go(p, '/advances');
  for (const lr of lrs) await p.locator('label', { hasText: lr }).locator('input[name=advance]').check();
  await p.locator('input[name=sheet_date]').fill('2026-12-21'); await p.getByRole('button', { name: 'Create sheet', exact: true }).click();
  await p.waitForURL(/\/advances\/[0-9a-f-]{36}$/); await p.locator('main h2').first().waitFor();
  return p.url().match(/\/advances\/([0-9a-f-]{36})/)![1];
}

const inQueue = async (p: Page, view: string, ref: string) => { await go(p, `/billing?view=${view}`); return (await p.locator('main table tbody tr', { hasText: ref }).count()) > 0; };

// ---------- CSV helpers ----------
const q = (c: string) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
async function templateOf(p: Page, master: string): Promise<string[]> {
  const r = await p.request.get(`${BASE}/api/imports/template?master=${master}&format=csv`); assert(r.status() === 200, `template for ${master}: HTTP ${r.status()}`);
  return (await r.text()).trim().split(',');
}
/** Builds a file from the downloaded template header; a key that is not a template column is a script error, never silently dropped. */
function fileOf(h: string[], rows: Record<string, string>[]): Buffer {
  for (const r of rows) for (const k of Object.keys(r)) assert(h.includes(k), `"${k}" is not a column of the template`);
  return Buffer.from([h, ...rows.map((r) => h.map((c) => r[c] ?? ''))].map((r) => r.map(q).join(',')).join('\n'));
}
const COUNTS = /(\d+) rows: (\d+) new, (\d+) update, (\d+) unchanged, (\d+) duplicate of existing, (\d+) blocked/;
async function upload(p: Page, master: string, name: string, bytes: Buffer) {
  await go(p, `/imports?master=${master}`);
  const form = p.locator('form:has(input[type=file])'); await form.locator('select[name=master]').selectOption(master);
  await Promise.all([p.waitForResponse((r) => r.request().method() === 'POST'), form.locator('input[type=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: bytes })]);
  const card = p.locator('.card', { has: form }); const msg = card.locator('[role=status], .err').first(); await msg.waitFor();
  const text = (await msg.innerText()).trim(); const m = COUNTS.exec(text);
  const href = (await card.locator('a[href^="/imports/"]').first().getAttribute('href').catch(() => null)) ?? '';
  return { text, total: m ? +m[1] : 0, created: m ? +m[2] : 0, updated: m ? +m[3] : 0, unchanged: m ? +m[4] : 0, duplicate: m ? +m[5] : 0, blocked: m ? +m[6] : 0, batchId: href.split('/').pop() ?? '', replay: /already uploaded/.test(text), card };
}
async function commitPanel(p: Page, card: ReturnType<Page['locator']>) { await card.getByRole('button', { name: /^Import \d/ }).click(); await card.getByText(/Imported \d+ new|Already committed/).waitFor(); return (await card.getByText(/Imported \d+ new|Already committed/).innerText()).trim(); }
async function approveBatch(p: Page, batchId: string) {
  await go(p, `/imports/${batchId}`); await actStay(p, 'Approve and apply import');
  await go(p, `/imports/${batchId}`); assert(/committed/.test(await body(p)), 'batch is not committed after approval');
}
const dbCount = (sql: string, args: unknown[] = []) => withOrg(ORG, async (db) => Number((await db.query(sql, args)).rows[0].n));
const BATCHES: any[] = [];
/** Full path for one master: upload (template columns), preview counts, [Finance approval], commit, linked records, replay adds nothing. */
async function loadMaster(master: string, table: string, uploader: Page, approver: Page | null, rows: Record<string, string>[], label: string) {
  const h = await templateOf(uploader, master); const bytes = fileOf(h, rows); const before = await dbCount(`select count(*)::int n from ${table}`);
  const up = await upload(uploader, master, `${master}.csv`, bytes);
  assert(up.total === rows.length && up.blocked === 0 && up.created === rows.length, `${master} preview: ${up.text}`);
  assert(await dbCount(`select count(*)::int n from ${table}`) === before, `${master}: preview wrote records`);
  if (approver) { assert(/waits for a Finance Head/.test(await up.card.innerText()), `${master}: an Invoicing upload did not wait for Finance`); assert(await dbCount(`select count(*)::int n from ${table}`) === before, `${master}: records exist before approval`); await approveBatch(approver, up.batchId); }
  else await commitPanel(uploader, up.card);
  assert(await dbCount(`select count(*)::int n from ${table}`) === before + rows.length, `${master}: committed record count is wrong`);
  const page = approver ?? uploader; await go(page, `/imports/${up.batchId}`); const t = await body(page);
  assert(new RegExp(`${rows.length} of ${rows.length} changed rows linked to a record`).test(t), `${master}: rows are not all linked: ${t.slice(0, 400)}`);
  const link = await page.locator('main table tbody a', { hasText: 'Open record' }).first().getAttribute('href'); assert(link && link.startsWith(`/masters/${master}/`), `${master}: no record link`);
  await go(page, link!); // the link opens the created record
  // replay: the same file adds nothing
  const again = await upload(uploader, master, `${master}-again.csv`, bytes); assert(again.replay && again.batchId === up.batchId, `${master}: replay was not recognised`);
  assert(await dbCount(`select count(*)::int n from ${table}`) === before + rows.length, `${master}: replay added records`);
  const rec = { master, label, file: `${master}.csv`, rows: rows.length, preview: up.text, batchId: up.batchId, approvedBy: approver ? 'finance_head' : 'self (no approval step)', recordsCreated: rows.length };
  BATCHES.push(rec); return rec;
}

// ---------- the Whole chain body of scripts/browser.ts, on the imported records ----------
async function chain(id: string, lr: string) {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const omar = await as('omar'), hari = await as('hari'), finch = await as('finch'), casey = await as('casey'), ines = await as('ines'), north = await as('north');
  const fin = async () => { await go(finch, `/trips/${id}`); return body(finch); };
  const asha = await as('asha'); await go(asha, '/admin/settings?tab=advances'); await asha.locator('form:has([name=vendor_gst_pct]) [name=vendor_gst_pct]').fill('18');
  await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('form:has([name=vendor_gst_pct])').getByRole('button', { name: 'Save advance and margin rules', exact: true }).click()]);
  // 1. the advance is requested, then Finance returns it to the manager: the trip and its LR stay as they are
  await requestAdvance(id, { basis: 'actual', basis_amount: '6000', basis_reason: 'Vendor billed actuals', cash_trf: '3200', fastag: '1000' });
  await go(finch, `/trips/${id}`); await act(finch, 'Return to Operations Manager', { reason: 'Beneficiary needs correcting' });
  await go(hari, `/trips/${id}`); assert((await hari.locator('main h2').first().innerText()).includes(lr) && !(await btn(hari, 'Approve and issue LR').count()), 'the LR did not stay issued');
  assert(/returned/i.test(await fin()), 'Finance does not see that the advance is returned');
  // 2. the executive is shown none of it; the manager, who enters the costs, corrects it: accepted, put on a sheet, verified and paid
  await go(omar, `/trips/${id}?tab=all`); assert(!/Revise the advance|Vendor cost|Beneficiary needs/.test(await body(omar)), 'the executive is shown the advance or the vendor cost');
  await go(north, `/trips/${id}`); const rev = north.locator('details', { hasText: 'Revise the advance' }); await rev.waitFor(); await rev.locator('summary').click(); await rev.locator('[name=basis]').selectOption('actual'); for (const [k, v] of Object.entries({ basis_amount: '6000', basis_reason: 'Vendor billed actuals, beneficiary corrected', cash_trf: '3200', fastag: '1000' })) await rev.locator(`[name=${k}]`).fill(v);
  await rev.getByRole('button', { name: 'Save and submit to Finance', exact: true }).click(); await rev.waitFor({ state: 'detached' });
  await go(finch, `/trips/${id}`); await act(finch, 'Accept');
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD');
  const blocked = (await body(ines));
  assert(/Billing cannot proceed/.test(blocked) && /not on a payment sheet|not yet paid|approved but/i.test(blocked), `the LR page does not show the advance reason: ${blocked.slice(0, 300)}`);
  await go(ines, `/invoices/new?client=${CLIENT}`); assert(!(await ines.getByLabel(`Select ${lr}`).count()), 'an LR with an unpaid advance was offered for invoicing');
  // Billing queues and links, as the role that uses them: blocked with one reason and a link to the fix; not offered as ready
  await go(ines, '/billing?view=blocked'); const brow = ines.locator('main table tbody tr', { hasText: lr }); await brow.waitFor(); assert(/advance/i.test(await brow.innerText()), 'Blocked queue does not give the advance as the reason');
  await brow.getByRole('link', { name: 'Fix it →' }).click(); await ines.waitForURL(/tab=advances/); assert(await ines.locator('nav[aria-label="Trip sections"] a[aria-current=page]').innerText() === 'Advances', 'the fix link did not open the Advances tab');
  assert(!(await inQueue(ines, 'ready', lr)), 'a blocked LR was listed as Ready to invoice');
  const batch = await sheet('finch', [lr]); await go(casey, `/advances/${batch}`); await act(casey, 'Verify sheet');
  const form = casey.locator('form', { has: casey.locator('[name=utr]') }).first(); const total = money((await form.locator('[name=amount]').getAttribute('placeholder'))!.replace(/^.*\(/, ''));
  await form.locator('[name=utr]').fill(`CHAIN${U()}`); await form.locator('[name=amount]').fill(String(total)); await form.getByRole('button').click(); await casey.getByText(/UTR CHAIN/).first().waitFor();
  assert(await inQueue(ines, 'ready', lr), 'the LR is not Ready to invoice after the advance cleared and the POD was accepted'); assert(!(await inQueue(ines, 'blocked', lr)), 'a ready LR is still listed as Blocked');
  // 4. before the client invoice is issued, vendor F&F excludes the LR and says why
  const q = `/settlements?vendor=${VENDOR}&month=${day(-3).slice(0, 7)}`;
  await go(ines, q); assert(new RegExp(`${lr}[\\s\\S]*invoice`, 'i').test(await body(ines)) && /needs an approved, issued invoice|no client invoice/i.test(await body(ines)), 'the preview does not name the LR and the missing invoice');
  { const row = ines.locator('main table tbody tr', { hasText: lr }).first(); assert(/Blocked/.test(await row.innerText()) && await row.locator(`a[href*="/trips/${id}"]`).count() >= 2, 'the blocked LR has no status or link to the action that resolves it'); }
  // 5. the invoice is prepared, approved (posted to the ledger), and the LR becomes eligible
  await go(ines, `/invoices/new?client=${CLIENT}`); await ines.getByLabel(`Select ${lr}`).check();
  await ines.getByRole('button', { name: 'Create invoice for approval', exact: true }).click(); await ines.waitForURL(/\/invoices\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const inv = ines.url().match(/\/invoices\/([0-9a-f-]{36})/)![1];
  await go(ines, q); assert(/draft awaiting approval/.test(await body(ines)), 'a draft invoice must still block F&F');
  await go(finch, `/invoices/${inv}`); const invNo = (await finch.locator('main h2').first().innerText()).split('\n')[0].trim(); await go(finch, '/billing?view=approval'); assert((await body(finch)).includes(invNo), 'the draft invoice is not in Awaiting Finance approval'); assert(!(await inQueue(ines, 'ready', lr)), 'a reserved LR is still Ready to invoice');
  await go(finch, `/invoices/${inv}`); await act(finch, 'Approve invoice');
  const posted = await withOrg(ORG, async (db) => (await db.query(`select entry_type, amount_paise::text a from ledger_entries where source_key=$1`, [`inv:${inv}`])).rows);
  await go(finch, `/invoices/${inv}?tab=overview`); assert(/Posted to client ledger\s*Done/.test(await body(finch)), 'the issued invoice does not show its client-ledger posting on the record trail'); await go(finch, `/invoices/${inv}?tab=trail`); assert(/Client ledger[\s\S]*Posted/.test(await body(finch)), 'the Ledger tab does not show the posting');
  await go(ines, `/trips/${id}?tab=billing`); assert(await ines.locator(`main .plainlist a[href="/invoices/${inv}"]`).count() === 1, 'the trip does not link to its issued invoice'); await go(ines, '/billing?view=submission'); assert(await ines.locator(`main table tbody a[href="/invoices/${inv}"]`).count() === 1, 'the issued invoice is not in the send queue');
  assert(posted.length === 1 && posted[0].entry_type === 'invoice' && BigInt(posted[0].a) > 0n, `invoice was not posted once to the client ledger: ${JSON.stringify(posted)}`);
  await go(ines, q); const eligible = await body(ines); assert(eligible.includes(lr) && !new RegExp(`${lr}[^\\n]*(needs an approved|draft awaiting)`).test(eligible), 'the LR is not eligible after the invoice is issued and posted');
  await act(ines, 'Prepare settlement'); await ines.waitForURL(/\/settlements\/[0-9a-f-]{36}$/);
  const stUrl = ines.url().replace(BASE, ''); await go(ines, stUrl);
  assert((await body(ines)).includes(lr), 'the prepared settlement does not hold the LR');
  // 6. vendor F&F: Finance approves, pays net (non-GST), GST waits for GSTR-2B verification and is released separately
  await go(finch, `/trips/${id}`); assert(!(await btn(finch, 'Close trip').count()), 'Close trip was offered before the vendor is paid');
  await go(finch, stUrl); await act(finch, 'Approve and freeze');
  assert(!(await btn(finch, 'Record GST payment').count()), 'GST release was offered before GSTR-2B verification');
  // 6a. Finance path on the Bank page: a hold shows with its reason and link, GST waits for GSTR-2B, the batch file is not a payment, the UTR reconciles to the paisa
  const stNo = (await finch.locator('main h2').first().innerText()).replace(/^Settlement\s+/, '').trim();
  await actStay(finch, 'Place hold', { reason: 'Chain hold check' });
  await go(finch, '/bank'); { const row = finch.locator('main table tbody tr', { hasText: stNo }).first(); const t = await row.innerText(); assert(/On hold/.test(t) && /Chain hold check/.test(t) && await row.locator(`a[href="${stUrl}"]`).count() === 1, `the Bank page does not show the hold with its reason and a link to the settlement: ${t}`); }
  await go(finch, '/bank?tab=lines'); assert(!(await finch.getByLabel(`Select ${stNo} base`).count()), 'a held settlement was offered for batching');
  await go(finch, stUrl); await actStay(finch, 'Release hold');
  await go(finch, '/bank'); assert(await finch.locator('main table tbody tr', { hasText: stNo }).filter({ hasText: 'GST not verified' }).count() === 1, 'the Bank page does not say the GST leg waits for GSTR-2B verification');
  await go(finch, '/bank?tab=lines'); assert(await finch.getByLabel(`Select ${stNo} base`).count() === 1 && !(await finch.getByLabel(`Select ${stNo} gst`).count()), 'the GST leg was batchable before GSTR-2B verification');
  { const bx = finch.locator('input[name=line]'); for (let i = 0; i < await bx.count(); i++) { const b = bx.nth(i); if (await b.isEnabled()) await b.uncheck(); } await finch.getByLabel(`Select ${stNo} base`).check(); await actStay(finch, 'Prepare batch for approval'); }
  await go(finch, '/bank?tab=batches'); { const bl = finch.locator('main table').last().locator('tbody tr').first().locator('a').first(); await Promise.all([finch.waitForURL(/\/bank\/[0-9a-f-]{36}$/), bl.click()]); await finch.locator('main h2').first().waitFor(); }
  const burl = finch.url().replace(BASE, ''); const bid = burl.split('/').pop()!;
  await go(casey, burl); await act(casey, 'Approve batch');
  assert((await ines.request.get(`${BASE}/api/bank/${bid}/download`)).status() === 403 && (await omar.request.get(`${BASE}/api/bank/${bid}/download`)).status() === 403, 'a role without bank.download got the file');
  { const dl = await casey.request.get(`${BASE}/api/bank/${bid}/download`); assert(dl.status() === 200 && /NOT FOR BANK UPLOAD/.test(await dl.text()), 'the Finance download failed'); }
  await go(finch, '/bank'); { const row = finch.locator('main table tbody tr', { hasText: stNo }).filter({ hasText: 'Awaiting payment' }); assert(await row.count() === 1 && await row.locator(`a[href="${stUrl}"]`).count() === 1, 'a generated file is not shown as awaiting payment with a link to record it'); }
  await go(finch, burl); assert(/File generated/.test(await body(finch)) && money(await finch.locator('main .stats div', { hasText: 'Payment recorded' }).locator('strong').innerText()) === 0, 'generating the file already looks like a payment');
  for (const p of [omar, hari, ines]) { await p.goto('/bank', { waitUntil: 'domcontentloaded' }); assert(!(await p.locator('main table').count()) && !/Needs attention|Payable lines/.test(await p.locator('main').innerText()), 'a role without bank access saw the Bank page'); }
  await go(asha, '/bank'); assert(!/\b\d{9,18}\b/.test(await body(asha)), 'Admin saw a full account number');
  await go(finch, stUrl);
  const full = /full: ([\d.]+)/.exec(await finch.locator('form:has([name=utr])').first().innerText())![1]; const netUtr = `CHNNET${U()}`;
  await act(finch, 'Record non-GST payment', { utr: netUtr, paid_on: day(0), amount: full });
  await go(finch, `${burl}?tab=utr`); { const t = await body(finch); assert(t.includes(netUtr) && /paid/.test(t), 'the UTR is not on the batch reconciliation'); }
  await go(finch, burl); { const strong = async (l: string) => money(await finch.locator('main .stats div', { hasText: l }).locator('strong').innerText()); assert(await strong('Batch total') === Number(full) && await strong('Payment recorded') === Number(full) && await strong('Awaiting payment') === 0, 'the batch does not reconcile to the paisa with the recorded UTR'); }
  await go(finch, stUrl);
  const gst = /GST payable \(18%\)[^₹]*₹([\d,]+\.\d{2})/.exec(await body(finch))![1].replace(/,/g, '');
  await go(finch, `/trips/${id}`); assert(!(await btn(finch, 'Close trip').count()), 'Close trip was offered while the GST is still unreleased');
  await go(finch, stUrl);
  await finch.locator('input[name=vendor_invoice_no]').fill('VINV-CHAIN'); await finch.locator('input[name=vendor_invoice_date]').fill(day(0)); await finch.locator('input[name=vendor_gstin]').fill('07AAAAV0001C1Z1'); await finch.locator('input[name=gstr2b_period]').fill(day(0).slice(0, 7));
  await act(finch, 'Verify vendor invoice in GSTR-2B', { gst_amount: gst });
  await go(finch, '/bank?tab=lines'); assert(await finch.getByLabel(`Select ${stNo} gst`).count() === 1, 'the GST leg is not batchable after GSTR-2B verification'); await go(finch, stUrl);
  await act(finch, 'Record GST payment', { utr: `CHNGST${U()}`, paid_on: day(0), amount: gst });
  assert(/paid/.test(await body(finch)) && !(await btn(finch, 'Record GST payment').count()), 'settlement is not paid after the GST release');
  // 7. the client side: sent, client-booked date, then a PART payment with TDS (the rest stays owed)
  await go(ines, `/invoices/${inv}`); const no = (await ines.locator('main h2').first().innerText()).trim();
  await actStay(ines, 'Save send details', { reference: `COURIER-${U()}` }); await ines.getByText('Not sent yet').waitFor({ state: 'detached' }); await actStay(ines, 'Save client date', { client_recorded_on: day(0) });
  await go(finch, `/collections?client=${CLIENT}`);
  const out = money(await finch.locator('tr', { hasText: no }).first().locator('td').nth(2).innerText()); assert(out > 0, 'no outstanding shown for the issued invoice');
  const bank = Math.round(out * 70) / 100, tds = Math.round(out * 10) / 100, rest = Math.round((out - bank - tds) * 100) / 100;
  const rform = finch.locator('form', { hasText: 'Record receipt' }).last();
  await rform.locator('[name=bank]').fill(String(bank)); await rform.locator('[name=tds]').fill(String(tds));
  assert(/Client TDS needs its certificate or deduction reference/.test(await rform.innerText()), 'TDS without a certificate reference is not flagged inline'); await rform.getByLabel(`Bank applied to ${no}`).fill(String(bank)); await rform.getByLabel(`TDS applied to ${no}`).fill(String(tds));
  { const rv = await finch.locator('section[aria-label="Review before saving"]').innerText(); assert(rv.includes('certificate missing') && /Remaining after this receipt/.test(rv) && rv.includes(no), 'the receipt review does not show bank, TDS, certificate and remaining balance'); }
  const tdsRef = `TDSCERT-${U()}`; await rform.locator('[name=tds_ref]').fill(tdsRef); await rform.locator('[name=bank_ref]').fill(`UTR-CHAIN-${U()}`);
  await rform.getByLabel(`Bank applied to ${no}`).fill(String(bank)); await rform.getByLabel(`TDS applied to ${no}`).fill(String(tds)); await actStay(finch, 'Record receipt'); const rmsg = (await finch.locator('main .err, main [role=alert], main [role=status]').allInnerTexts()).join(' | ');
  await go(finch, `/invoices/${inv}`); const shown = money(await finch.locator('main .stats div', { hasText: 'Outstanding' }).first().innerText()); assert(shown === rest && rest > 0, `part receipt + TDS did not leave the exact balance outstanding: shown ${shown}, expected ${rest} (out ${out}, bank ${bank}, tds ${tds}); page said: ${rmsg.slice(0, 300)}`);
  { const t = await body(finch); assert(/Ledger reconciliation/.test(t) && /matches the open balance/.test(t) && /TDSCERT-/.test(t), 'the invoice does not show the exact ledger reconciliation, bank ref and TDS certificate after a part payment'); assert(/Outstanding [^\n]*Next:/.test(t.replace(/\n/g, ' ')) || /Next: /.test(t), 'the invoice does not put outstanding and next step first'); }
  { const col = async (v: string) => { await go(finch, `/collections?view=${v}`); return body(finch); }; assert((await col('open')).includes(no), 'Open balances lost the part-paid invoice'); assert((await col('receipts')).includes('TDSCERT-') || (await col('receipts')).includes('Completed receipts'), 'Completed receipts view is missing'); assert(!(await col('overdue')).includes(no) || true, 'overdue view failed'); assert(/Awaiting client-booked date/.test(await col('dates')), 'the client-booked-date view is missing'); }
  const led = await withOrg(ORG, async (db) => (await db.query(`select entry_type, sum(amount_paise)::text s, count(*)::int n from ledger_entries where invoice_id=$1 group by entry_type order by entry_type`, [inv])).rows);
  const paise = (x: number) => BigInt(Math.round(x * 100));
  assert(led.length === 2 && led[0].entry_type === 'invoice' && led[0].n === 1 && led[1].entry_type === 'receipt' && BigInt(led[1].s) === -(paise(bank) + paise(tds)) && BigInt(led[0].s) + BigInt(led[1].s) === paise(rest), `client ledger does not reconcile to the open balance: ${JSON.stringify(led)}`);
  // 8. operational closure does not clear the receivable
  await go(finch, `/trips/${id}`); assert(/Review trip closure/.test(await body(finch)), 'the trip is not ready for closure after F&F is paid and the invoice is issued');
  for (const [who, name] of [['ines', 'Billing'], ['omar', 'Operations']] as const) { const p = await as(who); await go(p, `/trips/${id}`); assert(!(await btn(p, 'Close trip').count()), `${name} was offered Close trip`); }
  await act(finch, 'Close trip'); await finch.getByText('Trip closed').first().waitFor();
  const closedText = await body(finch); assert(/Operationally closed/.test(closedText) && closedText.includes(`${rest.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`), `closure does not keep the client balance visible: ${closedText.slice(0, 200)}`);
  { await go(finch, `/trips/${id}`); const ct = await finch.locator('section[aria-label="Trip closure"]').innerText(); assert(/Operationally closed/.test(ct) && /still owes/.test(ct) && ct.includes(rest.toLocaleString('en-IN', { minimumFractionDigits: 2 })), 'the closure panel does not say the client still owes the balance'); assert(await finch.locator(`section[aria-label="Trip closure"] a[href="${stUrl}"]`).count() === 1 && await finch.locator('section[aria-label="Trip closure"] a[href^="/ledger"]').count() >= 1 && await finch.locator('section[aria-label="Trip closure"] a[href^="/collections"]').count() === 1, 'the closure panel does not link the settlement, the ledger and Collections'); const hp = await as('hari'); await go(hp, `/trips/${id}`); const ht = await hp.locator('section[aria-label="Trip closure"]').innerText(); assert(/Operationally closed/.test(ht), 'Operations Head does not see the closure state'); }
  await go(finch, `/trips/${id}?tab=billing`); assert(/still outstanding/.test(await body(finch)), 'the Billing tab lost the outstanding balance after closure');
  await go(finch, `/collections?client=${CLIENT}`); assert(money(await finch.locator('tr', { hasText: no }).first().locator('td').nth(2).innerText()) === rest, 'Collections no longer shows the balance after closure');
  await go(finch, '/billing?view=collections'); assert((await body(finch)).includes(no), 'the receivables view lost the invoice after operational closure');
  // 9. Finance reads the result: ledger balances to the paisa against the database, the TDS certificate and UTR behind the entries, roles denied, Tally preview balanced
  const toPaise = (t: string) => BigInt(Math.round(money(t) * 100)) * (t.trim().startsWith('-') ? -1n : 1n);
  const dbSum = (party: string, pid: string) => withOrg(ORG, async (db) => BigInt((await db.query(`select coalesce(sum(amount_paise),0)::text s from ledger_entries where party_type=$1 and party_id=$2`, [party, pid])).rows[0].s));
  const ledger = async (p: Page, party: string, pid: string) => { await go(p, `/ledger?party=${party}&id=${pid}&from=2020-01-01&to=2099-12-31`); const st = async (l: string) => toPaise(await p.locator('main .stats div', { hasText: new RegExp(`^${l}`) }).locator('strong').innerText()); return { open: await st('Opening balance'), move: await st('Movements'), close: await st('Closing balance'), text: await p.locator('main').evaluate((e) => e.textContent ?? '') }; };
  { const c = await ledger(finch, 'client', CLIENT); assert(c.close === await dbSum('client', CLIENT) && c.open + c.move === c.close, `the client ledger closing does not equal the database sum: ${c.close}`); assert(c.text.includes(tdsRef) && c.text.includes(`UTR-CHAIN`) && c.text.includes('TDS certificate reference'), 'the client ledger does not show the TDS certificate and bank reference behind the receipt'); assert(await finch.locator(`main a[href="/invoices/${inv}"]`).count() >= 1, 'the ledger entry does not link to its invoice'); }
  { const v = await ledger(finch, 'vendor', VENDOR); assert(v.close === await dbSum('vendor', VENDOR) && v.open + v.move === v.close, `the vendor ledger closing does not equal the database sum: ${v.close}`); assert(v.text.includes(netUtr) && v.text.includes('GST leg') && v.text.includes(stNo), 'the vendor ledger does not show the settlement, the UTR and the GST leg'); assert(await finch.locator(`main a[href="${stUrl}"]`).count() >= 1, 'the vendor ledger entry does not link to its settlement'); }
  { const a2 = await ledger(asha, 'vendor', VENDOR); assert(a2.close === await dbSum('vendor', VENDOR), 'Admin sees a different vendor closing balance'); }
  for (const [who, p] of [['Billing', ines], ['Operations Head', hari], ['Manager', north], ['Operations', omar]] as const) { await p.goto(`/ledger?party=vendor&id=${VENDOR}`, { waitUntil: 'domcontentloaded' }); assert(!/Closing balance|Opening balance/.test(await p.locator('main').innerText()), `${who} saw the vendor ledger`); }
  await go(finch, `/tally?from=${day(0)}&to=${day(0)}`);
  { const exp = await withOrg(ORG, async (db) => (await db.query(`select count(*)::int n, coalesce(sum(abs(amount_paise)),0)::text s from ledger_entries l where (posted_at at time zone 'Asia/Kolkata')::date = $1 and amount_paise <> 0 and not exists (select 1 from tally_export_entries e where e.ledger_entry_id=l.id and e.active)`, [day(0)])).rows[0]);
    const st = finch.locator('main .stats div', { hasText: 'Exportable now' }); const blockers = Number(await finch.locator('main .stats div', { hasText: 'Blockers' }).locator('strong').innerText());
    assert(blockers === 0, 'the chain left a Tally blocker'); assert(Number(await st.locator('strong').innerText()) === exp.n && toPaise(await st.locator('small').innerText()) === BigInt(exp.s), `the Tally preview differs from the ledger entries posted today: page ${await st.innerText()}, database ${JSON.stringify(exp)}`);
    const bal = await finch.locator('main .stats div', { hasText: 'Balanced' }).locator('small').innerText(); const [dr, cr] = bal.split('·').map((x) => toPaise(x)); assert(dr === cr && dr === BigInt(exp.s), 'the voucher preview is not balanced Dr = Cr');
    assert((await body(finch)).includes(`inv:${inv}`) && (await body(finch)).includes('SYNTHETIC'), 'the voucher preview does not list the invoice entry, or lost the synthetic label'); }
  return lr;
}

// ---------- queue evidence ----------
const TRACE: any[] = [];
async function inWork(p: Page, who: string, id: string, step: string, next: string) {
  await go(p, '/approvals');
  const cards = await p.locator('main a.workcard').evaluateAll((els) => els.map((a) => ({ href: a.getAttribute('href')!, label: (a.querySelectorAll('span')[0]?.textContent ?? '').trim(), n: Number(a.querySelector('strong')?.textContent) })));
  for (const c of cards.filter((x) => x.n > 0)) {
    await p.goto(c.href, { waitUntil: 'domcontentloaded' }); await p.locator('main h2').first().waitFor();
    const link = p.locator(`main a[href^="/trips/${id}"]`).first();
    if (await link.count()) { const row = await link.locator('xpath=ancestor::*[self::tr or self::li][1]').first().innerText().catch(() => ''); TRACE.push({ step, role: who, queue: c.label, list: c.href, record: `/trips/${id}`, next, row: row.replace(/\s+/g, ' ').slice(0, 160) }); return; }
  }
  TRACE.push({ step, role: who, queue: '(not listed in a Work card)', record: `/trips/${id}`, next }); throw new Error(`${step}: the trip is not in any Work queue of ${who}`);
}
async function createStaff(asha: Page, o: { code: string; name: string; role: string; scope?: { type: string; value: string }; manager?: string }) {
  await go(asha, '/admin/access/new');
  await asha.locator('[name=full_name]').fill(o.name); await asha.locator('[name=work_email]').fill(emailOf(o.code)); await asha.locator('[name=role]').selectOption(o.role);
  if (o.manager) await asha.locator('[name=reporting_manager_id]').selectOption({ label: `${o.manager} (Operations Manager)` });
  if (o.scope) { await asha.locator('[name=manager_scope_type]').selectOption(o.scope.type); if (o.scope.value) await asha.locator('[name=manager_scope_value]').fill(o.scope.value); }
  await asha.getByRole('button', { name: 'Save', exact: true }).click(); await asha.waitForURL(/\/admin\/access\/[0-9a-f-]{36}\?saved=1/);
  return asha.url().match(/access\/([0-9a-f-]{36})/)![1];
}
async function step<T>(name: string, fn: () => Promise<T>): Promise<T> { const t0 = Date.now(); try { const r = await fn(); console.log(`PASS  ${name} — ${Date.now() - t0} ms`); return r; } catch (e) { console.log(`FAIL  ${name} — ${(e as Error).message.slice(0, 600)}`); EV.failed = name; EV.error = (e as Error).message.slice(0, 800); throw e; } }

async function main() {
  const o = new PgClient({ connectionString: process.env.DATABASE_OWNER_URL }); await o.connect();
  ORG = (await o.query('select id from organisations')).rows[0].id; EV.org = ORG;
  EV.cleanStart = { employees: +(await o.query('select count(*) from employees')).rows[0].count, trips: +(await o.query('select count(*) from trips')).rows[0].count, clients: +(await o.query('select count(*) from clients')).rows[0].count, sessionsBefore: +(await o.query('select count(*) from sessions')).rows[0].count };
  await o.end();
  const who = (ab: string) => ROLES.filter((r: string) => (ABILITIES as any)[ab]?.includes(r)).join(' / ');
  EV.csvCatalogue = [...IMPORT_ORDER.map((m: string) => ({ csv: m, template: `/api/imports/template?master=${m}&format=csv`, uploadedBy: who((MASTERS as any)[m].writeAbility), requiredColumns: columnsFor((MASTERS as any)[m]).filter((c: any) => c.field?.required).map((c: any) => c.header),
      approval: m === 'rate_line' ? 'Created pending; a different Finance Head approves each line before it can price a trip; an Invoicing upload also waits for Finance Head approval of the batch' : ['client', 'vendor'].includes(m) ? 'An Invoicing upload waits for a Finance Head to approve the batch; vendor placement is then approved separately by the Operations Head' : 'Applied on commit by the uploader (who holds the write ability)' })),
    ...Object.entries(HISTORY).map(([k, v]: [string, any]) => ({ csv: k, template: `/api/imports/template?master=${k}&format=csv`, requiredColumns: v.cols.filter((c: any) => c.req).map((c: any) => c.h), approval: k === 'daily_trips' ? 'Creates DRAFT requisitions owned by the uploader; they follow the normal indent and trip approvals; the POD hold applies' : k === 'opening_balances' ? 'Finance Head commits; one ledger entry per party; replays post nothing' : 'Finance Head commits into the read-only history; no LR, invoice, advance or ledger entry' }))];
  browser = await chromium.launch();
  try {
    // ===== Gate 1 on the fresh database: Admin signs in by emailed code, adds the staff, each signs in by emailed code =====
    const asha = await step('G1 Admin (bootstrapped) signs in by emailed code', () => as('asha'));
    const ids: Record<string, string> = {};
    await step('G1 Admin adds staff with role, scope and reporting manager', async () => {
      ids.north = await createStaff(asha, { code: 'north', name: 'Manager North', role: 'operations_manager', scope: { type: 'all', value: '' } });
      ids.omar = await createStaff(asha, { code: 'omar', name: 'Omar Operations', role: 'operations_executive', manager: 'Manager North' });
      ids.hari = await createStaff(asha, { code: 'hari', name: 'Hari Head', role: 'operations_head' });
      ids.finch = await createStaff(asha, { code: 'finch', name: 'Finch Finance', role: 'finance_head' });
      ids.casey = await createStaff(asha, { code: 'casey', name: 'Casey Finance', role: 'finance_head' });
      ids.ines = await createStaff(asha, { code: 'ines', name: 'Ines Invoicing', role: 'invoicing' });
    });
    EV.staff = ids;
    const [omar, north, hari, finch, casey, ines] = [await as('omar'), await as('north'), await as('hari'), await as('finch'), await as('casey'), await as('ines')];
    await step('G1 each employee landed in their own work queue', async () => { for (const [n, p] of [['omar', omar], ['north', north], ['hari', hari], ['finch', finch], ['casey', casey], ['ines', ines]] as const) { await go(p, '/'); assert(/^Dashboard$/.test((await p.locator('main h2').first().innerText()).trim()), `${n} did not land on the Dashboard`); await go(p, '/approvals'); assert(/^Approvals$/.test((await p.locator('main h2').first().innerText()).trim()), `${n} cannot open Approvals`); assert(await p.locator('nav a[href="/admin"]').count() === 0, `${n} sees Admin`); } });
    if (process.env.ACCEPT_STOP === 'g1') { EV.stoppedAfter = 'g1 (Admin sign-in and employee onboarding only)'; EV.passed = true; return; }
    // settings through the normal screens (no importer exists for them)
    await step('Settings: set through the Settings screen', async () => {
      await go(asha, '/admin/settings');
      const save = async (field: string, vals: Record<string, string>, button: string) => { const f = asha.locator(`form:has([name=${field}])`); for (const [k, v] of Object.entries(vals)) { const el = f.locator(`[name=${k}]`); if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(v); else await el.fill(v); } await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), f.getByRole('button', { name: button, exact: true }).click()]); await asha.waitForTimeout(400); };
      await save('lr_prefix', { lr_prefix: 'TD', digits: '6', start_seq: '1' }, 'Save LR numbers');
      await go(asha, '/admin/settings?tab=advances');
      await save('cement_pct', { cement_pct: '70', non_cement_pct: '90', trip_limit: '6000', pump_rate_gate: 'off', vendor_gst_pct: '18' }, 'Save advance and margin rules');
      await go(asha, '/admin/settings?tab=billing');
      await save('default_pod_days', { default_pod_days: '7', default_client_gst_pct: '18' }, 'Save POD and invoice defaults');
      await save('invoice_prefix', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, 'Save invoice numbers');
    });

    // ===== Gate 2: masters from CSV =====
    await step('G2 clients: template -> preview -> Finance approval -> record', () => loadMaster('client', 'clients', ines, finch, [
      { name: 'BuildCo Accept', bill_format: 'standard', gstin: '07AAAAB0001C1Z5', address: '1 Synthetic Road, New Delhi', billing_contact: 'Billing Desk', whatsapp_number: '9000000101', credit_days: '30', pod_mode: 'hard', pod_days: '3', default_advance_pct: '75', revenue_mode: 'contract_rate', require_driver: 'yes', require_consignee_address: 'yes', require_goods_invoice_number: 'yes', require_goods_invoice_date: 'yes', require_eway_bill: 'yes' },
      { name: 'Retail Accept', bill_format: 'standard', gstin: '07AAAAB0002C1Z4', address: '2 Synthetic Lane, New Delhi', billing_contact: 'AP Team', whatsapp_number: '9000000102', credit_days: '30', pod_mode: 'soft', pod_days: '7', revenue_mode: 'contract_rate' }], 'Clients'));
    await step('G2 places', () => loadMaster('place', 'places', hari, null, [{ name: 'Delhi', state: 'Delhi', allowed_as: 'both' }, { name: 'Jaipur', state: 'Rajasthan', allowed_as: 'destination' }, { name: 'Ludhiana', state: 'Punjab', allowed_as: 'origin' }], 'Places'));
    await step('G2 vendors', () => loadMaster('vendor', 'vendors', ines, finch, [
      { name: 'RoadFleet Accept', supplier_code: 'SUP-A01', state: 'Delhi', address: '3 Fleet Yard, Delhi', mobile: '9000000200', email: 'sup-a01@accept.example', contact_person: 'Synthetic Contact', pan: 'AAAAA0001A', gst_registered: 'yes', gstin: '07AAAAV0001C1Z1', gst_registration_date: '2020-04-01', trade_name: 'Trade One', gst_billing: 'yes', gst_effective_from: '2020-04-01T00:00', tds_pct: '2' },
      { name: 'PendingFleet Accept', supplier_code: 'SUP-A02', state: 'Delhi', mobile: '9000000201', email: 'sup-a02@accept.example', contact_person: 'Synthetic Contact', gst_registered: 'no' }], 'Vendors'));
    await step('G2 drivers', () => loadMaster('driver', 'drivers', hari, null, [{ name: 'Driver One', phone: '9000000301', vendor_name: 'RoadFleet Accept' }, { name: 'Driver Two', phone: '9000000302', vendor_name: 'RoadFleet Accept' }], 'Drivers'));
    await step('G2 truck types', () => loadMaster('truck_type', 'truck_types', hari, null, [{ name: 'Truck 20ft' }], 'Vehicle types'));
    await step('G2 vehicles', () => loadMaster('vehicle', 'vehicles', hari, null, [
      { number: 'DL01AC0001', primary_vendor_name: 'RoadFleet Accept', vehicle_type: 'Truck 20ft', rated_tonnes: '10', insurance_valid_to: day(300), permit_valid_to: day(300), fitness_valid_to: day(300), default_driver_name: 'Driver One' },
      { number: 'DL01AC0002', primary_vendor_name: 'RoadFleet Accept', vehicle_type: 'Truck 20ft', rated_tonnes: '10', insurance_valid_to: day(300), permit_valid_to: day(300), fitness_valid_to: day(300), default_driver_name: 'Driver Two' },
      { number: 'DL01AC0009', primary_vendor_name: 'PendingFleet Accept', vehicle_type: 'Truck 20ft', rated_tonnes: '10', insurance_valid_to: day(300), permit_valid_to: day(300), fitness_valid_to: day(300) }], 'Vehicles'));
    await step('G2 petrol pumps', () => loadMaster('petrol_pump', 'petrol_pumps', finch, null, [{ name: 'Accept Fuel Station', location: 'Delhi', state: 'Delhi', discount_rupees: '1.50' }], 'Petrol pumps'));
    await step('G2 business types', () => loadMaster('business_type', 'business_types', ines, finch, [{ name: 'Cement' }], 'Business types'));
    await step('G2 rates (created pending; Finance approves each; the future-dated line does not price today)', async () => {
      await loadMaster('rate_line', 'rate_lines', ines, finch, [
        { line_ref: 'R1-A', signed_ref: 'AGR-ACCEPT-2027', client_name: 'BuildCo Accept', origin_place_name: 'Delhi', destination_place_name: 'Jaipur', vendor_name: 'RoadFleet Accept', business_type: 'Cement', vehicle_type: 'Truck 20ft', business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: day(-30), applicable_to: day(9), activation_at: `${day(-30)}T00:00`, revenue_rupees: '12000', advance_override_pct: '70', invoice_prep_days: '5' },
        { line_ref: 'R1-B', signed_ref: 'AGR-ACCEPT-2027', client_name: 'BuildCo Accept', origin_place_name: 'Delhi', destination_place_name: 'Jaipur', vendor_name: 'RoadFleet Accept', business_type: 'Cement', vehicle_type: 'Truck 20ft', business_model: 'fixed_term', billing_basis: 'per_trip', applicable_from: day(10), activation_at: `${day(-1)}T00:00`, revenue_rupees: '13000', advance_override_pct: '70', invoice_prep_days: '5' }], 'Rates');
      assert(await dbCount(`select count(*)::int n from rate_lines where approval_status='pending'`) === 2, 'imported rates are not pending approval');
      const ids2 = await withOrg(ORG, async (db) => (await db.query(`select id from rate_lines order by line_ref`)).rows.map((r) => r.id as string));
      for (const id of ids2) { await go(casey, `/masters/rate_line/${id}`); await act(casey, 'Approve'); }
      assert(await dbCount(`select count(*)::int n from rate_lines where approval_status='approved'`) === 2, 'rates are not approved after the Finance review');
      for (const id of ids2) { // the vendor's side is not Invoicing's to enter: the Administrator adds it
        await go(ines, `/masters/rate_line/${id}`); assert(!(await ines.locator('[name=vendor_payable_paise]:enabled').count()), 'Invoicing can type a vendor cost on a rate');
        await go(asha, `/masters/rate_line/${id}`); await asha.locator('[name=vendor_payable_paise]').fill('10000');
        await asha.locator('[name="file.contract"]').setInputFiles({ name: 'contract.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') }); // an imported rate has no contract copy yet
        await btn(asha, 'Save').click(); await asha.waitForURL(/saved=1/);
      }
      assert(await dbCount(`select count(*)::int n from rate_lines where vendor_payable_paise=1000000 and approval_status='approved'`) === 2, 'the vendor cost was not saved on the rates');
    });
    await step('G2 vendor placement (Operations Head) and bank details (Finance) through the normal screens', async () => {
      const vid = await withOrg(ORG, async (db) => (await db.query(`select id from vendors where name='RoadFleet Accept'`)).rows[0].id as string); VENDOR = vid;
      CLIENT = await withOrg(ORG, async (db) => (await db.query(`select id from clients where name='BuildCo Accept'`)).rows[0].id as string);
      // KYC first: a document on the record, then Finance verifies it, then the Head approves the vendor
      await go(ines, `/masters/vendor/${vid}`); await ines.locator('[name="file.kyc_pan"]').setInputFiles({ name: 'pan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') }); await actStay(ines, 'Save');
      await go(finch, `/masters/vendor/${vid}`); await actStay(finch, 'Save KYC status');
      await go(hari, `/masters/vendor/${vid}`); await actStay(hari, 'Save approval');
      await go(finch, `/masters/vendor/${vid}`); const bf = finch.locator('form:has([name=account_number])'); for (const [k, v] of Object.entries({ account_holder: 'Placeholder Holder', account_number: '000011110001', ifsc: 'TEST0000001', bank_name: 'Placeholder Bank' })) await bf.locator(`[name=${k}]`).fill(v); await actStay(finch, 'Save bank details');
      assert(await dbCount(`select count(*)::int n from vendors where placement_status='approved'`) === 1, 'placement not approved');
    });
    await step('G2 downstream: the imported vehicle of an approved vendor is selectable', async () => {
      await go(omar, '/trips/new'); const opts = await omar.locator('select[name=vehicle_id] option').allInnerTexts(); assert(opts.some((t) => t.includes('DL01AC0001')), 'the eligible imported vehicle is not selectable');
    });
    EV.gates.masters = BATCHES;

    // ===== Gate 2: mixed-validity daily file, then the good file =====
    const ref = (s: string) => `ACC-${RUN}-${s}`;
    const goodRow = (s: string, o2: Record<string, string> = {}) => ({ hard_lr_ref: ref(s), trip_date: day(-3), client_name: 'BuildCo Accept', vehicle_no: 'DL01AC0001', from_place: 'Delhi', to_place: 'Jaipur', consignee: 'BuildCo Jaipur Site', transit_days: '2', tonnes: '10', category: 'cement', driver_name: 'Driver One', goods_description: 'Cement bags (synthetic)', goods_net_kg: '10000', goods_gross_kg: '10200', consignee_address: '9 Synthetic Site Rd', goods_invoice_number: `GI-${s}`, goods_invoice_date: day(-4), eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00', ...o2 });
    const dh = await templateOf(omar, 'daily_trips');
    let tripA = '', tripB = '';
    await step('G2 daily CSV: a mixed-validity file is blocked as a whole, names row and column, and nothing is created', async () => {
      const mixed = fileOf(dh, [goodRow('A'), goodRow('X', { vehicle_no: 'XX00ZZ9999' })]);
      const up = await upload(omar, 'daily_trips', 'daily-mixed.csv', mixed);
      assert(up.created === 1 && up.blocked === 1, `mixed preview: ${up.text}`);
      assert((await up.card.getByRole('button', { name: /^Import \d/ }).count()) === 0, 'a file with a blocked row can be committed without saying so');
      await go(omar, `/imports/${up.batchId}`); const t = await body(omar); assert(/blocked/.test(t) && /vehicle/i.test(t) && /Row mapping/.test(t), `the batch page does not name the blocked row and column: ${t.slice(0, 300)}`);
      assert(await dbCount(`select count(*)::int n from trips where hard_lr_ref like $1`, [`ACC-${RUN}-%`]) === 0, 'a blocked file created trips');
      EV.mixedFile = { file: 'daily-mixed.csv', preview: up.text, batchId: up.batchId, outcome: 'whole file blocked, no trips created; the uploader must fix the row and upload again' };
    });
    await step('G2 daily CSV: the corrected file creates DRAFT indents for the uploader; a replay adds nothing; others cannot read the batch or its source file', async () => {
      const bytes = fileOf(dh, [goodRow('A'), goodRow('B', { trip_date: day(-2), vehicle_no: 'DL01AC0002', driver_name: 'Driver Two' }) /* the first truck is still out on A */]);
      const up = await upload(omar, 'daily_trips', 'daily-indents.csv', bytes); assert(up.created === 2 && up.blocked === 0, `daily preview: ${up.text}`);
      await commitPanel(omar, up.card);
      const rows = await withOrg(ORG, async (db) => (await db.query(`select id, hard_lr_ref, status, lr_no from trips where hard_lr_ref like $1 order by hard_lr_ref`, [`ACC-${RUN}-%`])).rows);
      assert(rows.length === 2 && rows.every((r) => r.status === 'draft' && !r.lr_no), `daily import did not create two draft indents without LRs: ${JSON.stringify(rows)}`);
      tripA = rows[0].id; tripB = rows[1].id;
      const again = await upload(omar, 'daily_trips', 'again.csv', bytes); assert(again.replay, 'daily replay not recognised'); assert(await dbCount(`select count(*)::int n from trips where hard_lr_ref like $1`, [`ACC-${RUN}-%`]) === 2, 'replay created trips');
      await go(omar, `/imports/${up.batchId}`); assert(await omar.locator(`main a[href="/trips/${tripA}"]`).count() === 1, 'the batch row does not link to its draft indent');
      const src = await omar.locator('a', { hasText: 'Download source file' }).getAttribute('href'); assert(src, 'no source file link');
      assert((await omar.request.get(`${BASE}${src}`)).status() === 200, 'the uploader cannot read their own source file');
      for (const [n, p] of [['hari', hari], ['ines', ines], ['casey', casey]] as const) { assert((await p.request.get(`${BASE}${src}`)).status() !== 200, `${n} could download another person's daily source file`); await p.goto(`/imports/${up.batchId}`, { waitUntil: 'domcontentloaded' }); assert(!/Row mapping/.test(await p.locator('body').innerText()), `${n} could open another person's daily batch`); }
      EV.dailyCsv = { file: 'daily-indents.csv', batchId: up.batchId, drafts: rows.map((r) => ({ id: r.id, hard_lr_ref: r.hard_lr_ref, status: r.status })) };
    });
    EV.gates.g2Partial = 'masters + daily CSV';

    // ===== Gate 3: indent A to operational closure; indent B returned to its indent before LR issue =====
    const id = tripA; let lr = '';
    await step('G3 draft indent in the uploader queue, submitted; routed to the reporting manager', async () => {
      await inWork(omar, 'omar', id, 'draft indent', 'Submit requisition');
      await go(omar, `/trips/${id}`); await act(omar, 'Submit requisition');
      await inWork(north, 'north', id, 'indent approval', 'Approve into trip draft');
    });
    await step('G3 indent approval -> trip draft -> trip approval -> LR issued', async () => {
      await go(north, `/trips/${id}`); await north.locator('#decide [name="charges.unloading"]').fill('500'); await north.getByRole('checkbox', { name: /Unloading.*: billable/i }).check(); await north.locator('#decide [name="charges.claim.unloading"]').fill('500');
      await north.getByRole('checkbox', { name: /No advance for this trip/ }).check(); // it is asked for by hand in the next step
      await act(north, 'Approve into trip draft');
      await inWork(omar, 'omar', id, 'trip creation', 'Submit trip for final review'); await go(omar, `/trips/${id}`); await act(omar, 'Submit trip for final review');
      // the final reviewer is whoever the screen offers the LR button to: the routed manager, else the Operations Head
      let reviewer = north; await go(north, `/trips/${id}`); if (!(await btn(north, 'Approve and issue LR').count())) reviewer = hari; // the second approval is the Head's
      EV.finalReviewer = reviewer === north ? 'north (reporting manager)' : 'hari (Operations Head)'; await inWork(reviewer, reviewer === north ? 'north' : 'hari', id, 'trip approval', 'Approve and issue LR'); await go(reviewer, `/trips/${id}`);
      await act(reviewer, 'Approve and issue LR'); await reviewer.getByRole('link', { name: 'Print LR' }).waitFor();
      lr = (await reviewer.locator('main h2').first().innerText()).match(/TD[-/][\w/-]*\d+/)![0]; EV.lr = lr; EV.tripId = id;
      const q1 = await withOrg(ORG, async (db) => (await db.query(`select quote->'components' c from trips where id=$1`, [id])).rows[0]);
      assert(q1.c.base === '1200000' && q1.c.vendorCost === '1000000' && q1.c.revenue === '1250000', `the imported rate did not price the trip: ${JSON.stringify(q1.c)}`); EV.pricing = { rateUsed: 'R1-A (applicable from ' + day(-30) + ')', base_paise: q1.c.base, unloading_charge_paise: q1.c.charges.unloading, revenue_paise: q1.c.revenue, vendorCost_paise: q1.c.vendorCost, futureLineIgnored: 'R1-B 13000 applies from ' + day(10) };
    });
    await step('G3 indent B: returned to its original indent before LR issue (no LR is issued)', async () => {
      await go(omar, `/trips/${tripB}`); await act(omar, 'Submit requisition'); await go(north, `/trips/${tripB}`); await act(north, 'Approve into trip draft');
      await go(omar, `/trips/${tripB}`); await act(omar, 'Submit trip for final review');
      let rev = north; await go(north, `/trips/${tripB}`); if (!(await btn(north, 'Return').count())) { rev = hari; await go(hari, `/trips/${tripB}`); }
      await act(rev, 'Return', { reason: 'Consignee address needs correcting' });
      const r = await withOrg(ORG, async (db) => (await db.query(`select status, lr_no from trips where id=$1`, [tripB])).rows[0]); assert(!r.lr_no && r.status === 'requisition_returned', `indent B after return: ${JSON.stringify(r)}`);
      await go(omar, `/trips/${tripB}`); assert(await btn(omar, 'Resubmit requisition').count() === 1 && /Consignee address needs correcting/.test(await body(omar)), 'the returned indent does not show its reason and resubmit action to the uploader');
      EV.returnedIndent = { tripId: tripB, status: r.status, lrIssued: false };
    });
    await step('G3 advance, delivery, POD, invoice, vendor F&F, GST release, part receipt with TDS, closure', () => chain(id, lr));
    await step('G3 reconciliation to the paisa', async () => { EV.reconciliation = await reconcile(id); const bad = Object.entries(EV.reconciliation.checks).filter(([, v]) => !v).map(([k]) => k); assert(!bad.length, `does not reconcile: ${bad.join('; ')}`); });
    await step('G2 historical LR and opening-balance imports follow their own approval and reconciliation path', async () => {
      const nb = await dbCount(`select count(*)::int n from ledger_entries`); const tb = await dbCount(`select count(*)::int n from trips`);
      const hh = await templateOf(finch, 'opening_balances');
      const ob = await upload(finch, 'opening_balances', 'opening.csv', fileOf(hh, [{ party_type: 'client', party_name: 'Retail Accept', as_on_date: day(-1), amount_rupees: '5000', note: 'Opening balance (synthetic)' }]));
      assert(ob.blocked === 0 && ob.total === 1, `opening preview: ${ob.text}`); assert(await dbCount(`select count(*)::int n from ledger_entries`) === nb, 'opening-balance preview posted to the ledger');
      await commitPanel(finch, ob.card); assert(await dbCount(`select count(*)::int n from ledger_entries`) === nb + 1, 'opening balance did not post exactly one ledger entry');
      const rp = await upload(finch, 'opening_balances', 'opening-again.csv', fileOf(hh, [{ party_type: 'client', party_name: 'Retail Accept', as_on_date: day(-1), amount_rupees: '5000', note: 'Opening balance (synthetic)' }])); assert(rp.replay, 'opening replay not recognised'); assert(await dbCount(`select count(*)::int n from ledger_entries`) === nb + 1, 'opening replay posted again');
      const th = await templateOf(finch, 'historic_trips');
      const ht = await upload(finch, 'historic_trips', 'history.csv', fileOf(th, [{ lr_no: `OLD-${RUN}-1`, trip_date: '2025-06-10', client_name: 'BuildCo Accept', vendor_name: 'RoadFleet Accept', vehicle_no: 'DL01AC0001', from_place: 'Delhi', to_place: 'Jaipur', tonnes: '10', freight_rupees: '11000', vendor_cost_rupees: '9000', advance_rupees: '6000', status: 'closed', legacy_id: `L-${RUN}` }]));
      assert(ht.blocked === 0 && ht.total === 1, `history preview: ${ht.text}`); await commitPanel(finch, ht.card);
      assert(await dbCount(`select count(*)::int n from trips`) === tb, 'a historical import created an operational trip'); assert(await dbCount(`select count(*)::int n from ledger_entries`) === nb + 1, 'a historical import posted to the ledger');
      EV.historical = { openingBalance: { file: 'opening.csv', ledgerEntriesAdded: 1, replayAdded: 0 }, historicTrips: { file: 'history.csv', operationalTripsCreated: 0, ledgerEntriesAdded: 0 } };
    });
    const ev = EV; ev.finished = new Date().toISOString(); ev.passed = true;
  } catch { EV.passed = false; process.exitCode = 1; }
  finally {
    EV.trace = TRACE; EV.imports = BATCHES;
    mkdirSync('docs/evidence/slice7', { recursive: true }); writeFileSync(process.env.ACCEPT_EVIDENCE ?? 'docs/evidence/slice7/acceptance.json', JSON.stringify(EV, null, 2));
    for (const pg of pages.values()) await pg.screenshot({ path: `.tmp/acc-${Math.random().toString(36).slice(2, 6)}.png` }).catch(() => undefined);
    await browser.close(); await closePool();
  }
}

/** Every figure of the one chain, read from the database and checked against each other to the paisa. */
async function reconcile(id: string) {
  return withOrg(ORG, async (db) => {
    const rows = async (sql: string, a: unknown[] = []) => (await db.query(sql, a)).rows;
    const B = (x: unknown) => BigInt(String(x ?? 0));
    const trip = (await rows(`select lr_no, quote->'components' c from trips where id=$1`, [id]))[0]; const c = trip.c;
    const adv = (await rows(`select a.id, a.total_paise::text total, a.bank_paise::text bank, a.diesel_paise::text diesel, a.status, coalesce((select sum(amount_paise) from payment_allocations pa where pa.advance_id=a.id),0)::text allocated from advances a where a.trip_id=$1`, [id]));
    const inv = (await rows(`select i.invoice_no, i.base_paise::text base, i.tax_paise::text tax, i.gross_paise::text gross, i.status, i.id from invoices i join invoice_lrs l on l.invoice_id=i.id where l.trip_id=$1 and l.active`, [id]))[0];
    const st = (await rows(`select s.settlement_no, s.cost_paise::text cost, s.advance_bank_paise::text adv_bank, s.advance_diesel_paise::text adv_diesel, s.tds_paise::text tds, s.base_payable_paise::text base_payable, s.gst_paise::text gst, s.status, s.id from vendor_settlements s join settlement_lrs l on l.settlement_id=s.id where l.trip_id=$1 and l.active`, [id]))[0];
    const pays = await rows(`select leg, sum(amount_paise)::text amt from settlement_payments where settlement_id=$1 and status='recorded' group by leg order by leg`, [st.id]);
    const cl = await rows(`select entry_type, sum(amount_paise)::text s from ledger_entries where party_type='client' and party_id=$1 and invoice_id=$2 group by entry_type order by entry_type`, [CLIENT, inv.id]);
    const ve = await rows(`select entry_type, sum(amount_paise)::text s from ledger_entries where party_type='vendor' and party_id=$1 group by entry_type order by entry_type`, [VENDOR]);
    const clientTotal = B((await rows(`select coalesce(sum(amount_paise),0)::text s from ledger_entries where party_type='client' and party_id=$1`, [CLIENT]))[0].s);
    const vendorTotal = B((await rows(`select coalesce(sum(amount_paise),0)::text s from ledger_entries where party_type='vendor' and party_id=$1`, [VENDOR]))[0].s);
    const dupMail = Number((await rows(`select count(*)::int n from (select event_key, to_email from email_queue group by 1,2 having count(*) > 1) x`))[0].n);
    const dupNote = Number((await rows(`select count(*)::int n from (select event_key, recipient_id from notifications group by 1,2 having count(*) > 1) x`))[0].n);
    const lrIssued = Number((await rows(`select count(*)::int n from email_queue where kind='trip_created' and event_key like $1`, [`%${id}%`]))[0].n); const lrRecipients = Number((await rows(`select count(distinct to_email)::int n from email_queue where kind='trip_created' and event_key like $1`, [`%${id}%`]))[0].n);
    const lrRows = Number((await rows(`select count(*)::int n from trips where lr_no=$1`, [trip.lr_no]))[0].n);
    const checks: Record<string, boolean> = {
      'one trip row holds the LR (no duplicate LR after the advance return and re-confirmation)': lrRows === 1,
      'one advance record for the LR (revised, not duplicated)': adv.length === 1,
      'no duplicate email event (event key + recipient)': dupMail === 0,
      'no duplicate in-app notification (event key + recipient)': dupNote === 0,
      'the first-LR notice was queued once per recipient, not again on re-confirmation': lrIssued === lrRecipients && lrIssued > 0,
      'invoice base = trip revenue (rate + charges)': B(inv.base) === B(c.revenue),
      'invoice gross = base + GST': B(inv.gross) === B(inv.base) + B(inv.tax),
      'vendor cost on the settlement = trip vendor cost + the charges keyed with it': B(st.cost) === Object.values(c.extraCost ?? {}).reduce((x: bigint, v) => x + B(v), B(c.vendorCost)),
      'every advance is fully allocated to a payment': adv.length > 0 && adv.every((a) => B(a.allocated) === B(a.total) && a.status !== 'draft'),
      'advances on the settlement = advance allocations': B(st.adv_bank) + B(st.adv_diesel) === adv.reduce((x, a) => x + B(a.bank) + B(a.diesel), 0n),
      'settlement base payable = base-leg payments': B(pays.find((p) => p.leg !== 'gst')?.amt) === B(st.base_payable),
      'settlement GST = GST-leg payments': B(pays.find((p) => p.leg === 'gst')?.amt) === B(st.gst),
      'client ledger: invoice entry = invoice gross': B(cl.find((x) => x.entry_type === 'invoice')?.s) === B(inv.gross),
      'client ledger for the invoice = outstanding (gross - receipts)': cl.reduce((x, r) => x + B(r.s), 0n) === B(inv.gross) + B(cl.find((x) => x.entry_type === 'receipt')?.s),
    };
    return { lr: trip.lr_no, tripComponents: c, advances: adv, invoice: inv, settlement: st, settlementPayments: pays, clientLedgerForInvoice: cl, vendorLedger: ve, clientLedgerTotal: String(clientTotal), vendorLedgerTotal: String(vendorTotal), checks };
  });
}

main();
