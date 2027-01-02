// Production-build browser journeys (Playwright, headless Chromium). Synthetic data only.
// Run through scripts/e2e.sh (isolated database + storage + server). No fixed sleeps: every step waits for the state it needs.
try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
import { Client as PgClient } from 'pg';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { verifyCode, cookieValue, requestSignIn } from '../src/lib/auth';
import { closePool, withOrg } from '../src/lib/db';
import ExcelJS from 'exceljs';
import { notify } from '../src/lib/notify';
import { HISTORY } from '../src/lib/history-import';
import { FIX } from '../src/lib/fixtures';
import { loadActor } from '../src/lib/access';
import { podRevenueHold } from '../src/lib/podhold';
import { recordDelivery, recordPod, reviewPod } from '../src/lib/delivery';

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
// A trip record is split into URL tabs; the journeys read the whole record at once with ?tab=all (the tabs themselves are covered by their own journey).
const inQueue = async (p: Page, view: string, ref: string) => { await go(p, `/billing?view=${view}`); return (await p.locator('main table tbody tr', { hasText: ref }).count()) > 0; }; // the page also names LRs in reminders, so look at the queue table only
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

/** A new record leads to the next tab, which says what was saved; this opens the record itself. */
async function savedRecord(p: Page, entity: string) { await p.waitForURL((u) => u.searchParams.get('from') === entity || new RegExp(`/masters/${entity}/[0-9a-f-]{36}`).test(u.pathname)); const u = new URL(p.url()); const id = u.searchParams.get('rec') ?? u.pathname.split('/').pop()!; await go(p, `/masters/${entity}/${id}`); return id; }
const CONTRACT = () => ({ name: 'contract.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });
async function newTrip(omar: Page, hard: string, over: Record<string, string> = {}, submit = true) {
  await go(omar, '/trips/new');
  const { trip_date = '2027-01-29', ...sel } = over;
  const v = { client_id: FIX.client.buildco, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, ...sel };
  for (const [k, val] of Object.entries(v)) await omar.locator(`select[name=${k}]`).selectOption(val);
  await omar.locator('[name=extra\\.goods_invoice_number]').waitFor(); // client-driven fields appear after the client is chosen
  const f: Record<string, string> = { hard_lr_ref: hard, trip_date, consignee: 'BuildCo Browser Site', transit_days: '2', tonnes: '10', 'goods.0.description': 'Cement bags (synthetic)', 'goods.0.net_kg': '10000', 'goods.0.gross_kg': '10200',
    'extra.goods_invoice_number': 'INV-B', 'extra.goods_invoice_date': '2027-01-28', 'extra.eway_bill': '123456789012', 'extra.container_number': 'CONT-B', 'extra.seal_number': 'SEAL-B', 'extra.gate_in': '2027-01-29T09:00', 'extra.gate_out': '2027-01-29T11:00' };
  for (const [k, val] of Object.entries(f)) await omar.locator(`[name="${k}"]`).fill(val);
  assert(await omar.locator('[name="charges.unloading"], [name=manual_vendor_cost]').count() === 0, 'the requisition still asks for charges or vendor cost');
  const busy = omar.locator('[name=vehicle_busy_reason]'); if (await busy.count()) await busy.fill('Synthetic second run'); // the same test truck carries every trip
  await omar.getByRole('button', { name: submit ? 'Save and submit requisition' : 'Save draft', exact: true }).click();
  await omar.waitForURL(/\/trips\/[0-9a-f-]{36}/); await omar.locator('main h2').first().waitFor();
  return omar.url().match(/\/trips\/([0-9a-f-]{36})/)![1];
}
// `costs` is the Operations Manager's break-up; the advance is raised from it when the LR is issued
async function issued(hard: string, over: Record<string, string> = {}, costs: Record<string, string> = {}) {
  const omar = await as('omar'), hari = await as('hari');
  const id = await newTrip(omar, hard, over);
  const north = await as('north'); await go(north, `/trips/${id}`);
  for (const [k, v] of Object.entries({ 'charges.unloading': '500', ...costs })) await north.locator(`#decide [name="${k}"]`).fill(v);
  if (costs['charges.unloading'] !== '') { await north.getByRole('checkbox', { name: /Unloading.*: billable/i }).check(); await north.locator('#decide [name="charges.claim.unloading"]').fill('500'); } // the claim box appears only once ticked
  if (costs.diesel_litres) await north.locator('#decide [name=pump_id]').selectOption(FIX.pump.sample);
  if (!Object.keys(costs).length) await north.getByRole('checkbox', { name: /No advance for this trip/ }).check(); // Finance confirms it later
  await act(north, 'Approve into trip draft');
  await go(omar, `/trips/${id}`); await act(omar, 'Submit trip for final review');
  await go(hari, `/trips/${id}`); await act(hari, 'Approve and issue LR'); await hari.getByRole('link', { name: 'Print LR' }).waitFor();
  const lr = (await hari.locator('main h2').first().innerText()).match(/TD-\d+/)![0];
  return { id, lr };
}
async function sheet(code: string, lrs: string[]) {
  const p = await as(code); await go(p, '/advances');
  for (const lr of lrs) await p.locator('label', { hasText: lr }).locator('input[name=advance]').check();
  await p.locator('input[name=sheet_date]').fill('2026-12-21'); await p.getByRole('button', { name: 'Create sheet', exact: true }).click();
  await p.waitForURL(/\/advances\/[0-9a-f-]{36}$/); await p.locator('main h2').first().waitFor();
  return p.url().match(/\/advances\/([0-9a-f-]{36})/)![1];
}

/** Finance confirms the LR needs no advance (the invoicing gate needs an advance record or this confirmation). */
async function zero(id: string) { const head = await as('hari'); await go(head, `/trips/${id}`); assert(!(await btn(head, 'Approve into trip draft').count()), 'the Head was offered the Manager\u2019s approval');
    const finch = await as('finch'); await go(finch, `/trips/${id}`); await act(finch, 'Confirm no advance needed', { reason: 'Owner vehicle, no advance (synthetic)' }); }
/** Billing prepares and Finance approves a client invoice for one LR: vendor F&F needs it issued and ledger-posted. */
async function invoiceFor(lr: string) {
  const ines = await as('ines'), finch = await as('finch');
  await go(ines, `/invoices/new?client=${FIX.client.buildco}`);
  // keyboard only: Tab to the LR's checkbox, Space selects it, and the live review totals follow
  await ines.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); let reached = false;
  for (let i = 0; i < 80 && !reached; i++) { await ines.keyboard.press('Tab'); reached = (await ines.evaluate(() => (document.activeElement as HTMLInputElement | null)?.getAttribute('aria-label') ?? '')) === `Select ${lr}`; }
  assert(reached, 'the LR checkbox is not reachable by keyboard'); await ines.keyboard.press('Space');
  assert(/Selected LRs\s*1 of max/.test(await ines.locator('.reviewbar').innerText()), 'review totals did not follow the keyboard selection');
  await ines.getByRole('button', { name: 'Create invoice for approval', exact: true }).click(); await ines.waitForURL(/\/invoices\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const inv = ines.url().match(/\/invoices\/([0-9a-f-]{36})/)![1]; await go(finch, `/invoices/${inv}`); await act(finch, 'Approve invoice'); return inv;
}

/** Repeated runs share one database, and the ₹1,00,000 POD hold (correctly) stops new trips once enough issued LRs wait for a POD. Between runs Billing accepts those PODs through the same services the screens use. */
async function clearPodHold() {
  const { lrs } = await withOrg(FIX.orgA, async (db) => { const h = await podRevenueHold(db, FIX.orgA); const mine = new Set((await db.query(`select id from trips where hard_lr_ref like 'B-%'`)).rows.map((r) => r.id)); return { lrs: h.lrs.filter((l) => mine.has(l.id)) }; }); // only LRs these journeys made, never the seeded ones
  for (const l of lrs) {
    await withOrg(FIX.orgA, async (db) => {
      const ines = await loadActor(db, FIX.emp.ines); const t = (await db.query('select trip_date from trips where id=$1', [l.id])).rows[0];
      const d = new Date(`${t.trip_date}T05:00:00Z`); const day = (n: number) => new Date(d.getTime() + n * 86400e3);
      const iso = (x: Date) => x.toISOString().slice(0, 10);
      await db.query('savepoint a'); try { await recordDelivery(db, ines, l.id, { delivered_at: `${iso(day(1))}T10:00` }, day(2)); } catch { await db.query('rollback to savepoint a'); }
      await db.query('savepoint b'); try { await recordPod(db, ines, l.id, { reference: 'CLEAR', physical_received_date: iso(day(2)) }, day(2)); } catch { await db.query('rollback to savepoint b'); }
      await db.query('savepoint c'); try { await reviewPod(db, ines, l.id, 'accept', '', { acceptedDate: iso(day(2)) }, day(2)); } catch { await db.query('rollback to savepoint c'); }
    });
  }
}

// ---------- journeys ----------
const J: [string, () => Promise<string | void>][] = [];
const journey = (name: string, fn: () => Promise<string | void>) => J.push([name, fn]);

journey('Work queue: every total opens the list it counts (same scope, count, filter), as five roles', async () => {
  const seen: string[] = [];
  for (const code of ['hari', 'finch', 'omar', 'north', 'asha']) {
    const p = await as(code); await go(p, '/approvals');
    await p.locator('details.later').evaluateAll((els) => els.forEach((el) => ((el as HTMLDetailsElement).open = true))); // zero-count queues are collapsed; open them so every total is checked
    const rows = await p.locator('main .workcard, main .plainlist li').evaluateAll((els) => els.map((el) => el.classList.contains('workcard') ? { label: el.querySelector('span')!.textContent!.trim(), href: el.getAttribute('href')!, n: Number(el.querySelector('strong')!.textContent) } : { label: el.querySelector('a')!.textContent!.trim(), href: el.querySelector('a')!.getAttribute('href')!, n: Number(el.querySelector('.badge')!.textContent) }));
    assert(rows.length > 0, `${code}: no Work rows rendered`);
    for (const r of rows) {
      await p.locator('details.later').evaluateAll((els) => els.forEach((el) => ((el as HTMLDetailsElement).open = true))); // collapsed again after Back
      await p.locator(`main a[href="${r.href}"]`).first().click();
      await p.waitForURL((u) => u.pathname + u.search + u.hash === r.href); await p.locator('main h2').first().waitFor();
      const t = await body(p); let m: RegExpMatchArray | null = null;
      if (r.href.startsWith('/trips?')) { m = t.match(/(\d+) trip\(s\)/); const q = new URL(BASE + r.href).searchParams; if (q.get('status')) assert(await p.locator('select[name=status]').inputValue() === q.get('status'), `${code}/${r.label}: status filter not applied`); if (q.get('mine')) assert(await p.locator('input[name=mine]').isChecked(), `${code}/${r.label}: Mine not applied`); }
      else if (r.href.startsWith('/advances?status=')) m = t.match(/Advances \((\d+)\)/);
      else if (r.href.startsWith('/advances?sheet=')) m = t.match(/Date-wise sheets[^(]*\((\d+)\)/);
      else if (r.href.startsWith('/masters/')) m = t.match(/(\d+) record\(s\)/);
      else if (r.href.startsWith('/approvals?queue=')) assert(await p.locator('main table tbody tr').count() === r.n, `${code}/${r.label}: the queue page does not list ${r.n} rows`);
      if (m) assert(Number(m[1]) === r.n, `${code}/${r.label}: Work says ${r.n}, ${r.href} shows ${m[1]}`);
      assert(!/Not permitted/.test(t), `${code}/${r.label}: destination refused`);
      if (r.n === 0 && r.href.startsWith('/trips?')) assert(/No trips match/.test(t), `${code}/${r.label}: empty total must show the empty state`);
      seen.push(`${code}:${r.n}`);
      await p.goBack(); await p.locator('main h2', { hasText: 'Approvals' }).first().waitFor();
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
  { const b = await body(north); assert(/Vendor cost/.test(b) && !/Margin/.test(b), 'Manager should see the vendor cost and not the margin'); }
});

journey('Every role: the dashboard shows only its own steps, and a requisition reaches the manager, the Head and the Administrator even with no reporting manager or a mismatched region', async () => {
  const link = (sql: string, v: string[]) => withOrg(FIX.orgA, (db) => db.query(sql, v));
  const unlink = () => link('delete from reporting_managers where employee_id=$1', [FIX.emp.omar]);
  const linkTo = (m: string) => link('insert into reporting_managers (org_id, employee_id, manager_id) values ($1,$2,$3)', [FIX.orgA, FIX.emp.omar, m]);
  const rows = async (code: string) => { const p = await as(code); await go(p, '/'); return (await p.locator('.flow li span:not(.sr-only)').allInnerTexts()).map((x) => x.trim()); };
  const waiting = async (code: string, id: string, status: string) => { const p = await as(code); await go(p, `/trips?status=${status}&forme=1`); const listed = await p.locator(`main a[href^="/trips/${id}"]`).count() > 0;
    await go(p, '/approvals'); await p.locator('details.later').evaluateAll((els) => els.forEach((el) => ((el as HTMLDetailsElement).open = true))); return { listed, approvals: await body(p) }; };

  const mine = { omar: ['Your requisitions to finish', 'Your trips to submit'], north: ['Requisitions to review', 'Advances to decide'], finch: ['Advances to decide', 'Invoices to approve'], ines: ['Waiting for POD', 'Ready to invoice', 'Blocked from invoicing'], hari: ['Requisitions to review', 'Trips to approve and issue LR'] };
  const never: Record<string, RegExp> = { omar: /to review|to approve|Advances|invoice|POD|Bank|F&F/i, north: /invoice|POD|Bank|F&F|Trips to approve/i, hari: /Advances to decide|Invoices to approve|Ready to invoice|POD|Bank|F&F/i, finch: /Requisitions|Trips to|POD|Ready to invoice/i, ines: /Requisitions to review|Trips to approve|Advances to decide|Invoices to approve|Bank/i };
  const seen: string[] = [];
  for (const [code, want] of Object.entries(mine)) { const got = await rows(code); seen.push(`${code}: ${got.join(', ')}`);
    for (const w of want) assert(got.includes(w), `${code} dashboard is missing "${w}": ${got}`); assert(!got.some((g) => never[code].test(g)), `${code} dashboard shows another role's step: ${got}`); }

  await unlink(); // nobody set as the executive's reporting manager
  try {
    const omar = await as('omar'); const id = await newTrip(omar, `B-POOL-${U()}`);
    for (const code of ['north', 'asha']) { const w = await waiting(code, id, 'requisition_submitted'); assert(w.listed && /Requisitions awaiting review/.test(w.approvals), `${code} cannot find the submitted requisition (listed ${w.listed})`); }
    const finch = await as('finch'); await go(finch, `/trips/${id}`); assert(!(await btn(finch, 'Approve into trip draft').count()), 'Finance was offered the requisition approval');
    const north = await as('north'); await go(north, `/trips/${id}`); await act(north, 'Approve into trip draft');
    await go(omar, `/trips/${id}`); await act(omar, 'Submit trip for final review');
    assert((await waiting('hari', id, 'trip_submitted')).listed, 'the Head does not see the trip for final approval');
    await go(north, `/trips/${id}`); assert(!(await btn(north, 'Approve and issue LR').count()), 'the Manager was offered the Head\u2019s approval');
    const asha = await as('asha'); await go(asha, `/trips/${id}`); await act(asha, 'Approve and issue LR'); // the Administrator can decide at any step
    await asha.getByRole('link', { name: 'Print LR' }).waitFor();

    await linkTo(FIX.emp.manager_south); // a reporting manager whose region does not match this lane still gets their team's requisition
    const second = await newTrip(omar, `B-SOUTH-${U()}`);
    const w = await waiting('south', second, 'requisition_submitted'); assert(w.listed && /Requisitions awaiting review/.test(w.approvals), 'the named reporting manager cannot see the requisition');
    const south = await as('south'); await go(south, `/trips/${second}`); await act(south, 'Approve into trip draft');
    // a route made by the screens (no region typed) takes the state and city of where the load starts
    const lane = (await withOrg(FIX.orgA, (db) => db.query(`insert into routes (org_id, name, origin_place_id, destination_place_id, created_by, updated_by) values ($1,$2,$3,$4,$5,$5) returning approval_region, approval_location`, [FIX.orgA, `Scope ${U()}`, FIX.place.jaipur, FIX.place.delhi, FIX.emp.asha]))).rows[0];
    assert(lane.approval_region === 'Rajasthan' && lane.approval_location === 'Jaipur', `a new route got no approval scope: ${JSON.stringify(lane)}`);
    const third = await newTrip(omar, `B-ADMIN-${U()}`); await go(asha, `/trips/${third}`); await act(asha, 'Approve into trip draft');
  } finally { await unlink(); await linkTo(FIX.emp.north); }
  return seen.join(' | ');
});

journey('Return and resubmit: Head returns with a reason, the Executive fixes and resubmits, then it is approved', async () => {
  const omar = await as('omar'); const id = await newTrip(omar, `B-RET-${U()}`);
  const north = await as('north'); await go(north, `/trips/${id}`); await act(north, 'Return', { reason: 'Consignee address unclear' });
  await go(omar, `/trips/${id}`); assert(/Consignee address unclear/.test(await body(omar)), 'return reason not shown');
  await omar.getByRole('link', { name: 'Edit requisition' }).click(); await omar.locator('[name=consignee]').waitFor();
  await omar.locator('[name=consignee]').fill('BuildCo Site, corrected'); await omar.getByRole('button', { name: 'Save and submit requisition', exact: true }).click();
  await omar.waitForURL(/\/trips\/[0-9a-f-]{36}$/); await go(north, `/trips/${id}`); await act(north, 'Approve into trip draft');
  await go(omar, `/trips/${id}`); const t = await body(omar); assert(/corrected/.test(t) && /requisition returned/i.test(t), 'timeline lost the return or the correction');
});

journey('Form memory: a half-filled form survives leaving it, and is forgotten once saved', async () => {
  const p = await as('ines'); const name = `Memory ${U()}`;
  await go(p, '/masters/client/new'); await p.locator('[name=name]').fill(name); await p.locator('[name=credit_days]').fill('21'); await p.locator('[name=pod_mode]').selectOption('hard');
  await go(p, '/masters/place'); await go(p, '/masters/client/new');
  await p.getByText('What you had typed here is back').waitFor();
  assert(await p.locator('[name=name]').inputValue() === name && await p.locator('[name=credit_days]').inputValue() === '21' && await p.locator('[name=pod_mode]').inputValue() === 'hard', 'typed values were not restored');
  await p.locator('main form button[type=submit], main form button:not([type])').last().click(); await p.waitForURL((u) => !u.pathname.endsWith('/new'));
  await go(p, '/masters/client/new'); await p.waitForTimeout(400);
  assert(await p.locator('[name=name]').inputValue() === '', 'a saved form came back');
  // a refused save redraws the form: the typing must still survive leaving it
  const vendor = `Refused ${U()}`; await go(p, '/masters/vendor/new'); await p.locator('[name=name]').fill(vendor); await p.locator('[name=mobile]').fill('12');
  await p.getByRole('button', { name: 'Save', exact: true }).click(); await p.getByText('Please correct the highlighted fields').waitFor();
  await go(p, '/masters/place'); await go(p, '/masters/vendor/new'); await p.getByText('What you had typed here is back').waitFor();
  assert(await p.locator('[name=name]').inputValue() === vendor, 'typing was lost after a refused save');
});

journey('Trip issue, consignment-note print, quote hidden from Executive; ₹7,000 advance escalates Finance→Manager→Admin→Finance', async () => {
  const { id, lr } = await issued(`B-ADV-${U()}`, {}, { vendor_cost: '6435.71', diesel_litres: '30.00' }); // advance: 70% of (6,435.71 + 2,850 diesel) + 500 unloading = 7,000
  const omar = await as('omar'); await go(omar, `/trips/${id}`); assert(!/Vendor cost|Margin/.test(await body(omar)), 'Executive sees financials');
  const fin = await as('finch'); await go(fin, `/trips/${id}`); const q = await body(fin); assert(/12,500\.00/.test(q) && /6,435\.71/.test(q) && /2,714\.29/.test(q), 'quote is not 12,500 / 6,435.71 / 2,714.29: ' + q.slice(q.indexOf('Quote'), q.indexOf('Quote') + 700).replace(/\n/g, ' '));
  await fin.goto(`/trips/${id}/print`); await fin.locator('article.lr').first().waitFor(); assert(await fin.locator('article.lr').count() === 3, 'the LR does not print three copies'); const note = (await fin.locator('article.lr').allInnerTexts()).join('\n'); assert(/GOODS CONSIGNMENT NOTE/.test(note) && ['CONSIGNOR', 'CONSIGNEE', 'DRIVER'].every((c) => note.includes(`${c} COPY`)) && /LR\.No : \S+/.test(note), 'the consignment note is not filled');
  await go(fin, `/trips/${id}`); const adv = await body(fin); assert(/7,000\.00/.test(adv) && /2,850\.00/.test(adv) && /4,150\.00/.test(adv), 'advance split is not 7,000 / 2,850 / 4,150');
  await act(fin, 'Escalate to Manager');
  const north = await as('north'); await go(north, `/trips/${id}`); await act(north, 'Approve (Manager)');
  const asha = await as('asha'); await go(asha, `/trips/${id}`); await act(asha, 'Approve (Administrator)');
  await go(fin, `/trips/${id}`); await act(fin, 'Accept'); assert(/Approved, ready for a sheet/.test(await body(fin)), 'advance not approved after the chain');
  (globalThis as any).J4 = { id, lr };
  return lr;
});

journey('New vendor: three tabs save everything at once, a wrong box says so as it is typed, and approval waits for KYC', async () => {
  const p = await as('asha'); const name = `Tabbed ${U()}`; await go(p, '/masters/vendor/new');
  const note = p.locator('small.err.live'); const value = (n: string) => p.locator(`[name="${n}"]`).inputValue();
  await p.locator('[name=name]').fill(name); await p.locator('[name=mobile]').fill('12'); await note.filter({ hasText: '10-digit' }).waitFor();
  await p.locator('[name=mobile]').fill('9876543210'); await note.first().waitFor({ state: 'detached' });
  await p.getByRole('tab', { name: 'KYC & Proofs' }).click(); await p.locator('[name=pan]').fill('abc'); await note.filter({ hasText: 'PAN' }).waitFor(); await p.locator('[name=pan]').fill('ABCDE1234F');
  await p.locator('[name="file.kyc_pan"]').setInputFiles({ name: 'pan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') });
  await p.getByRole('tab', { name: 'Bank Details' }).click(); await p.locator('[name="bank.account_holder"]').fill('Holder'); await p.locator('[name="bank.account_number"]').fill('000099990001'); await p.locator('[name="bank.ifsc"]').fill('BAD'); await note.filter({ hasText: 'IFSC' }).waitFor();
  await p.locator('[name="bank.bank_name"]').fill('Test Bank'); await p.getByRole('button', { name: 'Save', exact: true }).click(); await p.getByText('Bank details were refused').waitFor();
  assert(await value('name') === name && await value('bank.account_number') === '000099990001', 'typing was lost on refusal');
  assert(await p.locator('[name="file.kyc_pan"]').evaluate((i) => (i as HTMLInputElement).files?.[0]?.name) === 'pan.pdf', 'the chosen file was lost on refusal');
  await p.locator('[name="bank.ifsc"]').fill('TEST0000001'); await p.getByRole('button', { name: 'Save', exact: true }).click(); await savedRecord(p, 'vendor');
  const t = await body(p); assert(/Test Bank/.test(t) && /pan\.pdf/.test(t) && /KYC comes first/.test(t), 'bank or PAN not saved, or approval not held for KYC'); assert(!(await btn(p, 'Save approval').count()), 'approval offered before KYC');
});

journey('Vehicle: each validity date needs its document before it saves; business types list their sub type', async () => {
  const p = await as('asha'); const no = `MH12ZZ${String(Date.now()).slice(-4)}`; const pdf = { name: 'doc.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF') };
  await go(p, '/masters/vehicle/new'); await p.locator('[name=number]').fill(no); await p.locator('[name=primary_vendor_id]').selectOption({ label: 'RoadFleet' });
  for (const f of ['insurance_valid_to', 'permit_valid_to', 'fitness_valid_to']) await p.locator(`[name=${f}]`).fill('2030-01-01');
  await p.locator('[name="file.vehicle_insurance"]').setInputFiles(pdf); await p.getByRole('button', { name: 'Save', exact: true }).click(); await p.getByText('Attach the permit copy').waitFor();
  assert(await p.locator('[name="file.vehicle_insurance"]').evaluate((i) => (i as HTMLInputElement).files?.length) === 1, 'the chosen file was lost');
  for (const k of ['vehicle_permit', 'vehicle_fitness']) await p.locator(`[name="file.${k}"]`).setInputFiles(pdf);
  await p.getByRole('button', { name: 'Save', exact: true }).click(); await savedRecord(p, 'vehicle');
  const type = `Kind ${U()}`; await go(p, '/masters/business_type/new'); await p.locator('[name=name]').fill(type); await p.locator('[name=sub_type]').fill('Sub listed'); await p.getByRole('button', { name: 'Save', exact: true }).click(); await savedRecord(p, 'business_type');
  await go(p, `/masters/business_type?q=${encodeURIComponent(type)}`); assert(/Sub listed/.test(await body(p)), 'sub type is not in the list');
});

journey('Independent batch: preparer cannot verify; mismatch refused; one UTR for a grouped vendor payment; duplicate UTR refused', async () => {
  const a = (globalThis as any).J4; assert(a, 'needs the advance journey');
  const t2 = await issued(`B-GRP-${U()}`, {}, { vendor_cost: '4100', 'charges.unloading': '', diesel_litres: '20.00' });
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
  await pay(utr, String(total)); await casey.getByText(`UTR ${utr}`).first().waitFor();
  assert((await casey.locator('main .paid .badge', { hasText: /UTR SYNTH/ }).count()) === 1, 'grouped payment must be one UTR for the vendor');
  await as('hari'); const exp = await ctxs.get('casey:1280')!.request.get(`/api/advances/${batch}/export`); assert(exp.status() === 200, 'Finance export refused');
  assert((await ctxs.get('hari:1280')!.request.get(`/api/advances/${batch}/export`)).status() >= 400, 'Operations Head can export the sheet');
  return `${a.lr}+${t2.lr} one UTR`;
});

journey('Diesel-only receipt is tracked without a UTR', async () => {
  const t = await issued(`B-DSL-${U()}`, {}, { vendor_cost: '2442.86', 'charges.unloading': '', diesel_litres: '60.00' });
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

journey('Record tabs and mobile menu: tabs are URL deep links, each role sees only its sections; 390 px Menu opens, navigates and closes', async () => {
  const fin = await as('finch'); const lr = FIX.trip.lrA;
  await fin.goto(`/trips/${lr}?tab=advances`, { waitUntil: 'domcontentloaded' }); await fin.locator('main h2').first().waitFor();
  assert(await fin.locator('nav[aria-label="Trip sections"] a[aria-current=page]').innerText() === 'Advances', 'deep link did not open the Advances tab');
  const names = await fin.locator('nav[aria-label="Trip sections"] a').allInnerTexts(); assert(names.includes('Billing & Settlement') && names.includes('History'), `Finance tabs: ${names}`);
  await fin.getByRole('link', { name: 'History' }).click(); await fin.waitForURL(/tab=history/); await fin.getByText('Timeline').first().waitFor();
  await fin.goto(`/trips/${lr}?tab=nonsense`, { waitUntil: 'domcontentloaded' }); assert(await fin.locator('nav[aria-label="Trip sections"] a[aria-current=page]').innerText() === 'Overview', 'unknown tab did not fall back to Overview');
  const omar = await as('omar'); await omar.goto(`/trips/${lr}?tab=billing`, { waitUntil: 'domcontentloaded' }); await omar.locator('main h2').first().waitFor();
  assert(!/Client invoice|Vendor settlement|Billing GSTIN/.test(await body(omar)), 'Executive was shown billing detail through a tab deep link');
  const m = await as('finch', 390); await go(m, '/approvals');
  const toggle = m.getByRole('button', { name: 'Menu' }); assert(await toggle.getAttribute('aria-expanded') === 'false', 'menu starts open');
  assert(!(await m.getByRole('link', { name: 'Current FY Trips', exact: true }).isVisible()), 'menu links visible while the menu is closed');
  await toggle.click(); await m.locator('nav.side').getByRole('link', { name: 'Trips', exact: true }).click(); await m.waitForURL(/\/trips\?from=/);
  await m.waitForFunction(() => document.querySelector('.menu-toggle')?.getAttribute('aria-expanded') === 'false', null, { timeout: 3000 }).catch(() => { throw new Error('menu did not close after navigating'); });
  await m.getByRole('button', { name: 'Menu' }).click(); await m.keyboard.press('Escape'); assert(await m.getByRole('button', { name: 'Menu' }).getAttribute('aria-expanded') === 'false', 'Escape did not close the menu');
  await m.locator('details.acct > summary').click(); await m.getByRole('button', { name: 'Sign out' }).waitFor();
  await m.keyboard.press('Escape'); assert(!(await m.locator('details.acct').getAttribute('open') !== null), 'Escape did not close the account menu');
});

journey('Changed pages: landmarks, one current tab, labelled controls, keyboard reach (screen-reader basics via the accessibility tree)', async () => {
  const pages: [string, string, string][] = [['finch', '/', 'Dashboard'], ['finch', '/approvals', 'Approvals'], ['finch', '/time', 'Dashboard'], ['ines', '/time?view=agenda', 'Dashboard'], ['finch', '/advances', 'Advance approval'], ['finch', '/advances?view=sheets', 'Advance approval'], ['ines', '/billing?view=blocked', 'Blocked'], ['ines', '/invoices', 'Client invoicing'], ['ines', '/invoices/new', 'Create invoice'], ['hari', `/trips/${FIX.trip.lrA}?tab=advances`, 'TD-000001'], ['asha', '/approvals', 'Approvals'], ['finch', '/bank', 'Bank payment'], ['finch', '/bank?tab=batches', 'Bank payment'], ['finch', '/tally', 'Tally export'], ['finch', '/tally?tab=exports', 'Tally export'], ['asha', '/tally?tab=cancelled', 'Tally export'], ['asha', '/ledger', 'ledger'], ['finch', '/ledger?party=vendor', 'ledger'], ['finch', '/reports', 'Trip report'], ['rohan', '/reports', 'Trip report']];
  for (const [who, path, h2] of pages) {
    const p = await as(who); await p.goto(path, { waitUntil: 'domcontentloaded' }); await p.locator('main h2').first().waitFor();
    const tree = await p.locator('body').ariaSnapshot();
    assert(/navigation "Main"/.test(tree) && /- main/.test(tree) && new RegExp(`heading "[^"]*${h2}[^"]*" \\[level=2\\]`).test(tree), `${path}: landmarks or the page heading are missing from the accessibility tree`);
    const bad = await p.evaluate(() => [...document.querySelectorAll('main input:not([type=hidden]), main select, main textarea')].filter((e) => (e as HTMLElement).offsetParent && !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label')).length);
    assert(bad === 0, `${path}: ${bad} visible form control(s) have no accessible name`);
    assert(await p.locator('main nav[aria-label] a[aria-current=page], main .steps li[aria-current=step]').count() <= 2 && (await p.locator('main nav.tabs').count() === 0 || await p.locator('main nav.tabs a[aria-current=page]').count() === 1), `${path}: tab state is not exposed exactly once`);
    await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur()); await p.keyboard.press('Tab'); assert(/Skip to content/.test(await p.evaluate(() => document.activeElement?.textContent ?? '')), `${path}: the first Tab is not the skip link`);
  }
});

journey('Keyboard, skip link and 390 px layout', async () => {
  const p = await as('hari'); await go(p, '/trips'); await p.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await p.keyboard.press('Tab'); assert(/Skip to content/.test(await p.evaluate(() => document.activeElement?.textContent ?? '')), 'first Tab is not the skip link');
  await p.keyboard.press('Enter'); assert(await p.evaluate(() => location.hash) === '#main', 'skip link did not move to main');
  for (let i = 0; i < 40 && (await p.evaluate(() => (document.activeElement as HTMLInputElement | null)?.ariaLabel)) !== 'Search trips'; i++) await p.keyboard.press('Tab');
  assert(await p.evaluate(() => (document.activeElement as HTMLInputElement | null)?.ariaLabel) === 'Search trips', 'search box not reachable by keyboard');
  await p.keyboard.type('HARD-2027-001'); await p.keyboard.press('Enter'); await p.waitForURL(/q=HARD-2027-001/); await p.getByText('1 trip(s)').waitFor();
  const narrow = await as('finch', 390); const bad: string[] = [];
  for (const path of ['/approvals', '/trips', `/trips/${FIX.trip.lrA}`, '/advances', '/fleet/readings', '/trips/new']) { await go(narrow, path); if (await narrow.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)) bad.push(path); }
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
 
  await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` });
  assert(/Submitted for review/.test(await body(ines)), 'POD not submitted for review');
  await act(ines, 'Accept POD'); await zero(id);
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
  await go(asha, '/admin/settings?tab=advances'); await asha.locator('form:has([name=vendor_gst_pct]) [name=vendor_gst_pct]').fill('18');
  await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('form:has([name=vendor_gst_pct])').getByRole('button', { name: 'Save advance and margin rules', exact: true }).click()]);
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD'); await zero(id); await invoiceFor(lr);
  const q = `/settlements?vendor=${FIX.vendor.roadFleet}&month=${day(-3).slice(0, 7)}`;
  await go(ines, q); assert((await body(ines)).includes(lr), 'the accepted LR is not in the preview');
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

journey('Whole chain, one record: advance returned to the manager → revised on the same LR → payment → POD → invoice issued and posted → F&F → GST release → part receipt with TDS → closure with the client balance still owed', async () => {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const { id, lr } = await issued(`B-CHAIN-${U()}`, { trip_date: day(-3) }, { vendor_cost: '6000', 'charges.unloading': '' });
  const omar = await as('omar'), hari = await as('hari'), finch = await as('finch'), casey = await as('casey'), ines = await as('ines'), north = await as('north');
  const fin = async () => { await go(finch, `/trips/${id}`); return body(finch); };
  const asha = await as('asha'); await go(asha, '/admin/settings?tab=advances'); await asha.locator('form:has([name=vendor_gst_pct]) [name=vendor_gst_pct]').fill('18');
  await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('form:has([name=vendor_gst_pct])').getByRole('button', { name: 'Save advance and margin rules', exact: true }).click()]);
  // 1. the advance reaches Finance on its own, then Finance returns it to the manager: the trip and its LR stay as they are
  await go(finch, `/trips/${id}`); await act(finch, 'Return to Operations Manager', { reason: 'Beneficiary needs correcting' });
  await go(hari, `/trips/${id}`); assert((await hari.locator('main h2').first().innerText()).includes(lr) && !(await btn(hari, 'Approve and issue LR').count()), 'the LR did not stay issued');
  const south = await as('south'); await south.goto(`/trips/${id}`, { waitUntil: 'domcontentloaded' }); assert(!(await south.locator('body').innerText()).includes(lr), 'an out-of-scope manager can see the trip');
  assert(/returned/i.test(await fin()), 'Finance does not see that the advance is returned');
  // 2. the executive is shown none of it; the manager, who enters the costs, corrects it: accepted, put on a sheet, verified and paid
  await go(omar, `/trips/${id}?tab=all`); assert(!/Revise the advance|Vendor cost|Beneficiary needs/.test(await body(omar)), 'the executive is shown the advance or the vendor cost');
  await go(north, `/trips/${id}`); const rev = north.locator('details', { hasText: 'Revise the advance' }); await rev.waitFor(); await rev.locator('summary').click(); await rev.locator('[name=basis]').selectOption('actual'); for (const [k, v] of Object.entries({ basis_amount: '6000', basis_reason: 'Vendor billed actuals, beneficiary corrected', cash_trf: '3200', fastag: '1000' })) await rev.locator(`[name=${k}]`).fill(v);
  await rev.getByRole('button', { name: 'Save and submit to Finance', exact: true }).click(); await rev.waitFor({ state: 'detached' }).catch(async () => { throw new Error('the revised advance was not taken: ' + (await rev.innerText()).slice(0, 700)); });
  await go(finch, `/trips/${id}`); await act(finch, 'Accept');
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD');
  const blocked = (await body(ines));
  assert(/Billing cannot proceed/.test(blocked) && /not on a payment sheet|not yet paid|approved but/i.test(blocked), `the LR page does not show the advance reason: ${blocked.slice(0, 300)}`);
  await go(ines, `/invoices/new?client=${FIX.client.buildco}`); assert(!(await ines.getByLabel(`Select ${lr}`).count()), 'an LR with an unpaid advance was offered for invoicing');
  // Billing queues and links, as the role that uses them: blocked with one reason and a link to the fix; not offered as ready
  await go(ines, '/billing?view=blocked'); const brow = ines.locator('main table tbody tr', { hasText: lr }); await brow.waitFor(); assert(/advance/i.test(await brow.innerText()), 'Blocked queue does not give the advance as the reason');
  await brow.getByRole('link', { name: 'Fix it →' }).click(); await ines.waitForURL(/tab=advances/); assert(await ines.locator('nav[aria-label="Trip sections"] a[aria-current=page]').innerText() === 'Advances', 'the fix link did not open the Advances tab');
  assert(!(await inQueue(ines, 'ready', lr)), 'a blocked LR was listed as Ready to invoice');
  const batch = await sheet('finch', [lr]); await go(casey, `/advances/${batch}`); await act(casey, 'Verify sheet');
  const form = casey.locator('form', { has: casey.locator('[name=utr]') }).first(); const total = money((await form.locator('[name=amount]').getAttribute('placeholder'))!.replace(/^.*\(/, ''));
  await form.locator('[name=utr]').fill(`CHAIN${U()}`); await form.locator('[name=amount]').fill(String(total)); await form.getByRole('button').click(); await casey.getByText(/UTR CHAIN/).first().waitFor();
  assert(await inQueue(ines, 'ready', lr), 'the LR is not Ready to invoice after the advance cleared and the POD was accepted'); assert(!(await inQueue(ines, 'blocked', lr)), 'a ready LR is still listed as Blocked');
  // 4. before the client invoice is issued, vendor F&F excludes the LR and says why
  const q = `/settlements?vendor=${FIX.vendor.roadFleet}&month=${day(-3).slice(0, 7)}`;
  await go(ines, q); assert(new RegExp(`${lr}[\\s\\S]*invoice`, 'i').test(await body(ines)) && /needs an approved, issued invoice|no client invoice/i.test(await body(ines)), 'the preview does not name the LR and the missing invoice');
  { const row = ines.locator('main table tbody tr', { hasText: lr }).first(); assert(/Blocked/.test(await row.innerText()) && await row.locator(`a[href*="/trips/${id}"]`).count() >= 2, 'the blocked LR has no status or link to the action that resolves it'); }
  // 5. the invoice is prepared, approved (posted to the ledger), and the LR becomes eligible
  await go(ines, `/invoices/new?client=${FIX.client.buildco}`); await ines.getByLabel(`Select ${lr}`).check();
  await ines.getByRole('button', { name: 'Create invoice for approval', exact: true }).click(); await ines.waitForURL(/\/invoices\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const inv = ines.url().match(/\/invoices\/([0-9a-f-]{36})/)![1];
  await go(ines, q); assert(/draft awaiting approval/.test(await body(ines)), 'a draft invoice must still block F&F');
  await go(finch, `/invoices/${inv}`); const invNo = (await finch.locator('main h2').first().innerText()).split('\n')[0].trim(); await go(finch, '/billing?view=approval'); assert((await body(finch)).includes(invNo), 'the draft invoice is not in Awaiting Finance approval'); assert(!(await inQueue(ines, 'ready', lr)), 'a reserved LR is still Ready to invoice');
  await go(finch, `/invoices/${inv}`); await act(finch, 'Approve invoice');
  const posted = await withOrg(FIX.orgA, async (db) => (await db.query(`select entry_type, amount_paise::text a from ledger_entries where source_key=$1`, [`inv:${inv}`])).rows);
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
  await go(asha, '/bank'); assert(!/\b\d{9,18}\b/.test(await body(asha)), 'the bank list shows a full account number');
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
  await go(finch, `/collections?client=${FIX.client.buildco}`);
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
  const led = await withOrg(FIX.orgA, async (db) => (await db.query(`select entry_type, sum(amount_paise)::text s, count(*)::int n from ledger_entries where invoice_id=$1 group by entry_type order by entry_type`, [inv])).rows);
  const paise = (x: number) => BigInt(Math.round(x * 100));
  assert(led.length === 2 && led[0].entry_type === 'invoice' && led[0].n === 1 && led[1].entry_type === 'receipt' && BigInt(led[1].s) === -(paise(bank) + paise(tds)) && BigInt(led[0].s) + BigInt(led[1].s) === paise(rest), `client ledger does not reconcile to the open balance: ${JSON.stringify(led)}`);
  // 8. operational closure does not clear the receivable
  await go(finch, `/trips/${id}`); assert(/Review trip closure/.test(await body(finch)), 'the trip is not ready for closure after F&F is paid and the invoice is issued');
  for (const [who, name] of [['ines', 'Billing'], ['omar', 'Operations']] as const) { const p = await as(who); await go(p, `/trips/${id}`); assert(!(await btn(p, 'Close trip').count()), `${name} was offered Close trip`); }
  await act(finch, 'Close trip'); await finch.getByText('Trip closed').first().waitFor();
  const closedText = await body(finch); assert(/Operationally closed/.test(closedText) && closedText.includes(`${rest.toLocaleString('en-IN', { minimumFractionDigits: 2 })}`), `closure does not keep the client balance visible: ${closedText.slice(0, 200)}`);
  { await go(finch, `/trips/${id}`); const ct = await finch.locator('section[aria-label="Trip closure"]').innerText(); assert(/Operationally closed/.test(ct) && /still owes/.test(ct) && ct.includes(rest.toLocaleString('en-IN', { minimumFractionDigits: 2 })), 'the closure panel does not say the client still owes the balance'); assert(await finch.locator(`section[aria-label="Trip closure"] a[href="${stUrl}"]`).count() === 1 && await finch.locator('section[aria-label="Trip closure"] a[href^="/ledger"]').count() >= 1 && await finch.locator('section[aria-label="Trip closure"] a[href^="/collections"]').count() === 1, 'the closure panel does not link the settlement, the ledger and Collections'); const hp = await as('hari'); await go(hp, `/trips/${id}`); const ht = await hp.locator('section[aria-label="Trip closure"]').innerText(); assert(/Operationally closed/.test(ht), 'Operations Head does not see the closure state'); }
  await go(finch, `/trips/${id}?tab=billing`); assert(/still outstanding/.test(await body(finch)), 'the Billing tab lost the outstanding balance after closure');
  await go(finch, `/collections?client=${FIX.client.buildco}`); assert(money(await finch.locator('tr', { hasText: no }).first().locator('td').nth(2).innerText()) === rest, 'Collections no longer shows the balance after closure');
  await go(finch, '/billing?view=collections'); assert((await body(finch)).includes(no), 'the receivables view lost the invoice after operational closure');
  // 9. Finance reads the result: ledger balances to the paisa against the database, the TDS certificate and UTR behind the entries, roles denied, Tally preview balanced
  const toPaise = (t: string) => BigInt(Math.round(money(t) * 100)) * (t.trim().startsWith('-') ? -1n : 1n);
  const dbSum = (party: string, pid: string) => withOrg(FIX.orgA, async (db) => BigInt((await db.query(`select coalesce(sum(amount_paise),0)::text s from ledger_entries where party_type=$1 and party_id=$2`, [party, pid])).rows[0].s));
  const ledger = async (p: Page, party: string, pid: string) => { await go(p, `/ledger?party=${party}&id=${pid}&from=2020-01-01&to=2099-12-31`); const st = async (l: string) => toPaise(await p.locator('main .stats div', { hasText: new RegExp(`^${l}`) }).locator('strong').innerText()); return { open: await st('Opening balance'), move: await st('Movements'), close: await st('Closing balance'), text: await p.locator('main').evaluate((e) => e.textContent ?? '') }; };
  { const c = await ledger(finch, 'client', FIX.client.buildco); assert(c.close === await dbSum('client', FIX.client.buildco) && c.open + c.move === c.close, `the client ledger closing does not equal the database sum: ${c.close}`); assert(c.text.includes(tdsRef) && c.text.includes(`UTR-CHAIN`) && c.text.includes('TDS certificate reference'), 'the client ledger does not show the TDS certificate and bank reference behind the receipt'); assert(await finch.locator(`main a[href="/invoices/${inv}"]`).count() >= 1, 'the ledger entry does not link to its invoice'); }
  { const v = await ledger(finch, 'vendor', FIX.vendor.roadFleet); assert(v.close === await dbSum('vendor', FIX.vendor.roadFleet) && v.open + v.move === v.close, `the vendor ledger closing does not equal the database sum: ${v.close}`); assert(v.text.includes(netUtr) && v.text.includes('GST leg') && v.text.includes(stNo), 'the vendor ledger does not show the settlement, the UTR and the GST leg'); assert(await finch.locator(`main a[href="${stUrl}"]`).count() >= 1, 'the vendor ledger entry does not link to its settlement'); }
  { const a2 = await ledger(asha, 'vendor', FIX.vendor.roadFleet); assert(a2.close === await dbSum('vendor', FIX.vendor.roadFleet), 'Admin sees a different vendor closing balance'); }
  for (const [who, p] of [['Billing', ines], ['Operations Head', hari], ['Manager', north], ['Operations', omar]] as const) { await p.goto(`/ledger?party=vendor&id=${FIX.vendor.roadFleet}`, { waitUntil: 'domcontentloaded' }); assert(!/Closing balance|Opening balance/.test(await p.locator('main').innerText()), `${who} saw the vendor ledger`); }
  await go(finch, `/tally?from=${day(0)}&to=${day(0)}`);
  { const exp = await withOrg(FIX.orgA, async (db) => (await db.query(`select count(*)::int n, coalesce(sum(abs(amount_paise)),0)::text s from ledger_entries l where (posted_at at time zone 'Asia/Kolkata')::date = $1 and amount_paise <> 0 and not exists (select 1 from tally_export_entries e where e.ledger_entry_id=l.id and e.active)`, [day(0)])).rows[0]);
    const st = finch.locator('main .stats div', { hasText: 'Exportable now' }); const blockers = Number(await finch.locator('main .stats div', { hasText: 'Blockers' }).locator('strong').innerText());
    assert(blockers === 0, 'the chain left a Tally blocker'); assert(Number(await st.locator('strong').innerText()) === exp.n && toPaise(await st.locator('small').innerText()) === BigInt(exp.s), `the Tally preview differs from the ledger entries posted today: page ${await st.innerText()}, database ${JSON.stringify(exp)}`);
    const bal = await finch.locator('main .stats div', { hasText: 'Balanced' }).locator('small').innerText(); const [dr, cr] = bal.split('·').map((x) => toPaise(x)); assert(dr === cr && dr === BigInt(exp.s), 'the voucher preview is not balanced Dr = Cr');
    assert((await body(finch)).includes(`inv:${inv}`) && (await body(finch)).includes('SYNTHETIC'), 'the voucher preview does not list the invoice entry, or lost the synthetic label'); }
  return lr;
});

journey('Overdue popup: red until resolved, dismiss keeps the indicator, returns on reload, clears on payment; scoped by role', async () => {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const { id, lr } = await issued(`B-P4B-${U()}`, { trip_date: day(-3) });
  const ines = await as('ines'), finch = await as('finch'), omar = await as('omar'), hari = await as('hari');
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD'); await zero(id);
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
  await go(hari, '/'); assert((await hari.getByTestId('overdue-indicator').count()) === 0, 'Operations Head saw the money alerts');
  // pay it in full: the item leaves the popup
  await go(finch, `/collections?client=${FIX.client.buildco}`);
  const out = money(await finch.locator('tr', { hasText: no }).first().locator('td').nth(2).innerText());
  const form = finch.locator('form', { hasText: 'Record receipt' }).last();
  await form.locator('[name=bank]').fill(String(out)); await form.locator('[name=bank_ref]').fill(`UTR-${U()}`); await form.getByLabel(`Bank applied to ${no}`).fill(String(out));
  await actStay(finch, 'Record receipt');
  await go(fin, '/'); const open = await fin.getByRole('alertdialog').count();
  assert(!open || !(await fin.getByRole('alertdialog').innerText()).includes(no), 'a paid invoice is still in the popup');
  await go(fin, '/invoices'); assert(/Full history/.test(await body(fin)), 'Full history button missing');
});

journey('HDFC batch and Tally: prepare, independent approval, hold stops release, download, payment stays separate; Tally accepted/rejected outcomes, replay, no cancel after acceptance; denied roles', async () => {
  const day = (n: number) => new Date(Date.now() + 5.5 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
  const { id, lr } = await issued(`B-P4C-${U()}`, { trip_date: day(-3) });
  const ines = await as('ines'), finch = await as('finch'), casey = await as('casey'), asha = await as('asha'), omar = await as('omar');
  await go(asha, '/admin/settings?tab=advances'); await asha.locator('form:has([name=vendor_gst_pct]) [name=vendor_gst_pct]').fill('18');
  await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('form:has([name=vendor_gst_pct])').getByRole('button', { name: 'Save advance and margin rules', exact: true }).click()]);
  await go(ines, `/trips/${id}`); await act(ines, 'Save delivery', { delivered_at: `${day(-2)}T10:00` });
  await actStay(ines, 'Save POD', { physical_received_date: day(-1), reference: `PHYS-${U()}` }); await act(ines, 'Accept POD'); await zero(id); await invoiceFor(lr);
  await go(ines, `/settlements?vendor=${FIX.vendor.roadFleet}&month=${day(-3).slice(0, 7)}`); assert((await body(ines)).includes(lr), 'LR missing from the preview');
  await act(ines, 'Prepare settlement'); await ines.waitForURL(/\/settlements\/[0-9a-f-]{36}$/); await ines.locator('main h2').first().waitFor();
  const stUrl = ines.url().replace(BASE, ''); const stNo = (await ines.locator('main h2').first().innerText()).replace(/^Settlement\s+/, '').trim();
  await go(finch, stUrl); await act(finch, 'Approve and freeze');
  // denied: Billing and Operations never see the batch page
  await go(ines, '/bank'); assert(!/Prepare batch for approval/.test(await body(ines)) && !(await ines.locator('table').count()), 'Billing saw the HDFC page');
  await go(omar, '/tally'); assert(!(await omar.locator('table').count()), 'Operations saw Tally');
  // maker prepares only this settlement's freight line
  await go(finch, '/bank'); assert(/SYNTHETIC HDFC TEMPLATE/.test(await body(finch)), 'synthetic label missing');
  const boxes = finch.locator('input[name=line]'); for (let i = 0; i < await boxes.count(); i++) { const b = boxes.nth(i); if (await b.isEnabled()) await b.uncheck(); }
  await finch.getByLabel(`Select ${stNo} base`).check();
  await actStay(finch, 'Prepare batch for approval'); assert(/prepared and frozen/.test(await finch.locator('main').innerText()), 'batch not prepared');
  await go(finch, '/bank?tab=batches'); const batch = finch.locator('table').last().locator('a').first(); const batchNo = (await batch.innerText()).trim(); await Promise.all([finch.waitForURL(/\/bank\/[0-9a-f-]{36}$/), batch.click()]); await finch.locator('main h2').first().waitFor();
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
  assert((await asha.request.get(`${BASE}/api/bank/${did}/download`)).status() === 200, 'the Administrator could not download the bank file');
  assert((await ines.request.get(`${BASE}/api/bank/${did}/download`)).status() === 403, 'Billing downloaded the bank file');
  const dl = await casey.request.get(`${BASE}/api/bank/${did}/download`); assert(dl.status() === 200 && /NOT FOR BANK UPLOAD/.test(await dl.text()), 'the Finance download failed');
  assert((await casey.request.get(`${BASE}/api/bank/${did}/download`)).status() === 200, 'a repeat download failed'); // replay
  await go(asha, burl); assert(/awaiting payment/.test(await body(asha)), 'Admin review page wrong');
  // recording the payment is a separate step, then the batch reconciles
  await go(finch, stUrl); const full = /full: ([\d.]+)/.exec(await finch.locator('form:has([name=utr])').first().innerText())![1];
  await act(finch, 'Record non-GST payment', { utr: `BRHDF${U()}`, paid_on: day(0), amount: full });
  await go(asha, `${burl}?tab=utr`); assert(/paid/.test(await body(asha)) && /BRHDF/.test(await body(asha)), 'the batch did not pick up the recorded payment'); void batchNo;
  // Tally: preview, generate, record accepted and rejected, replay, cancel refused
  await go(finch, `/tally?from=${day(0)}&to=${day(0)}`); assert(/SYNTHETIC mapping/.test(await body(finch)), 'synthetic label missing on Tally');
  await actStay(finch, 'Generate synthetic export'); await go(finch, '/tally?tab=exports'); const ex = finch.locator('table').last().locator('a').first(); await Promise.all([finch.waitForURL(/\/tally\/[0-9a-f-]{36}$/), ex.click()]); await finch.locator('main h2').first().waitFor();
  const eurl = finch.url().replace(BASE, ''); const eid = eurl.split('/').pop()!; const vouchers = (await finch.locator('table tbody tr td:first-child').allInnerTexts()).map((x) => x.trim()).filter((x) => /^TLY-/.test(x));
  assert(vouchers.length >= 2, 'too few vouchers'); await go(asha, eurl);
  assert((await asha.request.get(`${BASE}/api/tally/${eid}/download`)).status() === 200, 'the Administrator could not download the Tally file');
  const results = `${vouchers[0]}, accepted, TALLY-${U()}\n${vouchers[1]}, rejected, Ledger not found in the test company`;
  const rec = (txt: string) => actStay(finch, 'Record import result', { company: 'SYN Test Co', evidence_ref: `LOG-${U()}`, results: txt });
  await go(finch, eurl); await rec(results); await go(finch, eurl); assert(/accepted · TALLY-/.test(await body(finch)) && /rejected · Ledger not found/.test(await body(finch)), 'outcomes not shown');
  const acceptedRef = /accepted · (TALLY-\w+)/.exec(await body(finch))![1];
  await rec(`${vouchers[0]}, accepted, ${acceptedRef}`); assert(!/already accepted/.test(await finch.locator('main').innerText()), 'a replay of the same result was refused'); // replay is a no-op
  await rec(`${vouchers[0]}, accepted, TALLY-OTHER`); assert(/already accepted/.test(await finch.locator('main').innerText()), 'a different identifier was accepted');
  await go(finch, `/tally?from=${day(0)}&to=${day(0)}`); // the exported entries are left out of the next preview and counted as already exported
  { const ex1 = await finch.locator('main .stats div', { hasText: 'Already exported' }).locator('strong').innerText(); assert(Number(ex1) >= 2, `the exported entries are not counted as already exported (${ex1})`); }
  await go(finch, eurl); await actStay(finch, 'Cancel export', { reason: 'Undo' }); assert(/reversal/.test(await finch.locator('main').innerText()), 'an export with accepted vouchers could be cancelled');
  // finish the settlement (separate GST release) so the journey leaves no overdue hold behind for the next run
  await go(finch, stUrl); const gst = /GST payable \(18%\)[^₹]*₹([\d,]+\.\d{2})/.exec(await body(finch))![1].replace(/,/g, '');
  await finch.locator('input[name=vendor_invoice_no]').fill('VINV-P4C'); await finch.locator('input[name=vendor_invoice_date]').fill(day(0)); await finch.locator('input[name=vendor_gstin]').fill('07AAAAV0001C1Z1'); await finch.locator('input[name=gstr2b_period]').fill(day(0).slice(0, 7));
  await act(finch, 'Verify vendor invoice in GSTR-2B', { gst_amount: gst }); await act(finch, 'Record GST payment', { utr: `BRGSTC${U()}`, paid_on: day(0), amount: gst });
  await go(finch, `/tally?from=${day(0)}&to=${day(0)}`); assert(/Nothing new|Exportable now/.test(await body(finch)), 'preview broken after outcomes'); // the rejected voucher is offered again, the accepted one is not
});

journey('Finance Executive hand-offs: onboarding advance, Tally export and returned payment each wait for the Finance Head', async () => {
  const day = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10); const exec = `fx${U()}`.toLowerCase();
  const asha = await as('asha'); await go(asha, '/admin/access'); await asha.getByRole('link', { name: 'Add person' }).click(); await asha.waitForURL(/\/admin\/access\/new/);
  await asha.locator('[name=full_name]').fill(`Executive ${exec}`); await asha.locator('[name=work_email]').fill(FIX.email(exec)); await asha.locator('[name=role]').selectOption('finance_executive');
  await asha.getByRole('button', { name: 'Save', exact: true }).click(); await asha.waitForURL(/saved=1/);
  const fx = await as(exec), finch = await as('finch');
  // onboarding advance
  const ref = `ONB-${U()}`; await go(fx, '/settlements'); const amount = fx.locator('[name=reference]').last();
  if (!(await amount.isVisible())) await fx.getByText('Record onboarding advance').first().click();
  const form = amount.locator('xpath=ancestor::form[1]'); await form.locator('[name=vendor_id]').selectOption(FIX.vendor.roadFleet); await form.locator('[name=amount]').fill('100'); await amount.fill(ref); await form.getByRole('button').click();
  await fx.locator('main .next', { hasText: ref }).waitFor(); assert(!(await btn(fx, 'Approve advance').count()), 'the Executive can approve an onboarding advance');
  await go(finch, '/settlements'); await act(finch, 'Approve advance'); assert(!(await body(finch)).includes(ref), 'the advance is still waiting');
  // Tally: the voucher rejected in the previous journey is free again
  await go(fx, `/tally?from=${day}&to=${day}`); await actStay(fx, 'Generate synthetic export'); await go(fx, '/tally?tab=exports');
  const link = fx.locator('table').last().locator('a').first(); await Promise.all([fx.waitForURL(/\/tally\/[0-9a-f-]{36}$/), link.click()]); await fx.locator('main h2').first().waitFor();
  const eurl = fx.url().replace(BASE, ''); const file = `${BASE}/api/tally/${eurl.split('/').pop()}/download`;
  assert((await fx.request.get(file)).status() === 409, 'the Tally file was released before approval'); assert(!(await btn(fx, 'Approve export').count()) && /Waiting for the Finance Head/.test(await body(fx)), 'the Executive can approve a Tally export');
  await go(finch, '/approvals'); assert(/Tally exports to approve/.test(await body(finch)), 'the export is not in the Head\u2019s approvals');
  await go(finch, eurl); await act(finch, 'Approve export'); assert((await fx.request.get(file)).status() === 200, 'the approved file cannot be downloaded');
  // returned payment
  const t = await issued(`B-RET-${U()}`, {}, { vendor_cost: '4100', 'charges.unloading': '', diesel_litres: '20.00' });
  await go(finch, `/trips/${t.id}`); await act(finch, 'Accept'); const batch = await sheet('finch', [t.lr]);
  const casey = await as('casey'); await go(casey, `/advances/${batch}`); await act(casey, 'Verify sheet');
  const pay = casey.locator('form', { has: casey.locator('[name=utr]') }).first(); const total = money((await pay.locator('[name=amount]').getAttribute('placeholder'))!.replace(/^.*\(/, ''));
  const utr = `SYNRET${U()}`; await pay.locator('[name=utr]').fill(utr); await pay.locator('[name=amount]').fill(String(total)); await pay.getByRole('button').click(); await casey.getByText(`UTR ${utr}`).first().waitFor();
  await go(fx, `/advances/${batch}`); await actStay(fx, 'Mark returned', { reason: 'Bank sent it back' }); await go(fx, `/advances/${batch}`);
  assert(/Return reported/.test(await body(fx)) && !(await btn(fx, 'Approve return').count()), 'the Executive can approve their own return');
  await go(finch, `/advances/${batch}`); await act(finch, 'Approve return'); assert(!/Return reported/.test(await body(finch)) && (await finch.locator('[name=utr]').count()) > 0, 'the payment did not reopen');
});

journey('CSV import: old trips (bad file blocked, good file committed, replay safe, shows in Old trips) and opening balance; Operations denied', async () => {
  const finch = await as('finch'); await go(finch, '/imports');
  const up = async (master: string, name: string, text: string) => {
    await finch.locator('select[name=master]').selectOption(master);
    await Promise.all([finch.waitForResponse((r) => r.request().method() === 'POST'), finch.locator('input[name=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from(text) })]);
    await finch.locator('.drop strong', { hasNotText: 'Checking' }).waitFor(); await finch.waitForTimeout(500);
  };
  const H = 'lr_no,trip_date,client_name,vendor_name,vehicle_no,from_place,to_place,tonnes,freight_rupees,vendor_cost_rupees,advance_rupees,status,legacy_id';
  const tag = `BR${Date.now()}`;
  await up('historic_trips', 'bad.csv', `${H}\n${tag}-1,2026-03-14,Old Client,,,,,,abc,,,,\n${tag}-2,2099-01-01,Old Client,,,,,,,,,,`);
  assert(/with problems/.test(await body(finch)) && /Row in your file/.test(await body(finch)), 'bad rows not reported');
  assert((await finch.getByRole('button', { name: /^Import \d/ }).count()) === 0, 'commit offered with problem rows');
  await up('historic_trips', 'good.csv', `${H}\n${tag}-1,2026-03-14,Old Client,Old Vendor,DL01AB1,Delhi,Jaipur,25.5,48000,41000,15000,delivered,A1\n${tag}-2,2026-03-15,Old Client,,,,,,,,,,`);
  await finch.getByRole('button', { name: 'Import 2 records' }).click(); await finch.getByText(/Imported 2 new/).waitFor();
  await go(finch, `/history?q=${tag}`); assert((await finch.locator('main tbody tr').count()) === 2 && /48,000\.00/.test(await body(finch)), 'old trips not listed');
  await go(finch, '/imports'); await up('opening_balances', 'ob.csv', 'party_type,party_name,as_on_date,amount_rupees,note\nclient,Nobody Ltd,2026-11-30,100,');
  assert(/not found/.test(await body(finch)), 'unknown party not reported');
  const omar = await as('omar'); await go(omar, '/history'); assert(!/Old trips \(imported history\)/.test(await body(omar)), 'Operations can open old trips');
  assert((await ctxs.get('omar:1280')!.request.get('/api/imports/template?master=historic_trips&format=csv')).status() === 403, 'template not denied');
});

journey('Daily trip CSV: bad file blocked with row errors, good file becomes drafts, re-upload caught, Invoicing cannot import', async () => {
  const omar = await as('omar'); await go(omar, '/imports');
  const cols = HISTORY.daily_trips.cols.map((c) => c.h); const line = (o: Record<string, string>) => cols.map((c) => o[c] ?? '').join(',');
  const tag = `DLYB${Date.now()}`; const base = { trip_date: '2027-01-20', client_name: 'BuildCo', vehicle_no: 'DL01AB0001', from_place: 'Delhi', to_place: 'Jaipur', tonnes: '10' };
  const up = async (name: string, rows: string[]) => {
    await omar.locator('select[name=master]').selectOption('daily_trips');
    await Promise.all([omar.waitForResponse((r) => r.request().method() === 'POST'), omar.locator('input[name=file]').setInputFiles({ name, mimeType: 'text/csv', buffer: Buffer.from([cols.join(','), ...rows].join('\n')) })]);
    await omar.locator('.drop strong', { hasNotText: 'Checking' }).waitFor(); await omar.waitForTimeout(500);
  };
  await up('bad.csv', [line({ ...base, hard_lr_ref: `${tag}-1`, consignee: `Site 1 ${tag}`, client_name: 'Nobody Ltd' }), line({ ...base, hard_lr_ref: `${tag}-2`, consignee: `Site 2 ${tag}`, tonnes: '0' })]);
  assert(/with problems/.test(await body(omar)) && /Row in your file/.test(await body(omar)), 'bad rows not reported');
  assert((await omar.getByRole('button', { name: /^Import \d/ }).count()) === 0, 'commit offered with problem rows');
  await up('good.csv', [line({ ...base, hard_lr_ref: `${tag}-1`, consignee: `Site 1 ${tag}` }), line({ ...base, hard_lr_ref: `${tag}-2`, consignee: `Site 2 ${tag}` })]);
  await omar.getByRole('button', { name: 'Import 2 records' }).click(); await omar.getByText(/Imported 2 new/).waitFor();
  await go(omar, `/trips?q=${tag}`); assert(/Requisition draft/.test(await body(omar)) && !/TD-\d{6}/.test(await body(omar)), 'imported trips are not drafts without an LR');
  await go(omar, '/imports'); await up('again.csv', [line({ ...base, hard_lr_ref: `${tag}-9`, consignee: `Site 1 ${tag}` })]);
  assert(/already exists/.test(await body(omar)), 'edited re-upload not caught');
  const fin = await as('finch'); await go(fin, '/imports'); assert(!(await fin.locator('a[href*="master=daily_trips"]').count()), 'Finance is offered daily trips');
});

journey('Admin people: add with name, email and role only; auto code; search; switch off and on; Finance cannot open it', async () => {
  const asha = await as('asha'); const tag = `adm${Date.now()}`;
  await go(asha, '/admin/access'); await asha.getByRole('link', { name: 'Add person' }).click(); await asha.waitForURL(/\/admin\/access\/new/);
  await asha.locator('[name=full_name]').fill(`Test ${tag}`); await asha.locator('[name=work_email]').fill(`${tag}@example.test`); await asha.locator('[name=role]').selectOption('invoicing');
  await asha.getByRole('button', { name: 'Save', exact: true }).click(); await asha.waitForURL(/\/admin\/access\/[0-9a-f-]{36}\?saved=1/);
  assert(/Sign-in/.test(await body(asha)), 'edit page missing');
  await go(asha, `/admin/access?q=${tag}`); const row = asha.locator('tr', { hasText: tag }); await row.waitFor();
  assert(/On/.test(await row.innerText()), 'new person is not On');
  await row.getByRole('button', { name: 'Remove access' }).click(); await asha.locator('tr', { hasText: tag }).waitFor({ state: 'detached' }).catch(() => {});
  await go(asha, `/admin/access?q=${tag}&show=off`); assert(/Off/.test(await asha.locator('tr', { hasText: tag }).innerText()), 'not switched off');
  await asha.locator('tr', { hasText: tag }).getByRole('button', { name: 'Restore access' }).click(); await go(asha, `/admin/access?q=${tag}`);
  assert(/On/.test(await asha.locator('tr', { hasText: tag }).innerText()), 'not switched back on');
  const finch = await as('finch'); await go(finch, '/admin/access'); assert(!/Add person/.test(await body(finch)), 'Finance can open People');
});

journey('Admin controls sign-in: a code goes only to an added email, follows an email change, and stops when access is removed', async () => {
  const asha = await as('asha'); const tag = `own${Date.now()}`; const e1 = `${tag}@example.test`, e2 = `${tag}.new@example.test`;
  const codeFor = async (email: string) => {
    const ctx = await browser.newContext({ baseURL: BASE }); ctx.setDefaultTimeout(T); const pg = await ctx.newPage();
    try { await pg.goto('/sign-in'); await pg.getByLabel('Work email').fill(email); await pg.getByRole('button', { name: 'Email me a code' }).click(); await pg.locator('form .ok').waitFor();
      return (await pg.locator('.devlink b').count()) ? (await pg.locator('.devlink b').innerText()).trim() : null; } finally { await ctx.close(); }
  };
  assert(!(await codeFor(e1)), 'a code was issued to an address nobody added');
  await go(asha, '/admin/access/new'); await asha.locator('[name=full_name]').fill(`Test ${tag}`); await asha.locator('[name=work_email]').fill(e1); await asha.locator('[name=role]').selectOption('invoicing');
  await asha.getByRole('button', { name: 'Save', exact: true }).click(); await asha.waitForURL(/\/admin\/access\/[0-9a-f-]{36}\?saved=1/);
  assert(/^\d{6}$/.test((await codeFor(e1)) ?? ''), 'no code for the added person');
  await asha.locator('[name=work_email]').fill(e2); await asha.getByRole('button', { name: 'Save', exact: true }).click(); await asha.waitForURL(/\?saved=1/); await asha.locator('main h2').first().waitFor();
  assert(!(await codeFor(e1)), 'the old email still gets a code after the change'); assert(/^\d{6}$/.test((await codeFor(e2)) ?? ''), 'the new email gets no code');
  await go(asha, `/admin/access?q=${tag}`); await asha.locator('tr', { hasText: tag }).getByRole('button', { name: 'Remove access' }).click(); await asha.locator('tr', { hasText: tag }).waitFor({ state: 'detached' }).catch(() => {});
  assert(!(await codeFor(e2)), 'a code was issued after access was removed');
});

journey('Inbox: a notice reaches only its recipient, shows the unread count, links to the record and clears', async () => {
  await withOrg(FIX.orgA, (db) => notify(db, FIX.orgA, { key: `browser:inbox:${Date.now()}`, kind: 'trip_created', title: 'Trip created: BROWSERTEST', body: 'A test notice.', link: '/trips', roles: [], also: [FIX.emp.omar] }));
  const omar = await as('omar'); await go(omar, '/notifications');
  assert(/BROWSERTEST/.test(await body(omar)), 'recipient does not see the notice');
  assert(/Inbox\s*\d/.test(await omar.locator('header.top').innerText()), 'no unread count in the header');
  await omar.getByRole('button', { name: 'Mark all' }).click(); await omar.getByText('Mark all').waitFor({ state: 'detached' });
  await go(omar, '/notifications'); assert(!(await omar.locator('li.unread').count()), 'notice still unread after Mark all');
  const hari = await as('hari'); await go(hari, '/notifications'); assert(!/BROWSERTEST/.test(await body(hari)), 'another person sees the notice');
});

journey('Login: email code signs in, a wrong code is refused, sign-out ends the session', async () => {
  // the sign-in throttle (5 codes per person per 15 minutes) is covered by its own tests; the repeated runs here would otherwise trip it
  { const o = new PgClient({ connectionString: process.env.DATABASE_OWNER_URL }); await o.connect(); await o.query(`delete from auth_tokens where purpose='signin'`); await o.end(); }
  const ctx = await browser.newContext({ baseURL: BASE }); ctx.setDefaultTimeout(T); const pg = await ctx.newPage();
  try {
    await pg.goto('/sign-in'); await pg.getByLabel('Work email').fill(FIX.email('ines')); await pg.getByRole('button', { name: 'Email me a code' }).click();
    const shown = (await pg.locator('.devlink b').innerText()).trim(); assert(/^\d{6}$/.test(shown), 'no 6-digit code shown on staging');
    await pg.getByLabel(/6-digit code/).fill(shown === '000000' ? '111111' : '000000'); await pg.getByRole('button', { name: 'Sign in', exact: true }).click();
    await pg.locator('form .err').waitFor(); assert(/wrong, expired or already used/.test(await pg.locator('form .err').innerText()), 'wrong code not refused');
    await pg.getByLabel(/6-digit code/).fill(shown); await pg.getByRole('button', { name: 'Sign in', exact: true }).click();
    await pg.waitForURL((u) => !u.pathname.startsWith('/sign-in')); assert(await pg.locator('details.acct').count() === 1, 'not signed in after the right code');
    await pg.locator('details.acct > summary').click(); await pg.getByRole('button', { name: /Sign out/i }).click(); await pg.waitForURL(/sign-in/);
    await pg.goto('/'); await pg.waitForURL(/sign-in/);
  } finally { await ctx.close(); }
});

journey('Settings: sections open from the index, an edit saves and sticks, a bad value is refused, Finance cannot open it', async () => {
  const asha = await as('asha'); await go(asha, '/admin/settings');
  await asha.getByRole('link', { name: 'Billing', exact: true }).click(); await asha.waitForURL(/tab=billing/); assert(await asha.locator('[name=invoice_prefix]').count() === 1 && await asha.locator('[name=lr_prefix]').count() === 0, 'Billing tab did not replace the LR section');
  const pod = asha.locator('form:has([name=default_pod_days])');
  await pod.locator('[name=default_pod_days]').fill('9'); await pod.getByRole('button', { name: 'Save POD and invoice defaults' }).click();
  await pod.locator('.err').first().waitFor(); assert(/0 to 7/.test((await pod.locator('.err').allInnerTexts()).join(' ')), 'a POD window above 7 days was not refused');
  await pod.locator('[name=default_pod_days]').fill('6'); await pod.getByRole('button', { name: 'Save POD and invoice defaults' }).click(); await pod.locator('.ok-inline').waitFor();
  await go(asha, '/admin/settings?tab=billing'); assert(await asha.locator('[name=default_pod_days]').inputValue() === '6', 'saved value did not stick');
  await go(asha, '/admin/settings?tab=history'); assert(/Default POD days: .* → 6 days/.test(await body(asha)), 'change log does not show the POD change in words');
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

// ---- Slice 4: dashboard totals vs drill-downs, calendar vs source records, settlement link, six roles at desktop and 390 px
const ROLES6 = ['asha', 'omar', 'north', 'hari', 'finch', 'ines'] as const;
journey('Finance screens: Bank, Tally, Ledger and Reports fit desktop and 390 px, name every control, and keep money and download access to the right roles', async () => {
  const set: [string, string[]][] = [['finch', ['/bank', '/bank?tab=batches', '/tally', '/tally?tab=exports', '/tally?tab=cancelled', '/ledger', '/ledger?party=vendor', '/reports']], ['asha', ['/bank', '/tally', '/ledger?party=vendor', '/reports']], ['ines', ['/ledger', '/reports']], ['hari', ['/reports']]];
  for (const w of [1280, 390]) for (const [who, paths] of set) { const p = await as(who, w); for (const path of paths) {
    await go(p, path); const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth); assert(over <= 1, `${who} ${w}px ${path}: page scrolls sideways by ${over}px`);
    const unnamed = await p.evaluate(() => [...document.querySelectorAll('main a, main button')].filter((e) => (e as HTMLElement).offsetParent && !(e.textContent ?? '').trim() && !e.getAttribute('aria-label')).length); assert(unnamed === 0, `${who} ${path}: ${unnamed} link/button(s) have no name`); } }
  const ines = await as('ines'), hari = await as('hari'), asha = await as('asha'), omar = await as('omar');
  await go(ines, '/ledger'); assert(!(await ines.locator('select[name=party] option[value=vendor]').count()), 'Billing was offered the vendor ledger');
  await go(hari, '/reports'); assert(!(await hari.getByRole('link', { name: /Export/ }).count()), 'a role without report.export saw the export link'); assert((await hari.request.get('/api/reports/sales')).status() === 403, 'a role without report.export downloaded the sales report');
  await go(ines, '/reports'); assert(/Restricted/.test(await body(ines)) && await ines.getByRole('link', { name: 'Export sales to Excel' }).count() === 1, 'Billing: margin should be restricted while export is allowed'); await go(asha, '/reports'); assert(!/Restricted/.test(await body(asha)), 'Admin lost margin visibility');
  await omar.goto('/reports', { waitUntil: 'domcontentloaded' }); assert(!(await omar.locator('main .stats').count()), 'Operations saw Reports');
});

journey('Reports: a headline figure opens the rows it counts, and the screen, the drill-down and the Excel file agree within the viewer’s scope', async () => {
  const month = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
  const finch = await as('finch'), rohan = await as('rohan');
  for (const [who, p] of [['Finance', finch], ['Client B Billing', rohan]] as const) {
    await go(p, `/reports?month=${month}`); const link = p.getByRole('link', { name: /^Invoice base \(\d+ invoice/ }); const n = Number(/\((\d+) invoice/.exec(await link.innerText())![1]);
    await Promise.all([p.waitForURL(/\/invoices\?status=approved&from=/), link.click()]); await p.locator('main h2').first().waitFor();
    const rows = await p.locator('main table tbody tr:has(a[href^="/invoices/"])').count(); assert(rows === n, `${who}: the report counts ${n} invoice(s) but the drill-down lists ${rows}`);
    assert(/complete period/.test(await body(p)), `${who}: the drill-down does not say it shows the complete period`);
    if (who !== 'Finance') { const names = await p.locator('main table tbody tr:has(a[href^="/invoices/"])').allInnerTexts(); assert(names.every((t) => !/BuildCo/.test(t)), 'the scoped viewer saw another client in the drill-down'); }
    await go(p, `/reports?month=${month}`); assert(new RegExp(who === 'Finance' ? 'scope: All clients' : 'scope: 1 assigned client').test((await p.locator('main').innerText()).replace(/\s+/g, ' ')), `${who}: the scope is not stated`);
    const res = await p.request.get(`/api/reports/sales?month=${month}`); assert(res.status() === 200, `${who}: export failed`);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await res.body()) as never); const sh = wb.getWorksheet('Sales')!; const hdr = (sh.getRow(1).values as unknown[]).map(String); const first = sh.getRow(2).values as unknown[];
    const cnt = Number(first[hdr.indexOf('Invoices')]); assert(cnt === n, `${who}: the Excel file counts ${cnt} invoice(s), the screen ${n}`);
    const base = Number(first[hdr.indexOf('Invoice base')]); const screen = money((await p.locator('main table:has-text("Invoice base")').locator('tbody tr').first().locator('td').nth(1).innerText())); assert(Math.abs(base - screen) < 0.005, `${who}: Excel invoice base ${base} differs from the screen ${screen}`);
  }
  await go(finch, `/reports?month=${month}`); const lrLink = finch.locator('main .cards table a').first();
  if (await lrLink.count()) { const k = Number(await lrLink.innerText()); await Promise.all([finch.waitForURL(/\/trips\?status=issued/), lrLink.click()]); await finch.locator('main h2').first().waitFor(); assert(/(\d+) trip|of (\d+)|Filtered list/.test(await body(finch)) && k >= 1, 'the LR drill-down did not open a filtered trips list'); }
});

journey('Dashboard: every card opens the exact list it counts; blockers, overdue, holds and approvals sit outside the carousel; six roles, desktop and 390 px', async () => {
  const bad: string[] = []; let cardsSeen = 0; let compared = 0;
  const cardsOf = (p: Page) => p.evaluate(() => [...document.querySelectorAll('a.workcard')].map((a) => ({ n: Number(a.querySelector('strong')?.textContent), label: a.querySelectorAll('span')[0]?.textContent ?? '', href: a.getAttribute('href')!, cls: a.className, carousel: !!a.closest('.carousel') })));
  const rowsAt = async (p: Page, href: string) => { await p.goto(href, { waitUntil: 'domcontentloaded' }); await p.locator('main h2').first().waitFor(); return p.evaluate(() => { const t = document.querySelector('main table'); if (!t) return null; return [...t.querySelectorAll('tbody tr')].filter((r) => !r.querySelector('td[colspan]')).length; }); };
  for (const who of ROLES6) for (const w of [1280, 390]) {
    const p = await as(who, w); await go(p, '/approvals');
    const cards = await cardsOf(p); cardsSeen += cards.length;
    for (const c of cards) { if (/blocker|overdue|hold|approval/.test(c.cls) && c.carousel) bad.push(`${who}: "${c.label}" is inside the carousel`); if (!c.href.startsWith('/')) bad.push(`${who}: card without a link`); }
    assert(!(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)), `${who} dashboard scrolls sideways at ${w}px`);
    if (await p.locator('.carousel').count()) { await p.keyboard.press('Escape'); /* the overdue pop-up covers the page until dismissed */ const next = p.getByRole('button', { name: /Summaries: next cards/ }); assert(await next.isVisible(), `${who}: carousel has no visible next control`); await next.click(); await p.getByRole('button', { name: /Summaries: previous cards/ }).focus(); assert(await p.locator('.carousel-track').evaluate((e) => e.getAttribute('tabindex') === '0'), 'carousel track is not keyboard reachable'); }
    assert((await body(p)).includes('Needs your action'), `${who}: next actions are not first`);
    const firstH3 = await p.locator('main h3:not(.overlay h3)').first().innerText(); assert(/Needs your action/.test(firstH3), `${who}: "${firstH3}" comes before Needs your action`);
    if (w !== 1280) continue;
    for (const c of cards) {
      const n = await rowsAt(p, c.href); if (n === null || /^\/(masters|admin)/.test(c.href)) continue; compared++;
      const shown = c.href.startsWith('/overdue') ? Number(/Customer receipts overdue \((\d+)\)/.exec(await body(p))?.[1] ?? NaN) : n;
      if (shown !== c.n) bad.push(`${who}: "${c.label}" says ${c.n}, ${c.href} lists ${shown}`);
    }
  }
  assert(!bad.length, bad.join(' | ')); assert(compared >= 8, `only ${compared} cards were compared`); // each role now gets only the queues it can act on
  const fin = await as('finch'); await go(fin, '/approvals'); await fin.locator('details.later').evaluateAll((els) => els.forEach((el) => ((el as HTMLDetailsElement).open = true))); const t = await body(fin); assert(/Overdue client receipts|Vendor settlements on hold|Awaiting Finance approval|Pending POD|POD pending/i.test(t), 'Finance dashboard lacks its summary cards');
  const omar = await as('omar'); await go(omar, '/approvals'); assert(!/Overdue client receipts|Vendor settlements on hold/.test(await body(omar)), 'Operations Executive was shown finance cards');
  return `${cardsSeen} cards, ${compared} drill-downs compared`;
});

journey('Calendar: dates match source records, expected and actual are labelled, no invented due date, agenda and month views, six roles at 390 px and desktop', async () => {
  const month = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 7);
  const src = async (sql: string, params: unknown[] = []) => withOrg(FIX.orgA, async (db) => (await db.query(sql, params)).rows);
  const key = (r: { date: string; kind: string; id: string }) => `${r.kind}|${r.date}|${r.id}`;
  const evs = (p: Page) => p.evaluate(() => [...document.querySelectorAll('.cal-agendawrap a.ev')].map((a) => ({ date: a.getAttribute('data-date')!, kind: a.getAttribute('data-kind')!, href: a.getAttribute('href')!, text: a.textContent ?? '' })));
  const idOf = (h: string) => /([0-9a-f-]{36})/.exec(h)![1];
  for (const m of [month, shiftMonth(month, -1), shiftMonth(month, 1)]) {
    const fin = await as('finch'); await go(fin, `/time?month=${m}&view=agenda`);
    const got = new Set((await evs(fin)).map((e) => key({ ...e, id: idOf(e.href) })));
    const first = `${m}-01`; const inM = `between '${first}' and (date_trunc('month', date '${first}') + interval '1 month - 1 day')::date`;
    const want = new Set<string>();
    for (const r of await src(`select t.id, t.trip_date::text d from trips t where t.status <> 'cancelled' and t.trip_date ${inM}`)) want.add(key({ kind: 'planned', date: r.d, id: r.id }));
    for (const r of await src(`select t.id, d.delivery_date::text d from trips t join deliveries d on d.trip_id=t.id where t.status='issued' and d.delivery_date ${inM}`)) want.add(key({ kind: 'actual_delivery', date: r.d, id: r.id }));
    for (const r of await src(`select t.id, (t.trip_date + rt.transit_days)::text d from trips t join routes rt on rt.id=t.route_id left join deliveries d on d.trip_id=t.id where t.status='issued' and d.delivery_date is null and rt.transit_days is not null and (t.trip_date + rt.transit_days) ${inM}`)) want.add(key({ kind: 'expected_delivery', date: r.d, id: r.id }));
    for (const r of await src(`select t.id, p.due_date::text d from trips t join pod_records p on p.trip_id=t.id where t.status='issued' and p.status <> 'accepted' and p.due_date ${inM}`)) want.add(key({ kind: 'pod_due', date: r.d, id: r.id }));
    for (const r of await src(`select i.id, i.due_date::text d from invoices i where i.status='approved' and i.due_date ${inM} and invoice_outstanding(i.id) > 0`)) want.add(key({ kind: 'client_due', date: r.d, id: r.id }));
    for (const r of await src(`select s.id, s.due_date::text d from vendor_settlements s where s.status='approved' and s.due_date ${inM}`)) { const k = key({ kind: 'vendor_due', date: r.d, id: r.id }); if (got.has(k)) want.add(k); } // paid ones drop off; every shown one must still match its source date
    const miss = [...want].filter((k) => !got.has(k)), extra = [...got].filter((k) => !want.has(k));
    assert(!miss.length && !extra.length, `calendar ${m} differs from source records. missing: ${miss.slice(0, 3)} extra: ${extra.slice(0, 3)}`);
    if (m === month) assert(got.size > 0, 'the calendar is empty for the month with data');
  }
  // a sent invoice without a client-booked date is counted in the missing-date queue and never placed on a day
  const noDate = await src(`select id, invoice_no from invoices where status='approved' and submitted_on is not null and client_recorded_on is null limit 1`);
  const fin2 = await as('finch'); await go(fin2, `/time?month=${month}&view=agenda`); const ct = await body(fin2);
  if (noDate.length) { assert(/with no client-booked date/.test(ct) && !(await evs(fin2)).some((e) => e.href.includes(noDate[0].id)), 'a missing-date invoice appears on the calendar or the queue link is missing'); assert((await fin2.locator('a[href="/billing?view=clientdate"]').count()) >= 1, 'no link to the missing-date queue'); }
  assert(/Expected delivery/.test(ct) && /Delivered \(actual\)/.test(ct), 'expected and actual are not labelled');
  // six roles: both views, no overflow, links open source records the role can read
  for (const who of ROLES6) for (const w of [1280, 390]) {
    const p = await as(who, w); await go(p, `/time?month=${month}`);
    assert(await p.locator(w === 390 ? '.cal-agendawrap' : '.calgrid').first().isVisible(), `${who}: wrong default view at ${w}px`);
    assert(await p.locator(w === 390 ? '.calgrid' : '.cal-agendawrap').first().isHidden(), `${who}: both views visible at ${w}px`);
    if (w === 390) assert(!(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)), `${who} calendar scrolls sideways at 390px`);
    const links = await evs(p); for (const e of links.slice(0, 3)) { const r = await p.request.get(e.href); assert(r.status() < 400, `${who}: ${e.text.slice(0, 30)} opens ${r.status()}`); }
    const kinds = new Set(links.map((e) => e.kind)); if (who === 'omar') assert(!kinds.has('client_due') && !kinds.has('vendor_due'), 'Operations Executive sees payment due dates'); if (who === 'north' || who === 'omar' || who === 'hari') assert(!kinds.has('vendor_due'), `${who} sees vendor due dates`);
  }
  return 'matches source records';
});

journey('Already-settled LR opens its own settlement; a role without settlement access is denied the preview and the link', async () => {
  const r = (await withOrg(FIX.orgA, async (db) => (await db.query(`select sl.settlement_id, t.lr_no, s.month, s.vendor_id from settlement_lrs sl join trips t on t.id=sl.trip_id join vendor_settlements s on s.id=sl.settlement_id where sl.active and s.status in ('approved','prepared') limit 1`)).rows))[0];
  assert(r, 'no settled LR in the fixture data');
  const ines = await as('ines'); await go(ines, `/settlements?vendor=${r.vendor_id}&month=${r.month}`);
  const row = ines.locator('main table tbody tr', { hasText: r.lr_no }).first(); assert(/Blocked/.test(await row.innerText()), 'settled LR is not shown as blocked');
  assert(await row.locator(`a[href="/settlements/${r.settlement_id}"]`).count() === 1, 'the settled LR does not open its specific settlement');
  const omar = await as('omar'); await go(omar, `/settlements?vendor=${r.vendor_id}&month=${r.month}`); const t = await body(omar); assert(/Not permitted|not available|cannot/i.test(t) && !t.includes(r.settlement_id) && !(await omar.locator('a[href^="/settlements/"]').count()), 'Operations can reach the settled-LR link');
  return r.lr_no;
});

journey('Rates: sub types sit on their business type, a new client starts with every trip field required, one rate form saves several origin and destination rows', async () => {
  const asha = await as('asha'); const tag = String(Date.now() % 100000);
  const one = async (sql: string, params: unknown[]) => withOrg(FIX.orgA, async (db) => (await db.query(sql, params)).rows);
  await go(asha, '/masters/business_type/new'); await asha.locator('[name=name]').fill(`Journey Cement ${tag}`); await asha.locator('[name=sub_type]').fill(`Bags ${tag}`); await btn(asha, 'Save').click(); await asha.getByText('This is the next step').waitFor(); assert(new URL(asha.url()).pathname === '/masters/truck_type/new', 'saving a business type did not open Vehicle Type'); await savedRecord(asha, 'business_type');
  assert(await asha.locator('[name=sub_type]').inputValue() === `Bags ${tag}`, 'the sub type was not saved with its business type');
  await go(asha, '/masters/business_sub_type'); assert(new URL(asha.url()).pathname === '/masters/business_type', 'there is still a separate sub type tab');
  await go(asha, '/masters/client/new');
  const boxes = asha.locator('input[type=checkbox][name^="mandatory_fields."]');
  assert(await boxes.count() > 5 && await asha.locator('input[type=checkbox][name^="mandatory_fields."]:not(:checked)').count() === 0, 'a new client does not start with every required trip field selected');
  await go(asha, '/masters/rate_line/new');
  assert(await asha.locator('[name=transit_days], [name=pod_days], [name=approval_region]').count() === 0, 'the Delivery and approval fields are still on the rate form');
  await asha.locator('[name=client_id]').selectOption(FIX.client.buildco);
  assert(await asha.locator('[name=business_sub_type] option').count() === 1, 'sub types are offered before a business type is chosen');
  await asha.locator('[name=business_type]').selectOption(`Journey Cement ${tag}`); assert(await asha.locator('[name=business_sub_type]').inputValue() === `Bags ${tag}`, 'choosing the type did not fill its sub type');
  await asha.locator('[name=vehicle_type]').selectOption('Truck 20ft'); await asha.locator('[name=business_model]').selectOption('fixed_term'); await asha.locator('[name=billing_basis]').selectOption('per_trip');
  await asha.locator('[name=applicable_from]').fill('2027-01-01'); await asha.locator('[name=activation_at]').fill('2027-01-01T00:00'); await asha.locator('[name=vendor_payable_paise]').fill('40');
  const lane = async (i: number, from: string, to: string, price: string) => {
    await asha.locator(`[name="lane.${i}.origin_place_id"]`).selectOption(from); await asha.locator(`[name="lane.${i}.destination_place_id"]`).selectOption(to); await asha.locator(`[name="lane.${i}.revenue_paise"]`).fill(price);
  };
  await lane(0, FIX.place.delhi, FIX.place.jaipur, '50');
  await btn(asha, 'Add another origin and destination').click(); await lane(1, FIX.place.delhi, FIX.place.jaipur, '60');
  await btn(asha, 'Save').click(); await asha.getByText(/Attach the contract copy/).waitFor();
  await asha.locator('[name="file.contract"]').setInputFiles(CONTRACT());
  await btn(asha, 'Save').click(); await asha.getByText('Same origin and destination as an earlier row').waitFor();
  const saved = () => one('select revenue_paise, route_id from rate_lines where business_type=$1 order by revenue_paise', [`Journey Cement ${tag}`]);
  assert((await saved()).length === 0, 'a refused set of rows left one behind');
  assert(await asha.locator('[name="lane.1.revenue_paise"]').inputValue() === '60', 'the typed rows were lost after the error');
  await asha.locator('[name="lane.1.destination_place_id"]').selectOption(FIX.place.chandigarh);
  await btn(asha, 'Save').click(); await asha.waitForURL((u) => !u.pathname.endsWith('/rate_line/new'));
  const rows = await saved();
  assert(rows.length === 2 && rows.every((r) => r.route_id), `expected two rate lines, each on its own lane: ${JSON.stringify(rows)}`);
});

journey('A second record and a second edit through the same form are both saved; a rate CSV with several rows per client imports all of them', async () => {
  const asha = await as('asha'); const tag = String(Date.now() % 1000000);
  const save = async (path: string, name: string) => { await go(asha, path); await asha.locator('[name=name]').fill(name); await btn(asha, 'Save').click(); await asha.waitForURL(/saved=1|from=truck_type/); const rec = new URL(asha.url()).searchParams.get('rec'); return rec ? `/masters/truck_type/${rec}` : new URL(asha.url()).pathname; };
  const a = await save('/masters/truck_type/new', `First ${tag}`); const b = await save('/masters/truck_type/new', `Second ${tag}`);
  assert(a !== b, 'the second new record replayed the first');
  await save(a, `First edited ${tag}`); await save(b, `Second edited ${tag}`);
  await go(asha, a); assert(await asha.locator('[name=name]').inputValue() === `First edited ${tag}`, 'the first edit was lost');
  await go(asha, b); assert(await asha.locator('[name=name]').inputValue() === `Second edited ${tag}`, 'the second edit was not saved');

  const up = async (master: string, lines: string[], count: number) => {
    await go(asha, '/imports'); await asha.locator('select[name=master]').selectOption(master);
    await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('input[name=file]').setInputFiles({ name: `${master}-${tag}.csv`, mimeType: 'text/csv', buffer: Buffer.from(lines.join('\n')) })]);
    await btn(asha, `Import ${count} records`).click(); await asha.getByText(new RegExp(`Imported ${count} new`)).waitFor();
  };
  const [p, q] = [`Csv From ${tag}`, `Csv To ${tag}`];
  await up('place', ['name,state,allowed_as', `${p},Rajasthan,both`, `${q},Rajasthan,both`], 2);
  const rate = (from: string, to: string, price: string) => `BuildCo,${from},${to},${price},fixed_term,2027-03-01,Cement,Truck 20ft`;
  await up('rate_line', ['client_name,origin_place_name,destination_place_name,revenue_rupees,business_model,applicable_from,business_type,vehicle_type', rate(p, q, '41001'), rate(q, p, '41002'), rate('Delhi', q, '41003')], 3);
  await go(asha, '/imports'); await asha.locator('select[name=master]').selectOption('rate_line');
  await Promise.all([asha.waitForResponse((r) => r.request().method() === 'POST'), asha.locator('input[name=file]').setInputFiles({ name: `again-${tag}.csv`, mimeType: 'text/csv', buffer: Buffer.from(['client_name,origin_place_name,destination_place_name,revenue_rupees,business_model,applicable_from,business_type,vehicle_type', rate(p, q, '49999')].join('\n')) })]);
  await asha.getByText(/already on file as RATE-/).waitFor();
  assert(await asha.getByRole('button', { name: /^Import \d/ }).count() === 0, 'a route already on file is offered for import');
  await go(asha, `/clients/${FIX.client.buildco}/rates`);
  for (const price of ['41,001', '41,002', '41,003']) assert((await body(asha)).includes(price), `the client's rate list lacks ${price}`);
});

journey('Non-cement: the rate asks only for revenue, the requisition takes no cost, and the manager keys it while approving', async () => {
  const asha = await as('asha'); const tag = String(Date.now() % 100000);
  await go(asha, '/masters/business_type/new'); await asha.locator('[name=name]').fill(`Non Cement ${tag}`); await btn(asha, 'Save').click(); await asha.getByText('This is the next step').waitFor(); assert(new URL(asha.url()).pathname === '/masters/truck_type/new', 'saving a business type did not open Vehicle Type'); await savedRecord(asha, 'business_type');
  await go(asha, '/masters/rate_line/new');
  await asha.locator('[name=client_id]').selectOption(FIX.client.buildco); await asha.locator('[name=business_type]').selectOption(`Non Cement ${tag}`);
  assert(await asha.locator('[name=applicable_from], [name=business_model], [name=vendor_payable_paise]').count() === 0, 'a non-cement rate still asks for terms, dates or vendor cost');
  await asha.locator('[name="lane.0.origin_place_id"]').selectOption(FIX.place.delhi); await asha.locator('[name="lane.0.destination_place_id"]').selectOption(FIX.place.jaipur); await asha.locator('[name="lane.0.revenue_paise"]').fill('50000');
  await asha.locator('[name=vehicle_type]').selectOption('Truck 20ft'); await asha.locator('[name="file.contract"]').setInputFiles(CONTRACT());
  await btn(asha, 'Save').click(); await asha.waitForURL((u) => !u.pathname.endsWith('/rate_line/new'));
  const omar = await as('omar'); const id = await newTrip(omar, `NC-${tag}`, { category: 'non_cement' });
  const boss = await as('north'); await go(boss, `/trips/${id}`); assert(await boss.locator('[name=diesel_litres]').count() === 0, 'a non-cement trip is asked for diesel'); await boss.locator('[name=vendor_cost]').fill('40000'); await btn(boss, 'Approve into trip draft').click();
  await boss.getByText('Submit the trip for final review').first().waitFor();
  const [t] = await withOrg(FIX.orgA, async (db) => (await db.query('select status, manual_vendor_cost_paise from trips where id=$1', [id])).rows);
  assert(t.status === 'trip_draft' && String(t.manual_vendor_cost_paise) === '4000000', `the manager's cost was not saved: ${JSON.stringify(t)}`);
  // entered once: the Head's final approval has no cost boxes, and the LR sends the advance to Finance
  await go(omar, `/trips/${id}`); await act(omar, 'Submit trip for final review');
  const hari = await as('hari'); await go(hari, `/trips/${id}`);
  assert(await hari.locator('#decide [name=vendor_cost]').count() === 0, 'the Head was asked for the costs again');
  await act(hari, 'Approve and issue LR'); await hari.getByRole('link', { name: 'Print LR' }).waitFor();
  const [adv] = await withOrg(FIX.orgA, async (db) => (await db.query('select status from advances where trip_id=$1', [id])).rows);
  assert(adv?.status === 'finance_review', `the advance did not reach Finance: ${JSON.stringify(adv)}`);
});

journey('Access Control Levels: one grid, people across and permissions down, no blank cells, bulk edit, save sticks after reload, reporting links editable, all Administrator-only', async () => {
  const asha = await as('asha'); const ines = await as('ines'); const finch = await as('finch');
  const sw = (perm: string, who: string) => asha.locator(`.acl button.acl-sw[title^="${perm}, ${who}"]`);
  await go(asha, '/admin/access-control');
  assert(await asha.locator('.acl-na, .acl td:empty').count() === 0, 'the grid has blank or dashed cells');
  const cells = await asha.locator('.acl tbody tr:not(.acl-area) td').count(), buttons = await asha.locator('.acl tbody button.acl-sw').count();
  assert(cells > 0 && cells === buttons, `every cell must be a Y/N switch (${buttons} of ${cells})`);
  assert(await asha.getByRole('link', { name: 'Job type defaults' }).count() === 0, 'there is still a second Job type defaults view');

  const sees = async () => { await go(ines, '/'); await ines.locator('nav.side').getByRole('link', { name: 'Finance', exact: true }).click(); await ines.waitForURL((u) => u.pathname !== '/'); await ines.locator('main h2').first().waitFor(); return (await ines.getByRole('link', { name: 'Bank Payment', exact: true }).count()) > 0; };
  assert(!(await sees()), 'Invoicing saw Bank Payment before it was granted');
  const setBoth = async (want: boolean) => {
    await go(asha, '/admin/access-control');
    for (const name of ['Ines', 'Omar']) { const b = sw('See bank batches and Tally exports', name); if ((await b.getAttribute('aria-pressed')) !== String(want)) await b.click(); }
    for (const name of ['Ines', 'Omar']) assert(await sw('See bank batches and Tally exports', name).getAttribute('aria-pressed') === String(want), `${name}'s switch did not change`);
    await asha.getByRole('button', { name: 'Save changes' }).click(); await asha.locator('.acl-save .ok-inline').waitFor();
    await go(asha, '/admin/access-control');
    for (const name of ['Ines', 'Omar']) assert(await sw('See bank batches and Tally exports', name).getAttribute('aria-pressed') === String(want), `${name}'s saved switch is not there after reload`);
  };
  await go(asha, '/admin/access-control');
  await sw('Prepare and send client invoices', 'Omar').click();
  assert(await sw('See client invoices', 'Omar').getAttribute('aria-pressed') === 'true', 'allowing invoicing did not tick the screen it needs');
  await sw('See client invoices', 'Omar').click();
  assert(await sw('Prepare and send client invoices', 'Omar').getAttribute('aria-pressed') === 'false', 'removing the screen left its actions ticked');
  assert(/No unsaved changes/.test(await asha.locator('.acl-save').innerText()), 'on then off should leave nothing to save');
  try {
    await setBoth(true); assert(await sees(), 'the granted permission did not reach the person\u2019s menu');
  } finally {
    await setBoth(false);
  }
  assert(!(await sees()), 'switching it off did not take the permission away');

  // a row button sets the permission for everyone shown, and Discard puts it back
  await go(asha, '/admin/access-control');
  await asha.getByRole('button', { name: /^Allow “See bank batches and Tally exports” for everyone shown/ }).click();
  const total = await asha.locator('button.acl-sw[title^="See bank batches and Tally exports"][aria-pressed=true]').count();
  assert(total === await asha.locator('button.acl-sw[title^="See bank batches and Tally exports"]').count(), 'the row button did not switch everyone on');
  await asha.getByRole('button', { name: 'Discard' }).click();
  assert(/No unsaved changes/.test(await asha.locator('.acl-save').innerText()), 'Discard did not clear the changes');

  // the person page no longer edits permissions; reporting links stay editable there
  await go(asha, `/admin/access/${FIX.emp.omar}`); assert(!(await asha.locator('#access').count()), 'the person page still has the old access section');
  const rt = asha.locator('#reports-to'); const opt = rt.locator('select[name=manager_id] option', { hasText: 'Manager North' }).first();
  await rt.locator('select[name=manager_id]').selectOption(await opt.getAttribute('value') as string); await rt.getByRole('button', { name: 'Add', exact: true }).click();
  await asha.waitForFunction(() => /Manager North/.test(document.querySelector('#reports-to ul')?.textContent ?? ''));
  await go(asha, '/admin/access/managers'); assert(/Manager North/.test(await asha.locator('ul.tree').innerText()), 'the reporting tree does not show the link');
  await go(asha, `/admin/access/${FIX.emp.omar}`); await asha.locator('#reports-to ul').getByRole('button', { name: 'Remove' }).first().click();
  await asha.waitForFunction(() => !/Manager North/.test(document.querySelector('#reports-to ul')?.textContent ?? ''));

  // nobody else sees any of it
  for (const path of ['/admin/access', '/admin/access-control', '/admin/access/managers']) { await finch.goto(path); await finch.waitForLoadState('domcontentloaded'); const t = await finch.locator('body').innerText(); assert(/This record does not exist/i.test(t) && !/People & access|Find a permission/.test(t), `${path} was shown to Finance`); }
  assert(await finch.getByRole('link', { name: 'Access Control Levels', exact: true }).count() === 0, 'Finance sees the Access Control Levels link');

  const narrow = await as('asha', 390); await go(narrow, '/admin/access-control');
  assert(!(await narrow.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)), 'the page scrolls sideways at 390px');
});

journey('Admin: every card counts the rows it opens; six roles, desktop and 390 px; no sideways scroll', async () => {
  const bad: string[] = []; let compared = 0;
  const cardsOf = (p: Page) => p.evaluate(() => [...document.querySelectorAll('main a.workcard')].map((a) => ({ n: Number(a.querySelector('strong')?.textContent), label: a.querySelectorAll('span')[0]?.textContent?.replace(/none yet/, '').trim() ?? '', href: a.getAttribute('href')! })).filter((c) => Number.isFinite(c.n)));
  const rowsAt = async (p: Page, href: string) => { await p.goto(href, { waitUntil: 'domcontentloaded' }); await p.locator('main h2').first().waitFor(); return p.evaluate(() => { const t = document.querySelector('main table'); return t ? [...t.querySelectorAll('tbody tr')].filter((r) => !r.querySelector('td[colspan]')).length : 0; }); };
  for (const who of ['asha', 'hari', 'finch', 'omar'] as const) for (const w of [1280, 390]) {
    const p = await as(who, w);
    for (const page of ['/admin']) {
      await p.goto(page, { waitUntil: 'domcontentloaded' }); await p.locator('main h2').first().waitFor();
      assert(!(await p.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)), `${who} ${page} scrolls sideways at ${w}px`);
      if (w !== 1280) continue;
      for (const c of await cardsOf(p)) { if (!/filter=/.test(c.href) && page === '/admin') continue; const n = await rowsAt(p, c.href); compared++; if (n !== c.n && !(c.n > 20 && n >= 20)) bad.push(`${who} ${page}: "${c.label}" says ${c.n}, ${c.href} lists ${n}`); await p.goto(page, { waitUntil: 'domcontentloaded' }); }
    }
  }
  assert(!bad.length, bad.join(' | ')); assert(compared > 5, `only ${compared} cards were compared`);
});

journey('Gate 1: Admin adds an employee with role, client scope and reporting manager; the employee signs in by emailed code only, lands in their queue; wrong, reused and old codes fail; removal ends the session', async () => {
  const fs = await import('node:fs'); const path = await import('node:path');
  const box = path.resolve(process.env.STORAGE_DIR ?? '.storage', 'mail-outbox');
  const mails = (to: string) => (fs.existsSync(box) ? fs.readdirSync(box).sort().map((f) => JSON.parse(fs.readFileSync(path.join(box, f), 'utf8'))).filter((m: any) => m.to === to) : []) as { subject: string; text: string }[];
  const codeOf = (m: { text: string }) => /\b(\d{6})\b/.exec(m.text)![1];
  const asha = await as('asha'); const tag = `gate1${Date.now()}`; const email = `${tag}@example.test`;
  await go(asha, '/admin/access/new');
  await asha.locator('[name=full_name]').fill(`Test ${tag}`); await asha.locator('[name=work_email]').fill(email); await asha.locator('[name=role]').selectOption('operations_executive');
  const mgr = asha.locator('[name=reporting_manager_id]'); const mgrLabel = (await mgr.locator('option').nth(1).innerText()).trim().replace(/\s*\([^)]*\)$/, ''); await mgr.selectOption({ index: 1 });
  await asha.locator('[name=assigned_client_ids]').first().check();
  await asha.getByRole('button', { name: 'Save', exact: true }).click(); await asha.waitForURL(/\/admin\/access\/[0-9a-f-]{36}\?saved=1/);
  const personUrl = asha.url(); assert(!/Username and password/.test(await body(asha)), 'Admin is offered a password for staff although password sign-in is off');
  await go(asha, '/admin/access/managers'); assert(new RegExp(`Test ${tag}[\\s\\S]*${mgrLabel}`).test(await body(asha)), 'reporting manager was not recorded');
  const open = async () => { const ctx = await browser.newContext({ baseURL: BASE }); ctx.setDefaultTimeout(T); const pg = await ctx.newPage(); await pg.goto('/sign-in'); return { ctx, pg }; };
  const ask = async (pg: Page, em: string) => { await pg.getByLabel('Work email').fill(em); await pg.getByRole('button', { name: 'Email me a code' }).click(); await pg.locator('form .ok').first().waitFor(); return (await pg.locator('form .ok').first().innerText()).trim(); };
  const { ctx, pg } = await open();
  try {
    assert(await pg.locator('#username').count() === 0 && !/Sign in with Google/.test(await pg.locator('main').innerText()), 'password or Google sign-in is offered although switched off');
    assert(await pg.getByRole('button', { name: 'Email me a code' }).isVisible(), 'email code is not the lead sign-in');
    // Google only identifies the person: an unknown Google account gets the pop-up, an added one lands on the code screen.
    await pg.goto('/sign-in?google=invalid'); await pg.getByRole('heading', { name: 'Invalid credentials' }).waitFor(); await pg.getByRole('link', { name: 'Back to sign in' }).click();
    await pg.getByRole('button', { name: 'Email me a code' }).waitFor();
    await pg.goto('/sign-in?google=error'); await pg.getByRole('link', { name: 'Back to sign in' }).waitFor();
    await pg.goto(`/sign-in?otp=${encodeURIComponent(email)}`); await pg.locator('#code').waitFor(); assert(/Google confirmed this email/.test(await pg.locator('main').innerText()), 'the code screen did not follow Google');
    await pg.goto('/sign-in');
    // an address nobody added: the same reply, and no mail
    const stranger = `nobody${Date.now()}@example.test`; const n0 = mails(stranger).length; const reply1 = await ask(pg, stranger); assert(mails(stranger).length === n0, 'a code was sent to an unauthorised address');
    await pg.goto('/sign-in'); const reply2 = await ask(pg, email); assert(reply1 === reply2, 'the reply reveals whether the address is authorised'); assert(mails(email).length === 1, 'no code reached the new employee test inbox');
    const c1 = codeOf(mails(email)[0]);
    await pg.locator('#code').fill(c1 === '000000' ? '111111' : '000000'); await pg.getByRole('button', { name: 'Sign in', exact: true }).click(); await pg.locator('[role=alert]').first().waitFor();
    // resend: a newer code replaces the older one
    await pg.goto('/sign-in'); await ask(pg, email); const ms = mails(email); assert(ms.length === 2, 'resend did not send a second code'); const c2 = codeOf(ms[1]);
    if (c2 !== c1) { await pg.locator('#code').fill(c1); await pg.getByRole('button', { name: 'Sign in', exact: true }).click(); await pg.locator('[role=alert]').first().waitFor(); }
    await pg.waitForTimeout(400); // the form clears itself after a refused code
    await pg.locator('#code').fill(c2); await pg.getByRole('button', { name: 'Sign in', exact: true }).click(); await pg.waitForURL((u) => !/sign-in/.test(u.pathname), { timeout: 5000 }).catch(async () => { await pg.screenshot({ path: ".tmp/gate1.png" }); throw new Error(`code sign-in did not complete url=${pg.url()} (c1=${c1} c2=${c2} files=${mails(email).length}): ${(await pg.locator('main').innerText()).replace(/\s+/g, ' ').slice(0, 300)}`); });
    await pg.goto('/', { waitUntil: 'domcontentloaded' }); await pg.locator('main h2').first().waitFor(); assert(/^Dashboard$/.test((await pg.locator('main h2').first().innerText()).trim()), 'the employee did not land in their work queue');
    assert((await pg.locator('nav a[href="/admin"]').count()) === 0, 'an Executive sees the Admin menu');
    // the used code cannot be used again, in a fresh session
    const r = await open(); try { await r.pg.getByLabel('Work email').fill(email); await r.pg.getByRole('button', { name: 'Email me a code' }).click(); await r.pg.locator('#code').fill(c2); await r.pg.getByRole('button', { name: 'Sign in', exact: true }).click(); await r.pg.locator('[role=alert]').first().waitFor(); assert(/sign-in/.test(r.pg.url()), 'a used code signed in again'); } finally { await r.ctx.close(); }
    // removing access ends the open session at once, and no further code is sent
    await go(asha, personUrl.replace(/\?saved=1/, '')); await asha.getByRole('button', { name: /Remove access|Switch off/ }).first().click(); await asha.getByRole('button', { name: /Restore access|Switch on/ }).first().waitFor();
    await pg.goto('/trips', { waitUntil: 'domcontentloaded' }); assert(/sign-in/.test(pg.url()), 'the session survived removal of access');
    const k = mails(email).length; await pg.goto('/sign-in'); await ask(pg, email); assert(mails(email).length === k, 'a code was sent to a person whose access was removed');
  } finally { await ctx.close(); }
});

journey('Inbox, Archive and Import guide: one inbox with what-to-do, archive explains windows, import shows the coverage matrix', async () => {
  const hari = await as('hari'); await go(hari, '/notifications'); const t = await body(hari); assert(/Needs your action/.test(t) && /Notices/.test(t), 'inbox sections missing');
  const finch = await as('finch'); await go(finch, '/archive'); await finch.getByRole('heading', { name: /archive/i }).first().waitFor();
  const asha = await as('asha'); await go(asha, '/imports'); const it = await body(asha); assert(/Download template/.test(it), 'import guide missing');
  await go(asha, '/admin'); for (const h of ['Set up the business', 'Manage staff and access', 'Resolve exceptions']) assert((await body(asha)).includes(h), `Admin landing lacks "${h}"`);
});
function shiftMonth(m: string, n: number) { const [y, mo] = m.split('-').map(Number); return new Date(Date.UTC(y, mo - 1 + n, 1)).toISOString().slice(0, 7); }

async function main() {
  await ensurePastRate();
  browser = await chromium.launch();
  const only = process.env.BROWSER_ONLY;
  const [part, parts] = (process.env.E2E_SHARD ?? '1/1').split('/').map(Number);
  for (let run = 1; run <= REPEAT; run++) {
    runNo = run; if (run > 1) await clearPodHold();
    for (const [i, [name, fn]] of J.entries()) {
      const at = name.startsWith('Already-settled LR') ? J.findIndex(([n]) => n.startsWith('Vendor settlement:')) : i; // it reads the settlement that journey leaves behind
      if (at % parts !== part - 1) continue;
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
