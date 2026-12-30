// HTTP smoke test against a running server (npm run build && npm start). Uses real sessions minted through the same code path as sign-in.
try { process.loadEnvFile('.env.local'); } catch { /* optional */ }
import { verifyCode, cookieValue, requestSignIn } from '../src/lib/auth';
import { closePool } from '../src/lib/db';
import { FIX } from '../src/lib/fixtures';

const BASE = process.env.SMOKE_BASE ?? 'http://localhost:3100';
let failures = 0;
const check = (name: string, ok: boolean, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); if (!ok) failures++; };

async function cookieFor(code: string): Promise<string> {
  const c = (await requestSignIn(FIX.email(code))).code;
  if (!c) throw new Error(`no sign-in code for ${code}`);
  const s = (await verifyCode(FIX.email(code), c))!;
  return `td_session=${cookieValue(s.sessionId)}`;
}
const get = (path: string, cookie?: string, init: RequestInit = {}) => fetch(BASE + path, { redirect: 'manual', ...init, headers: { ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) } });

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF smoke');
const PAGES = ['/', '/masters/client', '/masters/client/new', `/masters/client/${FIX.client.buildco}`, `/clients/${FIX.client.buildco}/rates`, '/masters/rate_line', '/masters/place', '/masters/vendor', `/masters/vendor/${FIX.vendor.roadFleet}`,
  '/masters/driver', '/masters/truck_type', '/masters/business_type', '/masters/business_sub_type', '/masters/vehicle', `/masters/vehicle/${FIX.vehicle.v1}`, '/masters/petrol_pump', '/fuel', '/admin/work-allocation', '/imports', '/search?q=Road', '/masters/vendor?filter=placement_pending', '/masters/vehicle?filter=docs_expiring'];

async function main() {
  check('health', (await get('/api/health')).status === 200);
  const anon = await get('/');
  check('anonymous page redirects to /login', anon.status >= 300 && anon.status < 400 && (anon.headers.get('location') ?? '').includes('/sign-in'));
  check('anonymous download is 401', (await get(`/api/attachments/${FIX.client.buildco}`)).status === 401);
  check('anonymous upload is 401', (await get('/api/attachments', undefined, { method: 'POST', body: new FormData() })).status === 401);
  check('login page renders', (await (await get('/sign-in')).text()).includes('Email me a code'));

  const roles = { ines: 'Invoicing', hari: 'Operations Head', finch: 'Finance Head', omar: 'Operations Executive', asha: 'Administrator', north: 'Operations Manager' };
  const cookies: Record<string, string> = {};
  for (const r of Object.keys(roles)) cookies[r] = await cookieFor(r);

  for (const [r, label] of Object.entries(roles)) {
    for (const p of [...PAGES, ...(r === 'asha' ? ['/admin/access', '/admin/settings', `/admin/access/${FIX.emp.finch}`] : [])]) {
      const res = await get(p, cookies[r]);
      const html = await res.text();
      check(`${label} GET ${p}`, res.status === 200 && !/Something went wrong/.test(html), String(res.status));
    }
  }

  for (const r of ['omar', 'north', 'hari', 'finch', 'ines']) for (const p of ['/admin/access', '/admin/settings', `/admin/access/${FIX.emp.finch}`, '/admin/access/new']) {
    const h = await (await get(p, cookies[r])).text(); check(`${roles[r as keyof typeof roles]} GET ${p} is a clean refusal, not an error page`, !/Something went wrong/.test(h) && !/Change history|Add person|People &amp; access/.test(h));
  }
  // ---- Phase 3: pages, scope, exports ----
  const P3 = ['/billing', '/billing?view=ready', '/billing?view=collections', '/invoices', '/invoices/new', '/collections', '/reports'];
  for (const [r, label] of Object.entries(roles)) for (const p of P3) { const res = await get(p, cookies[r]); const h = await res.text(); check(`${label} GET ${p}`, res.status === 200 && !/Something went wrong/.test(h), String(res.status)); }
  const invHtml = await (await get('/invoices', cookies.finch)).text();
  const invId = /href="\/invoices\/([0-9a-f-]{36})"[^>]*>INV\/2026-27\/0001/.exec(invHtml)?.[1];
  check('Finance sees the seeded invoice INV/2026-27/0001', !!invId && invHtml.includes('INV/2026-27/0001'));
  if (invId) {
    for (const r of ['finch', 'ines', 'asha']) check(`${r} opens invoice`, (await (await get(`/invoices/${invId}`, cookies[r])).text()).includes('INV/2026-27/0001'));
    check('Operations Executive is denied the invoice', !(await (await get(`/invoices/${invId}`, cookies.omar)).text()).includes('INV/2026-27/0001'));
    check('Manager is denied the invoice', !(await (await get(`/invoices/${invId}`, cookies.north)).text()).includes('INV/2026-27/0001'));
    const printHtml = await (await get(`/invoices/${invId}/print`, cookies.finch)).text();
    check('invoice print is stamped SAMPLE', /SAMPLE/.test(printHtml));
    const x = await get(`/api/reports/invoice?id=${invId}`, cookies.finch);
    check('Finance invoice Excel export', x.status === 200 && (x.headers.get('content-type') ?? '').includes('spreadsheetml'));
    check('Operations Executive invoice export denied', (await get(`/api/reports/invoice?id=${invId}`, cookies.omar)).status === 403);
    check('anonymous report export is 401', (await get(`/api/reports/invoice?id=${invId}`)).status === 401);
  }
  { const opens = async (path: string, cookie: string) => { const r = await get(path, cookie); const h = await r.text(); return r.status === 200 && !/Something went wrong/.test(h) ? h : (console.log(`      ${path} -> ${r.status}`), null); };
    const bad: string[] = [];
    for (const e of ['client', 'place', 'truck_type', 'business_type', 'business_sub_type', 'vendor', 'vehicle', 'driver', 'petrol_pump', 'rate_line']) {
      const list = await opens(`/masters/${e}`, cookies.asha); if (!list) { bad.push(e); continue; }
      if (!(await opens(`/masters/${e}/new`, cookies.asha))) bad.push(`${e}/new`);
      const id = new RegExp(`/masters/${e}/([0-9a-f]{8}-[0-9a-f-]{27})`).exec(list)?.[1];
      if (id && !(await opens(`/masters/${e}/${id}`, cookies.asha))) bad.push(`${e}/edit`);
    }
    check('every master list, add form and edit form opens', bad.length === 0, bad.join(', '));
    const broken: string[] = [];
    for (const r of ['asha', 'finch', 'ines', 'omar', 'hari']) for (const home of ['/time', '/approvals']) {
      const h = await opens(home, cookies[r]); if (!h) { broken.push(`${r} ${home}`); continue; }
      const links = new Set([...h.matchAll(/href="(\/[^"#]*)"/g)].map((m) => m[1].replace(/&amp;/g, '&')).filter((p) => !p.startsWith('/_next') && !p.startsWith('/api/') && !/\.(ico|svg|png|css|js)/.test(p)));
      for (const p of links) if (!(await opens(p, cookies[r]))) broken.push(`${r}: ${p}`);
    }
    check('every link on Dashboard and Approvals opens for each role', broken.length === 0, broken.slice(0, 5).join(', ')); }
  const rx = await get('/api/reports/receivables', cookies.finch);
  check('Finance receivables export', rx.status === 200);
  { const cl = await (await get(`/masters/client/${FIX.client.buildco}`, cookies.ines)).text();
    check('client record carries its Rates, with Edit links', cl.includes('id="rates"') && cl.includes('R1-A') && /data-label="Origin">Delhi<\/td><td data-label="Destination">Jaipur</.test(cl));
    check('Routes has no screen', (await (await get('/masters/route', cookies.asha)).text()).includes('could not be found') ); }
  check('Invoicing receivables export allowed by ability', [200, 403].includes((await get('/api/reports/receivables', cookies.ines)).status));
  check('Operations Executive receivables export denied', (await get('/api/reports/receivables', cookies.omar)).status === 403);
  check('Manager sales export denied', (await get('/api/reports/sales', cookies.north)).status === 403);
  // Access Levels: viewing and exporting are separate grants; vendor payments carry their own
  check('Operations Head can view reports but not export', (await get('/reports', cookies.hari)).status === 200 && (await get('/api/reports/receivables', cookies.hari)).status === 403);
  check('Finance vendor-payment export 200', (await get('/api/reports/vendorpay', cookies.finch)).status === 200);
  check('Administrator vendor-payment export 200', (await get('/api/reports/vendorpay', cookies.asha)).status === 200);
  check('Invoicing vendor-payment export 403', (await get('/api/reports/vendorpay', cookies.ines)).status === 403);
  check('Operations Head vendor-payment export 403', (await get('/api/reports/vendorpay', cookies.hari)).status === 403);
  check('Manager vendor-payment export 403', (await get('/api/reports/vendorpay', cookies.north)).status === 403);
  check('anonymous vendor-payment export 401', (await get('/api/reports/vendorpay')).status === 401);
  check('bank and Tally downloads: anonymous 401, Billing 403, unknown id 404 for Finance and Admin', (await get('/api/bank/00000000-0000-0000-0000-000000000000/download')).status === 401 && (await get('/api/bank/00000000-0000-0000-0000-000000000000/download', cookies.ines)).status === 403 && (await get('/api/bank/00000000-0000-0000-0000-000000000000/download', cookies.asha)).status === 404 && (await get('/api/tally/00000000-0000-0000-0000-000000000000/download', cookies.finch)).status === 404);
  check('overdue export: Finance, Admin, Invoicing 200; Operations Head (no export grant) and Executive 403; anonymous 401', (await get('/api/reports/overdue', cookies.finch)).status === 200 && (await get('/api/reports/overdue', cookies.asha)).status === 200 && (await get('/api/reports/overdue', cookies.ines)).status === 200 && (await get('/api/reports/overdue', cookies.hari)).status === 403 && (await get('/api/reports/overdue', cookies.omar)).status === 403 && (await get('/api/reports/overdue')).status === 401);
  check('unknown export kind refused', (await get('/api/reports/nope', cookies.finch)).status === 403);
  const repAsMgr = await (await get('/reports', cookies.north)).text();
  check('Manager does not see sales values', !/Sales \(ex GST\)/.test(repAsMgr));
  const billMgr = await (await get('/billing', cookies.north)).text();
  check('Manager sees counts without revenue', !/Pre-GST value/.test(billMgr) && /POD pending|Pending/i.test(billMgr));
  const ines = await (await get('/masters/client', cookies.ines)).text();
  const newClient = /New (<!-- -->)?client/;
  check('Invoicing sees "New client"', newClient.test(ines));
  const hari = await (await get('/masters/client', cookies.hari)).text();
  check('Operations Head sees view-only on clients', /View only/.test(hari) && !newClient.test(hari));
  const empAsIns = await get('/admin/access', cookies.ines);
  const empHtml = await empAsIns.text();
  check('Invoicing cannot see Employee Master data', !/OPS001|finch@example.test/.test(empHtml));
  const bank = await (await get(`/masters/vendor/${FIX.vendor.roadFleet}`, cookies.ines)).text();
  check('bank number masked for Invoicing', /masked/.test(bank) && !/000011110001|[^0-9]000011110001/.test(bank));
  const bankFin = await (await get(`/masters/vendor/${FIX.vendor.roadFleet}`, cookies.finch)).text();
  check('bank number visible to Finance', bankFin.includes('000011110001'));
  const oldLogin = await get('/login');
  check('old /login address redirects to /sign-in', oldLogin.status >= 300 && oldLogin.status < 400 && (oldLogin.headers.get('location') ?? '').includes('/sign-in'));
  const exp = await get('/api/masters/vendor/export', cookies.omar); const csv = await exp.text();
  check('export CSV is scoped, formula-safe and has no bank number', exp.status === 200 && csv.includes('RoadFleet') && !csv.includes('000011110001') && !/(^|,)"?[=+@]/m.test(csv.replace(/^"[^\n]*\n/, '')));
  check('anonymous export is 401', (await get('/api/masters/vendor/export')).status === 401);
  const srch = await (await get('/search?q=000011110001', cookies.finch)).text();
  check('search does not match account numbers', /Nothing matches/.test(srch));
  const dash = await (await get('/settlements', cookies.ines)).text(); // an area's pages are listed on its own pages
  check('nav shows the shipped Phase 4 pages and no disabled placeholders', !/aria-disabled="true"/.test(dash) && />Vendor F&amp;F</i.test(dash));

  // upload proof -> download -> unauthorised download
  const up = async (cookie: string, ownerType: string, ownerId: string, kind: string, bytes: Buffer, name = 'proof.pdf') => {
    const fd = new FormData(); fd.set('ownerType', ownerType); fd.set('ownerId', ownerId); fd.set('kind', kind); fd.set('file', new File([new Uint8Array(bytes)], name));
    return get('/api/attachments', cookie, { method: 'POST', body: fd });
  };
  const ok = await up(cookies.hari, 'vehicle', FIX.vehicle.v1, 'vehicle_document', PDF);
  const meta: any = await ok.json();
  check('upload by Operations Head -> 201 with checksum', ok.status === 201 && meta.sha256?.length === 64);
  const dl = await get(`/api/attachments/${meta.id}`, cookies.omar);
  const body = Buffer.from(await dl.arrayBuffer());
  check('download returns identical bytes with nosniff', dl.status === 200 && body.equals(PDF) && dl.headers.get('x-content-type-options') === 'nosniff');
  check('upload by Invoicing to a vehicle is 403', (await up(cookies.ines, 'vehicle', FIX.vehicle.v1, 'vehicle_document', PDF)).status === 403);
  check('spoofed file is 422', (await up(cookies.hari, 'vehicle', FIX.vehicle.v1, 'vehicle_document', Buffer.from('<html><script>1</script></html>'), 'x.pdf')).status === 422);
  const bina = await cookieFor('bina');
  check('another organisation gets 404 for our file', (await get(`/api/attachments/${meta.id}`, bina)).status === 404);
  check('Admin overview opens for Administrator only; Finance sees nothing of it',
    (await (await get('/admin', cookies.asha)).text()).includes('Set up the business') && !(await (await get('/admin', cookies.finch)).text()).includes('Set up the business'));
  for (const u of ['/bank', '/tally', '/settlements', '/invoices', '/collections', '/ledger', '/overdue', '/pods', '/billing', '/reports', '/archive', '/advances', '/trips']) {
    const h = await (await get(u, cookies.finch)).text();
    check(`${u} prints no "undefined" or "[object Object]"`, !/>undefined<|\bundefined\b(?![\w.(-])[^<]{0,3}<|\[object Object\]/.test(h.replace(/<script[\s\S]*?<\/script>/g, '')));
  }
  check('history import templates: Finance 200, Operations Executive 403; /history page opens for Finance only',
    (await get('/api/imports/template?master=historic_trips&format=csv', cookies.finch)).status === 200 && (await get('/api/imports/template?master=opening_balances&format=csv', cookies.omar)).status === 403
    && (await (await get('/history', cookies.finch)).text()).includes('Old trips (imported history)') && !(await (await get('/history', cookies.omar)).text()).includes('Old trips (imported history)'));
  check('template download works for Invoicing, 403 for Operations Executive', (await get('/api/imports/template?master=client&format=csv', cookies.ines)).status === 200 && (await get('/api/imports/template?master=client&format=csv', cookies.omar)).status === 403);
  // ---- Phase 2 ----
  const lrA = FIX.trip.lrA;
  const allow: Record<string, string[]> = {
    '/approvals': Object.keys(roles), '/trips': Object.keys(roles), [`/trips/${lrA}`]: ['ines', 'hari', 'finch', 'omar', 'asha', 'north'], [`/trips/${lrA}/print`]: ['ines', 'hari', 'finch', 'omar', 'asha', 'north'],
    '/trips/new': ['omar', 'hari', 'asha'], '/fleet/readings': ['hari', 'finch', 'omar', 'asha', 'north'], '/advances': ['hari', 'finch', 'asha', 'north'],
    '/settlements': ['finch', 'ines', 'asha'], '/overdue': ['finch', 'ines', 'asha', 'hari'], '/archive': ['finch', 'asha'], '/bank': ['finch', 'asha'], '/tally': ['finch', 'asha'], '/pods': ['finch', 'ines', 'asha', 'hari', 'north'], '/ledger': ['finch', 'ines', 'asha', 'hari'],
  };
  for (const [path, who] of Object.entries(allow)) for (const r of Object.keys(roles)) {
    const res = await get(path, cookies[r]); const html = await res.text();
    const okPage = res.status === 200 && !/Something went wrong|Not permitted/.test(html);
    check(`Phase 2 ${roles[r as keyof typeof roles]} GET ${path} ${who.includes(r) ? 'renders' : 'is refused'}`, who.includes(r) ? okPage : !okPage || res.status >= 400);
  }
  const money = async (r: string) => (await (await get(`/trips/${lrA}?tab=all`, cookies[r])).text());
  check('Operations Executive does not see revenue or margin', !/12,500\.00|2,500\.00/.test(await money('omar')));
  check('Finance sees quote components and the paid advance', /12,500\.00/.test(await money('finch')) && /SYNTHUTR0001/.test(await money('finch')));
  const batchId = (await (await get('/advances?view=sheets', cookies.finch)).text()).match(/\/advances\/([0-9a-f-]{36})/)?.[1] ?? '';
  check('Finance sees the sheet link', batchId.length === 36);
  const sheet = await get(`/advances/${batchId}?tab=all`, cookies.finch); const sheetHtml = await sheet.text();
  check('sheet shows masked payee only', sheet.status === 200 && /\*\*\*\*0001/.test(sheetHtml) && !sheetHtml.includes('000011110001'));
  const xl = await get(`/api/advances/${batchId}/export`, cookies.finch);
  check('Finance export is xlsx', xl.status === 200 && (xl.headers.get('content-type') ?? '').includes('spreadsheetml'));
  for (const r of ['ines', 'hari', 'omar', 'north']) check(`${roles[r as keyof typeof roles]} export is 403`, (await get(`/api/advances/${batchId}/export`, cookies[r])).status === 403);
  check('anonymous export is 401', (await get(`/api/advances/${batchId}/export`)).status === 401);
  const rohan = await cookieFor('rohan');
  const rt = await (await get(`/trips/${lrA}?tab=all`, rohan)).text();
  check('Invoicing scoped to Client B gets no BuildCo trip', /Not permitted/.test(rt) && !rt.includes('HARD-2027-001') && !(await (await get('/trips', rohan)).text()).includes('HARD-2027-001'));
  const pr = (await get(`/fleet/readings`, cookies.hari)); const prHtml = await pr.text();
  const proofId = prHtml.match(/\/api\/attachments\/([0-9a-f-]{36})/)?.[1] ?? '';
  check('operations can download a reading proof', (await get(`/api/attachments/${proofId}`, cookies.hari)).status === 200);
  check('Invoicing cannot download a reading proof', (await get(`/api/attachments/${proofId}`, cookies.ines)).status === 403);
  check('filtered trip list keeps the filter in drill-down links', /back=%2Ftrips%3Fstage%3Dissued/.test(await (await get('/trips?stage=issued', cookies.hari)).text()));
  // reload persistence
  const again = await up(cookies.hari, 'vehicle', FIX.vehicle.v1, 'vehicle_document', PDF);
  check('same proof can be listed after reload', (await (await get(`/masters/vehicle/${FIX.vehicle.v1}`, cookies.hari)).text()).includes('proof.pdf') && again.status === 201);
}
main().catch((e) => { console.error(e); failures++; }).finally(async () => { await closePool(); console.log(failures ? `\n${failures} FAILED` : '\nall smoke checks passed'); process.exit(failures ? 1 : 0); });
