// Route x role capture + automated defect scan against a RUNNING server on the isolated e2e DB.
//   OUT=docs/evidence/revamp/before SMOKE_BASE=http://localhost:3102 bash -c 'DATABASE_URL=... npx tsx scripts/screens.ts'
// Writes <OUT>/<role>/<slug>-<desktop|390>.png and <OUT>/matrix.json. Synthetic data only.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import pg from 'pg';
import { verifyCode, cookieValue, requestSignIn } from '../src/lib/auth';
import { closePool } from '../src/lib/db';
import { FIX } from '../src/lib/fixtures';
import { ROLES } from '../src/lib/access';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:3102';
const OUT = process.env.OUT ?? 'docs/evidence/revamp/before';
const WHO: Record<string, string> = { administrator: 'asha', operations_executive: 'omar', operations_manager: 'north', operations_head: 'hari', finance_head: 'finch', invoicing: 'ines' };
const SHOTS = new Set((process.env.SHOT_ROLES ?? 'administrator,operations_executive,finance_head').split(','));
const REFUSED = /Not permitted|could not be found|Your role or client scope does not allow|not available to your role|You cannot|not allowed/i;

const owner = new pg.Client({ connectionString: process.env.DATABASE_OWNER_URL }); await owner.connect();
const one = async (sql: string) => (await owner.query(sql)).rows[0]?.id as string | undefined;
const dyn: [string, string | undefined][] = [
  ['/trips/:id', FIX.trip.lrA], ['/trips/:id/print', FIX.trip.lrA],
  ['/invoices/:id', await one('select id from invoices order by created_at desc limit 1')], ['/invoices/:id/print', await one('select id from invoices order by created_at desc limit 1')],
  ['/settlements/:id', await one('select id from vendor_settlements order by prepared_at desc limit 1')],
  ['/bank/:id', await one('select id from bank_batches order by prepared_at desc limit 1')],
  ['/tally/:id', await one('select id from tally_exports limit 1')],
  ['/bank/:id?tab=lines', await one('select id from bank_batches order by prepared_at desc limit 1')], ['/bank/:id?tab=utr', await one('select id from bank_batches order by prepared_at desc limit 1')],
  ['/advances/:id', await one('select id from advance_batches order by created_at desc limit 1')],
  ['/imports/:id', await one('select id from import_batches order by created_at desc limit 1')],
  ['/admin/access/:id', FIX.emp.omar], ['/clients/:id/rates', FIX.client.buildco],
  ['/masters/client/:id', FIX.client.buildco], ['/masters/client/new', 'x'],
];
await owner.end();
const STATIC = ['/', '/approvals', '/trips', '/trips/new', '/advances', '/advances?view=sheets', '/billing?view=blocked', '/trips/' + FIX.trip.lrA + '?tab=advances', '/pods', '/billing', '/invoices', '/invoices/new', '/time', '/time?view=agenda', '/time?view=grid', '/settlements?view=holds', '/collections', '/collections?view=dates', '/collections?view=overdue', '/collections?view=receipts', '/collections?view=record&client=' + FIX.client.buildco, '/overdue', '/settlements', '/settlements?vendor=' + FIX.vendor.roadFleet + '&month=' + new Date().toISOString().slice(0, 7), '/ledger', '/ledger?party=client&id=' + FIX.client.buildco + '&from=2020-01-01&to=2099-12-31', '/ledger?party=vendor&id=' + FIX.vendor.roadFleet + '&from=2020-01-01&to=2099-12-31', '/bank', '/bank?tab=batches', '/bank?tab=types', '/tally', '/tally?tab=exports', '/tally?tab=cancelled', '/reports', '/fleet/readings', '/fuel', '/history', '/archive', '/imports', '/masters', '/masters/client', '/masters/vendor', '/notifications', '/search?q=a', '/admin', '/admin/access', '/admin/access/new', '/admin/settings', '/admin/work-allocation', '/admin/access-control', '/admin/access-control?view=roles', '/admin/access/managers', '/imports?filter=approval', '/imports?filter=problems', '/imports?master=daily_trips', '/masters/rate_line?filter=rate_pending', '/masters/vendor?filter=placement_pending', '/masters/vehicle?filter=docs_expiring', '/notifications?kind=help_request', '/sign-in'];
const routes = [...STATIC, ...dyn.filter(([, id]) => id).map(([p, id]) => p.replace(':id', id!))];
const slug = (p: string) => (p.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'home').slice(0, 60);

async function cookie(code: string) { const c = (await requestSignIn(FIX.email(code))).code!; return cookieValue((await verifyCode(FIX.email(code), c))!.sessionId); }
const scan = () => {
  const vis = (e: Element) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; };
  const name = (e: Element) => (e.getAttribute('aria-label') || e.getAttribute('title') || (e as HTMLElement).innerText || '').trim();
  const btns = [...document.querySelectorAll('button, a[href], [role=button]')].filter((e) => vis(e) && !e.closest('details:not([open]):not(summary)') && !e.classList.contains('skip'));
  const small = btns.filter((e) => { const r = e.getBoundingClientRect(); return Math.min(r.width, r.height) < 24; }).length;
  const inputs = [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter(vis);
  return {
    h2: document.querySelector('main h2')?.textContent?.trim() ?? null,
    overflowX: document.documentElement.scrollWidth > window.innerWidth + 1,
    unnamedControls: btns.filter((e) => !name(e)).length,
    smallTargets: small,
    unlabeledInputs: inputs.filter((e) => !(e as HTMLInputElement).labels?.length && !e.getAttribute('aria-label') && !e.getAttribute('aria-labelledby') && !e.closest('label')).length,
    primaryButtons: [...document.querySelectorAll('main button:not(.secondary):not(.ghost), main a.btn:not(.secondary)')].filter(vis).length,
    firstAction: name([...document.querySelectorAll('main button, main a.btn, main a[href]')].find((e) => !e.closest('header.top, .bell, .tabs')) ?? document.body).slice(0, 60),
    cards: document.querySelectorAll('main .card, main .stat').length, tables: document.querySelectorAll('main table').length,
    text: (document.querySelector('main') as HTMLElement | null)?.innerText.slice(0, 160).replace(/\s+/g, ' ') ?? '',
  };
};

const browser = await chromium.launch(); const matrix: Record<string, unknown>[] = [];
for (const role of ROLES) {
  const v = await cookie(WHO[role]); mkdirSync(`${OUT}/${role}`, { recursive: true });
  for (const [vw, w, h] of [['desktop', 1366, 850], ['390', 390, 844]] as const) {
    const ctx = await browser.newContext({ baseURL: BASE, viewport: { width: w, height: h } });
    await ctx.addInitScript('window.__name = (f) => f'); // tsx/esbuild wraps named functions with __name
    await ctx.addCookies([{ name: 'td_session', value: v, url: BASE }]);
    for (const p of routes) {
      const pg_ = await ctx.newPage(); const errs: string[] = []; pg_.on('pageerror', (e) => errs.push(e.message)); pg_.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 100)); });
      let status = 0; try { status = (await pg_.goto(p, { waitUntil: 'domcontentloaded' }))?.status() ?? 0; await pg_.locator('main h2, main h1, .signin').first().waitFor({ timeout: 4000 }).catch(() => {}); await pg_.waitForTimeout(150); } catch { /* record below */ }
      const s = await pg_.evaluate(scan).catch(() => null);
      // Invalid nesting (block element or form inside <p>) is repaired by the HTML parser, so the DOM hides it, but React then reports hydration error #418. Check the raw HTML.
      const raw = vw === 'desktop' ? await ctx.request.get(p).then((r) => r.text()).catch(() => '') : '';
      const badNesting = /<p[ >](?:(?!<\/p>)[\s\S])*?<(?:form|div|table|ul|ol|h[1-6]|section|details)[ >]/.test(raw.replace(/<script[\s\S]*?<\/script>/g, ''));
      const refused = !s || !s.h2 || REFUSED.test(s.text);
      const wantShot = SHOTS.has(role) || ['/approvals', '/trips', `/trips/${FIX.trip.lrA}`].includes(p);
      if (wantShot && (vw === 'desktop' || ['/approvals', '/trips', '/trips/new', '/', '/advances', '/billing', '/invoices', '/invoices/new'].includes(p) || /^\/(trips|advances|invoices)\/[0-9a-f-]{36}$/.test(p))) await pg_.screenshot({ path: `${OUT}/${role}/${slug(p)}-${vw}.png`, fullPage: false }).catch(() => {});
      matrix.push({ role, route: p, viewport: vw, status, refused, badNesting, errors: errs.length, errText: errs[0] ?? null, ...(s ?? {}) }); await pg_.close();
    }
    await ctx.close();
  }
}
await browser.close(); writeFileSync(`${OUT}/matrix.json`, JSON.stringify(matrix, null, 1)); await closePool();
console.log(`captured ${matrix.length} page views -> ${OUT}/matrix.json`);
