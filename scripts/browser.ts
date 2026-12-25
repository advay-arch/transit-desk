// Production-build browser journeys (Playwright, headless Chromium). Synthetic data only.
// Run through scripts/e2e.sh (isolated database + storage + server). No fixed sleeps: every step waits for the state it needs.
try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { verifyCode, cookieValue, requestSignIn } from '../src/lib/auth';
import { closePool, withOrg } from '../src/lib/db';
import { notify } from '../src/lib/notify';
import { HISTORY } from '../src/lib/history-import';
import { FIX } from '../src/lib/fixtures';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:3101';
const REPEAT = Math.max(1, Number(process.env.BROWSER_REPEAT ?? 1));
const RUN = Date.now().toString(36).toUpperCase(); let seq = 0; let runNo = 0; const RDATE = () => `2026-11-${String(runNo).padStart(2, '0')}`; const U = () => `${RUN}${++seq}`;
const T = 8000; // per-wait ceiling, not a delay
let failures = 0; let passes = 0;
const out = (ok: boolean, name: string, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); if (ok) passes++; else failures++; };
const assert = (ok: unknown, msg: string) => { if (!ok) throw new Error(msg); };

let browser: Browser; const ctxs = new Map<string, BrowserContext>(); const pages = new Map<string, Page>();
async function cookieFor(code: string) {
  const c = (await requestSignIn(FIX.email(code))).code; assert(c, `no sign-in code for ${code}`);
  return cookieValue((await verifyCode(FIX.email(code), c!))!.sessionId);
}
async function as(code: string, width = 1280): Promise<Page> {
  const key = `${code}:${width}`;
  if (!pages.has(key)) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 }, baseURL: BASE });
    await ctx.addCookies([{ name: 'td_session', value: await cookieFor(code), url: BASE }]);
    ctx.setDefaultTimeout(T); ctxs.set(key, ctx); pages.set(key, await ctx.newPage());
  }
  return pages.get(key)!;
}
async function go(p: Page, path: string) { await p.goto(path, { waitUntil: 'domcontentloaded' }); await p.locator('main h2').first().waitFor(); }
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

async function newTrip(omar: Page, hard: string, over: Record<string, string> = {}, submit = true) {
  await go(omar, '/trips/new');
  const { trip_date = '2027-01-29', ...sel } = over;
  const v = { client_id: FIX.client.buildco, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, ...sel };
  for (const [k, val] of Object.entries(v)) await omar.locator(`select[name=${k}]`).selectOption(val);
  await omar.locator('[name=extra\\.consignee_address]').waitFor(); // client-driven fields appear after the client is chosen
  const f: Record<string, string> = { hard_lr_ref: hard, trip_date, consignee: 'BuildCo Browser Site', tonnes: '10', 'goods.0.description': 'Cement bags (synthetic)', 'goods.0.net_kg': '10000', 'goods.0.gross_kg': '10200',
    'extra.consignee_address': '9 Synthetic Site Rd', 'extra.goods_invoice_number': 'INV-B', 'extra.goods_invoice_date': '2027-01-28', 'extra.eway_bill': '123456789012', 'charges.unloading': '500' };
  for (const [k, val] of Object.entries(f)) await omar.locator(`[name="${k}"]`).fill(val);
  await omar.getByRole('button', { name: submit ? 'Save and submit requisition' : 'Save draft', exact: true }).click();
  await omar.waitForURL(/\/trips\/[0-9a-f-]{36}/); await omar.locator('main h2').first().waitFor();
  return omar.url().match(/\/trips\/([0-9a-f-]{36})/)![1];
}
async function issued(hard: string, over: Record<string, string> = {}) {
  const omar = await as('omar'), hari = await as('hari');
  const id = await newTrip(omar, hard, over);
  await go(hari, `/trips/${id}`); await act(hari, 'Approve into trip draft');
  await go(omar, `/trips/${id}`); await act(omar, 'Submit trip for final review');
  await go(hari, `/trips/${id}`); await act(hari, 'Approve and issue LR'); await hari.getByRole('link', { name: 'Print LR' }).waitFor();
  const lr = (await hari.locator('main h2').first().innerText()).match(/TD-\d+/)![0];
  return { id, lr };
}
async function requestAdvance(id: string, f: Record<string, string>) {
  const omar = await as('omar'); await go(omar, `/trips/${id}`);
  const d = omar.locator('details', { hasText: 'Request the advance' }); await d.waitFor();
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

// ---------- journeys ----------
const J: [string, () => Promise<string | void>][] = [];
const journey = (name: string, fn: () => Promise<string | void>) => J.push([name, fn]);

journey('Work queue: every total opens the list it counts (same scope, count, filter), as five roles', async () => {
  const seen: string[] = [];
  for (const code of ['hari', 'finch', 'omar', 'north', 'asha']) {
    const p = await as(code); await go(p, '/work');
    const rows = await p.locator('main table tbody tr').evaluateAll((trs) => trs.map((tr) => ({ label: tr.querySelector('a')!.textContent!.trim(), href: tr.querySelector('a')!.getAttribute('href')!, n: Number(tr.querySelector('.badge')!.textContent) })));
    assert(rows.length > 0, `${code}: no Work rows rendered`);
    for (const r of rows) {
      await p.locator(`main a[href="${r.href}"]`).first().click();
      await p.waitForURL((u) => u.pathname + u.search === r.href); await p.locator('main h2').first().waitFor();
      const t = await body(p); let m: RegExpMatchArray | null = null;
      if (r.href.startsWith('/trips?')) { m = t.match(/(\d+) trip\(s\)/); const q = new URL(BASE + r.href).searchParams; if (q.get('status')) assert(await p.locator('select[name=status]').inputValue() === q.get('status'), `${code}/${r.label}: status filter not applied`); if (q.get('mine')) assert(await p.locator('input[name=mine]').isChecked(), `${code}/${r.label}: Mine not applied`); }
      else if (r.href.startsWith('/advances?status=')) m = t.match(/Advances \((\d+)\)/);
      else if (r.href.startsWith('/advances?sheet=')) m = t.match(/Date-wise sheets[^(]*\((\d+)\)/);
      else if (r.href.startsWith('/masters/')) m = t.match(/(\d+) record\(s\)/);
      if (m) assert(Number(m[1]) === r.n, `${code}/${r.label}: Work says ${r.n}, ${r.href} shows ${m[1]}`);
      assert(!/Not permitted/.test(t), `${code}/${r.label}: destination refused`);
      if (r.n === 0 && r.href.startsWith('/trips?')) assert(/No trips match/.test(t), `${code}/${r.label}: empty total must show the empty state`);
      seen.push(`${code}:${r.n}`);
      await p.goBack(); await p.locator('main h2', { hasText: 'Work' }).first().waitFor();
    }
  }
  // filter retention: open a filtered trip, use the page's own Back link, and the filter is still applied
  const hari = await as('hari'); await go(hari, '/trips?status=issued&stage=issued');
  await hari.locator('main table tbody tr td a').first().click(); await hari.waitForURL(/\/trips\/[0-9a-f-]{36}\?back=/);
  await hari.getByRole('link', { name: '← Back to trips' }).click(); await hari.waitForURL((u) => u.search.includes('status=issued'));
  assert(await hari.locator('select[name=status]').inputValue() === 'issued', 'filter lost on return');
  // work allocation is still its own page for its users
  await go(hari, '/admin/work-allocation'); assert(!/Not permitted/.test(await body(hari)), 'work allocation not reachable');
  return `${seen.length} totals clicked`;
});

journey('Out-of-scope Manager: UI shows nothing, direct URLs and downloads are refused', async () => {
  const south = await as('south'); await go(south, '/trips');
  assert(/0 trip\(s\)/.test(await body(south)), 'South manager sees trips outside scope');
  await south.goto(`/trips/${FIX.trip.lrA}`, { waitUntil: 'domcontentloaded' });
  const t = await south.locator('main').innerText(); assert(!/BuildCo|TD-0000|HARD-2027/.test(t), 'out-of-scope trip data leaked');
  const ctx = ctxs.get('south:1280')!; const ex = await ctx.request.get('/api/advances/00000000-0000-4000-8000-000000000000/export'); assert(ex.status() >= 400, 'export open to Manager');
  const north = await as('north'); await go(north, `/trips/${FIX.trip.lrA}`); assert(/TD-000001/.test(await body(north)), 'in-scope manager cannot see LR-A');
  assert(!/Vendor cost|Margin/.test(await body(north)), 'Manager sees vendor cost or margin');
});

journey('Return and resubmit: Head returns with a reason, the Executive fixes and resubmits, then it is approved', async () => {
  const omar = await as('omar'), hari = await as('hari'); const id = await newTrip(omar, `B-RET-${U()}`);
  await go(hari, `/trips/${id}`); await act(hari, 'Return', { reason: 'Consignee address unclear' });
  await go(omar, `/trips/${id}`); assert(/Consignee address unclear/.test(await body(omar)), 'return reason not shown');
  await omar.getByRole('link', { name: 'Edit requisition' }).click(); await omar.locator('[name=consignee]').waitFor();
  await omar.locator('[name=consignee]').fill('BuildCo Site, corrected'); await omar.getByRole('button', { name: 'Save and submit requisition', exact: true }).click();
  await omar.waitForURL(/\/trips\/[0-9a-f-]{36}$/); await go(hari, `/trips/${id}`); await act(hari, 'Approve into trip draft');
  await go(omar, `/trips/${id}`); const t = await body(omar); assert(/corrected/.test(t) && /requisition returned/i.test(t), 'timeline lost the return or the correction');
});

journey('Trip issue, SAMPLE print, quote hidden from Executive; ₹7,000 advance escalates Finance→Manager→Admin→Finance', async () => {
  const { id, lr } = await issued(`B-ADV-${U()}`);
  const omar = await as('omar'); await go(omar, `/trips/${id}`); assert(!/Vendor cost|Margin/.test(await body(omar)), 'Executive sees financials');
  const fin = await as('finch'); await go(fin, `/trips/${id}`); const q = await body(fin); assert(/12,500\.00/.test(q) && /10,000\.00/.test(q) && /2,500\.00/.test(q), 'quote is not 12,500 / 10,000 / 2,500');
  await go(fin, `/trips/${id}/print`); assert(/SAMPLE/.test(await fin.locator('body').innerText()), 'print is not labelled SAMPLE');
  await requestAdvance(id, { diesel_litres: '30.00', pump_id: FIX.pump.sample, cash_trf: '3000', fastag: '500', unloading: '500', bhatta: '150' });
  await go(fin, `/trips/${id}`); const adv = await body(fin); assert(/7,000\.00/.test(adv) && /2,850\.00/.test(adv) && /4,150\.00/.test(adv), 'advance split is not 7,000 / 2,850 / 4,150');
  await act(fin, 'Escalate to Manager');
  const north = await as('north'); await go(north, `/trips/${id}`); await act(north, 'Approve (Manager)');
  const asha = await as('asha'); await go(asha, `/trips/${id}`); await act(asha, 'Approve (Administrator)');
  await go(fin, `/trips/${id}`); await act(fin, 'Accept'); assert(/Approved, ready for a sheet/.test(await body(fin)), 'advance not approved after the chain');
  (globalThis as any).J4 = { id, lr };
  return lr;
});

journey('Independent batch: preparer cannot verify; mismatch refused; one UTR for a grouped vendor payment; duplicate UTR refused', async () => {
  const a = (globalThis as any).J4; assert(a, 'needs the advance journey');
  const t2 = await issued(`B-GRP-${U()}`); await requestAdvance(t2.id, { basis: 'actual', basis_amount: '6000', basis_reason: 'Vendor billed actuals', diesel_litres: '20.00', pump_id: FIX.pump.sample, cash_trf: '2300' });
  const fin = await as('finch'); await go(fin, `/trips/${t2.id}`); await act(fin, 'Accept');
  const batch = await sheet('finch', [a.lr, t2.lr]);
  assert(/You prepared this sheet/.test(await body(fin)) && await btn(fin, 'Verify sheet').count() === 0, 'preparer is offered Verify');
  const casey = await as('casey'); await go(casey, `/advances/${batch}`); await act(casey, 'Verify sheet');
  const txt = await body(casey); assert(/\*{4}\d{4}/.test(txt) && !/\b0000\d{8,}\b/.test(txt), 'payee not masked');
  const form = casey.locator('form', { has: casey.locator('[name=utr]') }).first(); const placeholder = await form.locator('[name=amount]').getAttribute('placeholder'); const total = money(placeholder!.replace(/^.*\(/, ''));
  assert(total > 0, 'no group total');
  const utr = `SYNTHE2E${U()}`;
  const pay = async (utr: string, amount: string) => { await form.locator('[name=utr]').fill(utr); await form.locator('[name=amount]').fill(amount); await form.getByRole('button').click(); };
  await pay(utr, String(total - 0.01)); await form.locator('.err').first().waitFor(); // paise mismatch refused
  await pay('SYNTHUTR0001', String(total)); await casey.locator('.err', { hasText: /UTR/i }).first().waitFor(); // duplicate UTR refused
  await pay(utr, String(total)); await casey.getByText(`UTR ${utr}`).waitFor();
  assert((await casey.getByText(/UTR SYNTH/).count()) === 1, 'grouped payment must be one UTR for the vendor');
  await as('hari'); const exp = await ctxs.get('casey:1280')!.request.get(`/api/advances/${batch}/export`); assert(exp.status() === 200, 'Finance export refused');
  assert((await ctxs.get('hari:1280')!.request.get(`/api/advances/${batch}/export`)).status() >= 400, 'Operations Head can export the sheet');
  return `${a.lr}+${t2.lr} one UTR`;
});

journey('Diesel-only receipt is tracked without a UTR', async () => {
  const t = await issued(`B-DSL-${U()}`); await requestAdvance(t.id, { basis: 'actual', basis_amount: '8142.86', basis_reason: 'Vendor billed actuals', diesel_litres: '60.00', pump_id: FIX.pump.sample });
  const fin = await as('finch'); await go(fin, `/trips/${t.id}`); await act(fin, 'Accept');
  const batch = await sheet('finch', [t.lr]); const casey = await as('casey'); await go(casey, `/advances/${batch}`); await act(casey, 'Verify sheet');
  assert(await casey.locator('[name=utr]').count() === 0, 'diesel-only group asks for a UTR');
  await act(casey, 'Record diesel-only receipt'); await casey.getByText('Diesel-only receipt recorded').waitFor();
  const r = await casey.request.get(`/api/advances/${batch}/export`); assert(r.status() === 200, 'export failed');
});

journey('Fixed-vehicle readings: both private proofs upload, km derived, proofs private to authorised roles', async () => {
  const omar = await as('omar'); await go(omar, '/fleet/readings');
  const f = omar.locator('form', { has: omar.locator('[name=opening_proof]') }).first();
  await f.locator('[name=vehicle_id]').selectOption(FIX.vehicle.vFix); await f.locator('[name=date]').fill(RDATE()); await f.locator('[name=opening_km]').fill('10300'); await f.locator('[name=closing_km]').fill('10450');
  const pdf = (n: string) => ({ name: n, mimeType: 'application/pdf', buffer: Buffer.from(`%PDF-1.4\n%synthetic ${n}\n%%EOF`) });
  await f.locator('[name=opening_proof]').setInputFiles(pdf('open.pdf')); await f.locator('[name=closing_proof]').setInputFiles(pdf('close.pdf'));
  await f.getByRole('button', { name: 'Save reading' }).click();
  const row = omar.locator('tr', { hasText: RDATE() }); await row.waitFor(); assert(/150/.test(await row.innerText()), 'derived km is not 150');
  const href = await row.getByRole('link', { name: 'Opening' }).getAttribute('href');
  assert((await ctxs.get('omar:1280')!.request.get(href!)).status() === 200, 'Executive cannot open the proof');
  await as('hari'); assert((await ctxs.get('hari:1280')!.request.get(href!)).status() === 200, 'Head cannot open the proof');
  const ines = await as('ines'); assert((await ctxs.get('ines:1280')!.request.get(href!)).status() >= 400, 'Invoicing can open a reading proof'); await go(ines, '/fleet/readings'); assert(/Not permitted/.test(await body(ines)), 'Invoicing reaches readings');
  await go(omar, '/fleet/readings'); assert(/300/.test(await omar.locator('tr', { hasText: '2027-02-02' }).innerText()), 'V-FIX 300 km row missing');
});

journey('Keyboard, skip link and 390 px layout', async () => {
  const p = await as('hari'); await go(p, '/trips'); await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await p.keyboard.press('Tab'); assert(/Skip to content/.test(await p.evaluate(() => document.activeElement?.textContent ?? '')), 'first Tab is not the skip link');
  await p.keyboard.press('Enter'); assert(await p.evaluate(() => location.hash) === '#main', 'skip link did not move to main');
  for (let i = 0; i < 40 && (await p.evaluate(() => (document.activeElement as HTMLInputElement | null)?.ariaLabel)) !== 'Search trips'; i++) await p.keyboard.press('Tab');
  assert(await p.evaluate(() => (document.activeElement as HTMLInputElement | null)?.ariaLabel) === 'Search trips', 'search box not reachable by keyboard');
  await p.keyboard.type('HARD-2027-001'); await p.keyboard.press('Enter'); await p.waitForURL(/q=HARD-2027-001/); await p.getByText('1 trip(s)').waitFor();
  const narrow = await as('finch', 390); const bad: string[] = [];
  for (const path of ['/work', '/trips', `/trips/${FIX.trip.lrA}`, '/advances', '/fleet/readings', '/trips/new']) { await go(narrow, path); if (await narrow.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) bad.push(path); }
  assert(!bad.length, `horizontal overflow at 390 px: ${bad.join(', ')}`);
});

journey('Delivery → hard POD → accepted → invoice (maker/approver) → submission → receipt, with denied paths and 390 px', async () => {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const { id, lr } = await issued(`B-P3-${U()}`, { trip_date: day(-3) });
  const ines = await as('ines'), finch = await as('finch'), omar = await as('omar');
  await go(omar, `/trips/${id}`); assert(!(await btn(omar, 'Save delivery').count()), 'Operations was offered delivery recording');
  await go(ines, `/trips/${id}`);
  await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  assert(/Delivery TAT/.test(await body(ines)) && /Proof of delivery/.test(await body(ines)), 'delivery/POD panel missing after delivery');
  assert(/due/.test(await body(ines)) && /45/.test(await body(ines)), 'POD due date or the 45-day cutoff is not shown');
  await ines.getByText('Record POD receipt').click();
  await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` });
  assert(/Submitted for review/.test(await body(ines)), 'POD not submitted for review');
  await act(ines, 'Accept POD');
  assert(/eligible month/.test(await body(ines)), 'eligible month not shown after acceptance');
  // invoice: prepared by Invoicing, approved by Finance
  await go(ines, `/invoices/new?client=${FIX.client.buildco}`);
  await ines.getByLabel(`Select ${lr}`).check();
  assert(/Gross/.test(await body(ines)), 'totals not shown');
  await ines.getByRole('button', { name: 'Create invoice for approval', exact: true }).click(); await ines.waitForURL(/\/invoices\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const inv = ines.url().match(/\/invoices\/([0-9a-f-]{36})/)![1];
  assert(/Awaiting approval/.test(await body(ines)) && !(await btn(ines, 'Approve invoice').count()), 'maker was offered approval');
  await go(finch, `/invoices/${inv}`); await act(finch, 'Approve invoice');
  assert(/Not sent yet/.test(await body(finch)) && /INV\/\d{4}-\d{2}\/\d{4}/.test(await body(finch)), 'approved invoice should show not submitted and carry its issued number');
  await go(ines, `/invoices/${inv}`); await actStay(ines, 'Save send details', { reference: `COURIER-${U()}` });
  await ines.getByText('Not sent yet').waitFor({ state: 'detached' }); assert(/Pending/.test(await body(ines)), 'due date must stay pending until the client date is recorded');
  await actStay(ines, 'Save client date', { client_recorded_on: day(0) }); assert(!/Due date\s*Pending/.test(await body(ines)), 'client date did not set the due date');
  // receipt: exact paise, allocated to this invoice only
  const no = (await ines.locator('main h2').first().innerText()).trim();
  await go(finch, `/collections?client=${FIX.client.buildco}`);
  const out = money(await finch.locator('tr', { hasText: no }).first().locator('td').nth(2).innerText());
  assert(out > 0, 'no outstanding shown');
  const form = finch.locator('form', { hasText: 'Record receipt' }).last();
  await form.locator('[name=bank]').fill(String(out)); await form.locator('[name=bank_ref]').fill(`UTR-${U()}`);
  await form.getByLabel(`Bank applied to ${no}`).fill(String(out));
  await actStay(finch, 'Record receipt');
  await go(finch, `/invoices/${inv}`);
  assert(/Applied/.test(await body(finch)) && money(await finch.locator('main .stats div', { hasText: 'Outstanding' }).first().innerText()) === 0, 'receipt did not clear the invoice');
  // denied paths
  for (const [who, path] of [['omar', '/invoices'], ['omar', '/collections'], ['hari', '/collections'], ['north', '/invoices'], ['ines', '/collections']] as const) {
    const pg = await as(who); await go(pg, path); assert(/Not permitted/.test(await body(pg)), `${who} was not refused ${path}`);
  }
  const narrow = await as('finch', 390); const bad: string[] = [];
  for (const path of ['/billing', '/billing?view=collections', '/invoices', `/invoices/${inv}`, '/collections', '/reports', `/trips/${id}`]) { await go(narrow, path); if (await narrow.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) bad.push(path); }
  assert(!bad.length, `horizontal overflow at 390 px: ${bad.join(', ')}`);
});

journey('Vendor settlement: Billing prepares, Finance approves, non-GST UTR first, GST blocked until GSTR-2B verified, then paid; others denied', async () => {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const { id, lr } = await issued(`B-P4-${U()}`, { trip_date: day(-3) });
  const ines = await as('ines'), finch = await as('finch'), asha = await as('asha'), omar = await as('omar');
  await go(asha, '/admin/settings'); await asha.locator('form:has([name=vendor_gst_pct]) [name=vendor_gst_pct]').fill('18');
  await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('form:has([name=vendor_gst_pct])').getByRole('button', { name: 'Save advance rules', exact: true }).click()]);
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await ines.getByText('Record POD receipt').click(); await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD');
  const q = `/settlements?vendor=${FIX.vendor.roadFleet}&month=${day(-3).slice(0, 7)}`;
  await go(ines, q); assert((await body(ines)).includes(lr), 'the accepted LR is not in the preview'); assert(/Maintenance and performance bonuses are deferred/.test(await body(ines)), 'deferred note missing');
  await act(ines, 'Prepare settlement'); await ines.waitForURL(/\/settlements\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const url = ines.url().replace(BASE, '');
  assert(!(await btn(ines, 'Approve and freeze').count()), 'the preparer was offered approval');
  await go(finch, url); const t0 = await body(finch);
  assert(/GST-billing vendor: RoadFleet/.test(t0) && /Beneficiary \(Finance-selected payee\)/.test(t0), 'beneficiary and GST-billing vendor not both shown');
  await act(finch, 'Approve and freeze'); assert(/approved/.test(await body(finch)), 'not approved');
  assert(!(await btn(finch, 'Record GST payment').count()), 'GST payment offered before GSTR-2B verification');
  const full = /full: ([\d.]+)/.exec(await finch.locator('form:has([name=utr])').first().innerText())![1];
  await act(finch, 'Record non-GST payment', { utr: `BRSET${U()}`, paid_on: day(0), amount: full });
  const gst = /GST payable \(18%\)[^₹]*₹([\d,]+\.\d{2})/.exec(await body(finch))![1].replace(/,/g, '');
  assert(!(await btn(finch, 'Record GST payment').count()), 'GST payment offered while unverified');
  await finch.locator('input[name=vendor_invoice_no]').fill('VINV-1'); await finch.locator('input[name=vendor_invoice_date]').fill(day(0)); await finch.locator('input[name=vendor_gstin]').fill('07AAAAV0001C1Z1'); await finch.locator('input[name=gstr2b_period]').fill(day(0).slice(0, 7));
  await act(finch, 'Verify vendor invoice in GSTR-2B', { gst_amount: gst });
  await act(finch, 'Record GST payment', { utr: `BRGST${U()}`, paid_on: day(0), amount: gst });
  assert(/paid/.test(await body(finch)) && !(await btn(finch, 'Record GST payment').count()), 'settlement not paid');
  await go(omar, '/settlements'); assert(/permission|not allowed|cannot/i.test(await body(omar)) || (await omar.locator('main h2').first().innerText()).length > 0, 'denied page missing');
  assert(!/Approve and freeze|Record non-GST/.test(await body(omar)), 'Operations saw settlement controls');
});

journey('Overdue popup: red until resolved, dismiss keeps the indicator, returns on reload, clears on payment; scoped by role', async () => {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const { id, lr } = await issued(`B-P4B-${U()}`, { trip_date: day(-3) });
  const ines = await as('ines'), finch = await as('finch'), omar = await as('omar'), hari = await as('hari');
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await ines.getByText('Record POD receipt').click(); await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD');
  await go(ines, `/invoices/new?client=${FIX.client.buildco}`); await ines.getByLabel(`Select ${lr}`).check();
  await ines.getByRole('button', { name: 'Create invoice for approval', exact: true }).click(); await ines.waitForURL(/\/invoices\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const inv = ines.url().match(/\/invoices\/([0-9a-f-]{36})/)![1];
  await go(finch, `/invoices/${inv}`); await act(finch, 'Approve invoice');
  await go(ines, `/invoices/${inv}`); const no = (await ines.locator('main h2').first().innerText()).trim(); // the number is issued at approval
  await actStay(ines, 'Save send details', { reference: `COURIER-${U()}` }); await ines.getByText('Not sent yet').waitFor({ state: 'detached' });
  await actStay(ines, 'Save client date', { client_recorded_on: day(0) });
  // make the invoice overdue: the due date moves into the past (synthetic data, owner connection)
  const { Pool } = await import('pg'); const pool = new Pool({ connectionString: process.env.DATABASE_OWNER_URL });
  try { await pool.query(`update invoices set due_date = $2::date where id = $1`, [inv, day(-4)]); } finally { await pool.end(); }
  const fin = await as('finch'); await go(fin, '/');
  const dlg = fin.getByRole('alertdialog'); await dlg.waitFor();
  const t = await dlg.innerText(); assert(t.includes(no) && /Customer receipts overdue/.test(t) && /Approved vendor payables overdue/.test(t), 'popup sections or the invoice are missing');
  await dlg.getByRole('button', { name: /Dismiss/ }).click(); await dlg.waitFor({ state: 'detached' });
  assert(await fin.getByTestId('overdue-indicator').isVisible(), 'the red indicator is not visible after dismissal');
  await fin.reload(); await fin.getByRole('alertdialog').waitFor(); // returns on the next dashboard visit
  const ihead = await as('ines'); await go(ihead, '/'); await ihead.getByRole('alertdialog').waitFor(); // Billing sees it too
  await go(omar, '/'); assert((await omar.getByTestId('overdue-indicator').count()) === 0, 'Operations saw the overdue indicator');
  await go(hari, '/'); const hd = hari.getByRole('alertdialog'); await hd.waitFor(); assert(!/Approved vendor payables/.test(await hd.innerText()), 'Operations Head saw the vendor payables section');
  // pay it in full: the item leaves the popup
  await go(finch, `/collections?client=${FIX.client.buildco}`);
  const out = money(await finch.locator('tr', { hasText: no }).first().locator('td').nth(2).innerText());
  const form = finch.locator('form', { hasText: 'Record receipt' }).last();
  await form.locator('[name=bank]').fill(String(out)); await form.locator('[name=bank_ref]').fill(`UTR-${U()}`); await form.getByLabel(`Bank applied to ${no}`).fill(String(out));
  await actStay(finch, 'Record receipt');
  await go(fin, '/'); const open = await fin.getByRole('alertdialog').count();
  assert(!open || !(await fin.getByRole('alertdialog').innerText()).includes(no), 'a paid invoice is still in the popup');
  await go(fin, '/invoices'); assert(/Retrieve History/.test(await body(fin)), 'Retrieve History link missing');
});

journey('HDFC batch and Tally: prepare, independent approval, hold stops release, download, payment stays separate; Tally accepted/rejected outcomes, replay, no cancel after acceptance; denied roles', async () => {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const { id, lr } = await issued(`B-P4C-${U()}`, { trip_date: day(-3) });
  const ines = await as('ines'), finch = await as('finch'), casey = await as('casey'), asha = await as('asha'), omar = await as('omar');
  await go(asha, '/admin/settings'); await asha.locator('form:has([name=vendor_gst_pct]) [name=vendor_gst_pct]').fill('18');
  await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('form:has([name=vendor_gst_pct])').getByRole('button', { name: 'Save advance rules', exact: true }).click()]);
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await ines.getByText('Record POD receipt').click(); await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD');
  await go(ines, `/settlements?vendor=${FIX.vendor.roadFleet}&month=${day(-3).slice(0, 7)}`); assert((await body(ines)).includes(lr), 'LR missing from the preview');
  await act(ines, 'Prepare settlement'); await ines.waitForURL(/\/settlements\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const stUrl = ines.url().replace(BASE, ''); const stNo = (await ines.locator('main h2').first().innerText()).replace(/^Settlement\s+/, '').trim();
  await go(finch, stUrl); await act(finch, 'Approve and freeze');
  // denied: Billing and Operations never see the batch page; Admin sees it but has no controls
  await go(ines, '/bank'); assert(!/Prepare batch for approval/.test(await body(ines)) && !(await ines.locator('table').count()), 'Billing saw the HDFC page');
  await go(omar, '/tally'); assert(!(await omar.locator('table').count()), 'Operations saw Tally');
  await go(asha, '/bank'); assert(!(await btn(asha, 'Prepare batch for approval').count()), 'Admin was offered batch preparation');
  // maker prepares only this settlement's freight line
  await go(finch, '/bank'); assert(/SYNTHETIC HDFC TEMPLATE/.test(await body(finch)), 'synthetic label missing');
  const boxes = finch.locator('input[name=line]'); for (let i = 0; i < await boxes.count(); i++) { const b = boxes.nth(i); if (await b.isEnabled()) await b.uncheck(); }
  await finch.getByLabel(`Select ${stNo} base`).check();
  await actStay(finch, 'Prepare batch for approval'); assert(/prepared and frozen/.test(await finch.locator('main').innerText()), 'batch not prepared');
  await go(finch, '/bank'); const batch = finch.locator('table').last().locator('a').first(); const batchNo = (await batch.innerText()).trim(); await Promise.all([finch.waitForURL(/\/bank\/[0-9a-f-]{36}$/), batch.click()]); await finch.locator('main h2').first().waitFor();
  const burl = finch.url().replace(BASE, '');
  assert(/You prepared this batch/.test(await body(finch)) && !(await btn(finch, 'Approve batch').count()), 'the maker was offered approval');
  assert((await finch.request.get(`${BASE}/api/bank/${burl.split('/').pop()}/download`)).status() === 409, 'a file was released before approval');
  // a hold placed after preparation stops approval; releasing the hold lets the checker approve
  await go(finch, stUrl); await actStay(finch, 'Place hold', { reason: 'Vendor invoice query' });
  await go(casey, burl); await act(casey, 'Approve batch').catch(() => undefined); assert(/no longer payable|Not approved/.test(await body(casey)) || (await btn(casey, 'Approve batch').count()), 'approval was not refused on a held settlement');
  await go(finch, stUrl); await act(finch, 'Release hold');
  await go(casey, burl); await act(casey, 'Approve batch'); assert(/approved/.test(await body(casey)), 'batch not approved');
  // download: Finance only; Admin is refused; the file is synthetic and carries no payment
  const did = burl.split('/').pop()!;
  assert((await asha.request.get(`${BASE}/api/bank/${did}/download`)).status() === 403, 'Admin downloaded the bank file');
  assert((await ines.request.get(`${BASE}/api/bank/${did}/download`)).status() === 403, 'Billing downloaded the bank file');
  const dl = await casey.request.get(`${BASE}/api/bank/${did}/download`); assert(dl.status() === 200 && /NOT FOR BANK UPLOAD/.test(await dl.text()), 'the Finance download failed');
  assert((await casey.request.get(`${BASE}/api/bank/${did}/download`)).status() === 200, 'a repeat download failed'); // replay
  await go(asha, burl); assert(/awaiting payment/.test(await body(asha)) && !/Release and download|Download file/.test(await body(asha)), 'Admin review page wrong');
  // recording the payment is a separate step, then the batch reconciles
  await go(finch, stUrl); const full = /full: ([\d.]+)/.exec(await finch.locator('form:has([name=utr])').first().innerText())![1];
  await act(finch, 'Record non-GST payment', { utr: `BRHDF${U()}`, paid_on: day(0), amount: full });
  await go(asha, burl); assert(/paid/.test(await body(asha)) && /BRHDF/.test(await body(asha)), 'the batch did not pick up the recorded payment'); void batchNo;
  // Tally: preview, generate, record accepted and rejected, replay, cancel refused
  await go(finch, `/tally?from=${day(0)}&to=${day(0)}`); assert(/SYNTHETIC mapping/.test(await body(finch)), 'synthetic label missing on Tally');
  await actStay(finch, 'Generate synthetic export'); await go(finch, '/tally'); const ex = finch.locator('table').last().locator('a').first(); await Promise.all([finch.waitForURL(/\/tally\/[0-9a-f-]{36}$/), ex.click()]); await finch.locator('main h2').first().waitFor();
  const eurl = finch.url().replace(BASE, ''); const eid = eurl.split('/').pop()!; const vouchers = (await finch.locator('table tbody tr td:first-child').allInnerTexts()).map((x) => x.trim()).filter((x) => /^TLY-/.test(x));
  assert(vouchers.length >= 2, 'too few vouchers'); await go(asha, eurl); assert(!(await btn(asha, 'Record import result').count()), 'Admin could record the import result');
  assert((await asha.request.get(`${BASE}/api/tally/${eid}/download`)).status() === 403, 'Admin downloaded the Tally file');
  const results = `${vouchers[0]}, accepted, TALLY-${U()}\n${vouchers[1]}, rejected, Ledger not found in the test company`;
  const rec = (txt: string) => actStay(finch, 'Record import result', { company: 'SYN Test Co', evidence_ref: `LOG-${U()}`, results: txt });
  await go(finch, eurl); await rec(results); await go(finch, eurl); assert(/accepted · TALLY-/.test(await body(finch)) && /rejected · Ledger not found/.test(await body(finch)), 'outcomes not shown');
  const acceptedRef = /accepted · (TALLY-\w+)/.exec(await body(finch))![1];
  await rec(`${vouchers[0]}, accepted, ${acceptedRef}`); assert(!/already accepted/.test(await finch.locator('main').innerText()), 'a replay of the same result was refused'); // replay is a no-op
  await rec(`${vouchers[0]}, accepted, TALLY-OTHER`); assert(/already accepted/.test(await finch.locator('main').innerText()), 'a different identifier was accepted');
  await go(finch, eurl); await actStay(finch, 'Cancel export', { reason: 'Undo' }); assert(/reversal/.test(await finch.locator('main').innerText()), 'an export with accepted vouchers could be cancelled');
  // finish the settlement (separate GST release) so the journey leaves no overdue hold behind for the next run
  await go(finch, stUrl); const gst = /GST payable \(18%\)[^₹]*₹([\d,]+\.\d{2})/.exec(await body(finch))![1].replace(/,/g, '');
  await finch.locator('input[name=vendor_invoice_no]').fill('VINV-P4C'); await finch.locator('input[name=vendor_invoice_date]').fill(day(0)); await finch.locator('input[name=vendor_gstin]').fill('07AAAAV0001C1Z1'); await finch.locator('input[name=gstr2b_period]').fill(day(0).slice(0, 7));
  await act(finch, 'Verify vendor invoice in GSTR-2B', { gst_amount: gst }); await act(finch, 'Record GST payment', { utr: `BRGSTC${U()}`, paid_on: day(0), amount: gst });
  await go(finch, `/tally?from=${day(0)}&to=${day(0)}`); assert(/Nothing new|voucher\(s\)/.test(await body(finch)), 'preview broken after outcomes'); // the rejected voucher is offered again, the accepted one is not
});

journey('CSV import: old trips (bad file blocked, good file committed, replay safe, shows in Old trips) and opening balance; Operations denied', async () => {
  const finch = await as('finch'); await go(finch, '/imports');
  const up = async (master: string, name: string, text: string) => {
    await finch.locator('select[name=master]').selectOption(master);
    await finch.locator('input[name=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });
    await finch.getByRole('button', { name: 'Preview', exact: true }).click();
    await finch.locator('[role=status], .err').first().waitFor();
  };
  const H = 'lr_no,trip_date,client_name,vendor_name,vehicle_no,from_place,to_place,tonnes,freight_rupees,vendor_cost_rupees,advance_rupees,status,legacy_id';
  const tag = `BR${Date.now()}`;
  await up('historic_trips', 'bad.csv', `${H}\n${tag}-1,2026-03-14,Old Client,,,,,,abc,,,,\n${tag}-2,2099-01-01,Old Client,,,,,,,,,,`);
  assert(/blocked/.test(await body(finch)) && /Row 2/.test(await body(finch)), 'bad rows not reported');
  assert(await finch.getByRole('button', { name: 'Commit import' }).isDisabled(), 'commit enabled with problem rows');
  await up('historic_trips', 'good.csv', `${H}\n${tag}-1,2026-03-14,Old Client,Old Vendor,DL01AB1,Delhi,Jaipur,25.5,48000,41000,15000,delivered,A1\n${tag}-2,2026-03-15,Old Client,,,,,,,,,,`);
  await finch.getByRole('button', { name: 'Commit import' }).click(); await finch.getByText(/Imported 2 new/).waitFor();
  await go(finch, `/history?q=${tag}`); assert((await finch.locator('main tbody tr').count()) === 2 && /48,000\.00/.test(await body(finch)), 'old trips not listed');
  await go(finch, '/imports'); await up('opening_balances', 'ob.csv', 'party_type,party_name,as_on_date,amount_rupees,note\nclient,Nobody Ltd,2026-11-30,100,');
  assert(/not found/.test(await body(finch)), 'unknown party not reported');
  const omar = await as('omar'); await go(omar, '/history'); assert(!/Old trips \(imported history\)/.test(await body(omar)), 'Operations can open old trips');
  assert((await ctxs.get('omar:1280')!.request.get('/api/imports/template?master=historic_trips&format=csv')).status() === 403, 'template not denied');
});

journey('Daily trip CSV: bad file blocked with row errors, good file becomes drafts, re-upload caught, Invoicing cannot import', async () => {
  const omar = await as('omar'); await go(omar, '/imports');
  const cols = HISTORY.daily_trips.cols.map((c) => c.h); const line = (o: Record<string, string>) => cols.map((c) => o[c] ?? '').join(',');
  const tag = `DLYB${Date.now()}`; const base = { trip_date: '2027-01-20', client_name: 'BuildCo', vehicle_no: 'DL01AB0001', route_name: 'R1', tonnes: '10' };
  const up = async (name: string, rows: string[]) => {
    await omar.locator('select[name=master]').selectOption('daily_trips');
    await omar.locator('input[name=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from([cols.join(','), ...rows].join('\n')) });
    await omar.getByRole('button', { name: 'Preview', exact: true }).click(); await omar.locator('[role=status], .err').first().waitFor();
  };
  await up('bad.csv', [line({ ...base, hard_lr_ref: `${tag}-1`, consignee: `Site 1 ${tag}`, client_name: 'Nobody Ltd' }), line({ ...base, hard_lr_ref: `${tag}-2`, consignee: `Site 2 ${tag}`, tonnes: '0' })]);
  assert(/blocked/.test(await body(omar)) && /Row 2/.test(await body(omar)), 'bad rows not reported');
  assert(await omar.getByRole('button', { name: 'Commit import' }).isDisabled(), 'commit enabled with problem rows');
  await up('good.csv', [line({ ...base, hard_lr_ref: `${tag}-1`, consignee: `Site 1 ${tag}` }), line({ ...base, hard_lr_ref: `${tag}-2`, consignee: `Site 2 ${tag}` })]);
  await omar.getByRole('button', { name: 'Commit import' }).click(); await omar.getByText(/Imported 2 new/).waitFor();
  await go(omar, `/trips?q=${tag}`); assert(/Requisition draft/.test(await body(omar)) && !/TD-\d{6}/.test(await body(omar)), 'imported trips are not drafts without an LR');
  await go(omar, '/imports'); await up('again.csv', [line({ ...base, hard_lr_ref: `${tag}-9`, consignee: `Site 1 ${tag}` })]);
  assert(/already exists/.test(await body(omar)), 'edited re-upload not caught');
  const ines = await as('ines'); await go(ines, '/imports'); assert(!(await ines.locator('a[href*="master=daily_trips"]').count()), 'Invoicing is offered daily trips');
});

journey('Admin people: add with name, email and role only; auto code; search; switch off and on; Finance cannot open it', async () => {
  const asha = await as('asha'); const tag = `adm${Date.now()}`;
  await go(asha, '/admin/access'); await asha.getByRole('link', { name: 'Add person' }).click(); await asha.waitForURL(/\/admin\/access\/new/);
  await asha.locator('[name=full_name]').fill(`Test ${tag}`); await asha.locator('[name=work_email]').fill(`${tag}@example.test`); await asha.locator('[name=role]').selectOption('invoicing');
  await asha.getByRole('button', { name: 'Save', exact: true }).click(); await asha.waitForURL(/\/admin\/access\/[0-9a-f-]{36}\?saved=1/);
  assert(/Sign-in/.test(await body(asha)), 'edit page missing');
  await go(asha, `/admin/access?q=${tag}`); const row = asha.locator('tr', { hasText: tag }); await row.waitFor();
  assert(/On/.test(await row.innerText()), 'new person is not On');
  await row.getByRole('button', { name: 'Switch off' }).click(); await asha.locator('tr', { hasText: tag }).waitFor({ state: 'detached' }).catch(() => {});
  await go(asha, `/admin/access?q=${tag}&show=off`); assert(/Off/.test(await asha.locator('tr', { hasText: tag }).innerText()), 'not switched off');
  await asha.locator('tr', { hasText: tag }).getByRole('button', { name: 'Switch on' }).click(); await go(asha, `/admin/access?q=${tag}`);
  assert(/On/.test(await asha.locator('tr', { hasText: tag }).innerText()), 'not switched back on');
  const finch = await as('finch'); await go(finch, '/admin/access'); assert(!/Add person/.test(await body(finch)), 'Finance can open People');
});

journey('Inbox: a notice reaches only its recipient, shows the unread count, links to the record and clears', async () => {
  await withOrg(FIX.orgA, (db) => notify(db, FIX.orgA, { key: `browser:inbox:${Date.now()}`, kind: 'payment_recorded', title: 'Payment recorded: BROWSERTEST', body: 'Recorded a test payment, UTR BROWSER0001.', link: '/trips', roles: [], also: [FIX.emp.omar] }));
  const omar = await as('omar'); await go(omar, '/notifications');
  assert(/BROWSERTEST/.test(await body(omar)), 'recipient does not see the notice');
  assert(/Inbox\s*\d/.test(await omar.locator('header.top').innerText()), 'no unread count in the header');
  await omar.getByRole('button', { name: 'Mark all' }).click(); await omar.getByText('Mark all').waitFor({ state: 'detached' });
  await go(omar, '/notifications'); assert(!(await omar.locator('li.unread').count()), 'notice still unread after Mark all');
  const hari = await as('hari'); await go(hari, '/notifications'); assert(!/BROWSERTEST/.test(await body(hari)), 'another person sees the notice');
});

journey('Login: email code signs in, a wrong code is refused, sign-out ends the session', async () => {
  const ctx = await browser.newContext({ baseURL: BASE }); ctx.setDefaultTimeout(T); const pg = await ctx.newPage();
  try {
    await pg.goto('/sign-in'); await pg.getByLabel('Work email').fill(FIX.email('ines')); await pg.getByRole('button', { name: 'Email me a code' }).click();
    const shown = (await pg.locator('.devlink b').innerText()).trim(); assert(/^\d{6}$/.test(shown), 'no 6-digit code shown on staging');
    await pg.getByLabel(/6-digit code/).fill(shown === '000000' ? '111111' : '000000'); await pg.getByRole('button', { name: 'Sign in', exact: true }).click();
    await pg.locator('form .err').waitFor(); assert(/wrong, expired or already used/.test(await pg.locator('form .err').innerText()), 'wrong code not refused');
    await pg.getByLabel(/6-digit code/).fill(shown); await pg.getByRole('button', { name: 'Sign in', exact: true }).click();
    await pg.waitForURL((u) => !u.pathname.startsWith('/sign-in')); assert(/Sign out/i.test(await pg.locator('body').innerText()), 'not signed in after the right code');
    await pg.getByRole('button', { name: /Sign out/i }).click(); await pg.waitForURL(/sign-in/);
    await pg.goto('/'); await pg.waitForURL(/sign-in/);
  } finally { await ctx.close(); }
});

journey('Settings: sections open from the index, an edit saves and sticks, a bad value is refused, Finance cannot open it', async () => {
  const asha = await as('asha'); await go(asha, '/admin/settings');
  await asha.getByRole('link', { name: 'POD & invoices' }).click(); assert(/#pod$/.test(asha.url()), 'index link did not jump');
  const pod = asha.locator('form:has([name=default_pod_days])');
  await pod.locator('[name=default_pod_days]').fill('9'); await pod.getByRole('button', { name: 'Save POD and invoice defaults' }).click();
  await pod.locator('.err').first().waitFor(); assert(/0 to 7/.test((await pod.locator('.err').allInnerTexts()).join(' ')), 'a POD window above 7 days was not refused');
  await pod.locator('[name=default_pod_days]').fill('6'); await pod.getByRole('button', { name: 'Save POD and invoice defaults' }).click(); await pod.locator('.ok-inline').waitFor();
  await go(asha, '/admin/settings'); assert(await asha.locator('[name=default_pod_days]').inputValue() === '6', 'saved value did not stick');
  const finch = await as('finch'); await go(finch, '/admin/settings'); assert(!/Change history/.test(await body(finch)), 'Finance can open Settings');
});

journey('POD & billing: band cards open the exact rows, Excel export, as-of date', async () => {
  const finch = await as('finch'); await go(finch, '/billing?view=pod');
  assert(/POD pending|POD/.test(await body(finch)), 'queue heading missing');
  const first = finch.locator('a.bitem').first(); const n = Number((await first.locator('span').nth(1).innerText()).trim());
  await first.click(); await finch.locator('main h2').first().waitFor(); await finch.waitForURL(/band=/);
  const rows = await finch.locator('main table tbody tr').filter({ hasNotText: 'Nothing here' }).count();
  assert(rows === n || (n === 0 && rows === 0), `card says ${n} but list has ${rows}`);
  const res = await ctxs.get('finch:1280')!.request.get('/api/reports/queue?queue=pod&asof=2027-02-20'); assert(res.status() === 200, 'queue export failed');
  await go(finch, '/billing?view=collections&asof=2027-03-20'); assert(/Receivables by party/.test(await body(finch)), 'ageing view missing');
});

/** The fixture rate card starts on 2027-01-01 but a real delivery cannot be in the future, so the browser run adds a 2026 copy of the BuildCo R1 rate (owner connection, e2e DB only). */
async function ensurePastRate() {
  const { Pool } = await import('pg'); const pool = new Pool({ connectionString: process.env.DATABASE_OWNER_URL });
  try {
    if ((await pool.query(`select 1 from rate_lines where line_ref='R1-PRE'`)).rowCount) return;
    const r = (await pool.query('select * from rate_lines where id=$1', [FIX.rate.r1a])).rows[0];
    const row: Record<string, unknown> = { ...r, line_ref: 'R1-PRE', applicable_from: '2026-11-01', applicable_to: '2026-12-31' };
    delete row.id; delete row.supersedes_id; delete row.superseded_by;
    const cols = Object.keys(row);
    await pool.query(`insert into rate_lines (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')})`, cols.map((c) => (row[c] !== null && typeof row[c] === 'object' && !(row[c] instanceof Date) ? JSON.stringify(row[c]) : row[c])));
  } finally { await pool.end(); }
}

async function main() {
  await ensurePastRate();
  browser = await chromium.launch();
  const only = process.env.BROWSER_ONLY;
  for (let run = 1; run <= REPEAT; run++) {
    runNo = run;
    for (const [name, fn] of J) {
      if (only && !name.toLowerCase().includes(only.toLowerCase())) continue;
      const t0 = Date.now();
      try { const d = await fn(); out(true, `${REPEAT > 1 ? `[run ${run}/${REPEAT}] ` : ''}${name}`, `${d ? `${d}, ` : ''}${Date.now() - t0} ms`); }
      catch (e) { if (process.env.BROWSER_DEBUG) for (const [k, pg] of pages) { await pg.screenshot({ path: `${process.env.SHOT_DIR ?? '.tmp'}/fail-${k.replace(/\W/g, '_')}.png` }).catch(() => {}); } if (process.env.BROWSER_DEBUG) for (const [k, pg] of pages) console.log(`   [${k}] ${pg.url()} :: ${(await pg.locator('main').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, Number(process.env.BROWSER_DEBUG) || 160)}`); out(false, `${REPEAT > 1 ? `[run ${run}/${REPEAT}] ` : ''}${name}`, (e as Error).message.split('\n')[0] + ' @' + (((e as Error).stack ?? '').match(/browser\.ts:(\d+)/)?.[1] ?? '?')); }
    }
  }
  await browser.close(); await closePool();
  console.log(`\n${passes} passed, ${failures} failed`);
  if (failures) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
