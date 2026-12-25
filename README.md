# Transit Desk — Phase 1 (foundation, access, master data)

Local/staging only. Node 24, PostgreSQL 14+.

```
npm install
cp .env.example .env.local      # then fill APP_SECRET and BANK_ENC_KEY (32-byte hex) – never commit
npm run db:local:start          # local Postgres on :54329 (databases transit_desk, transit_desk_test)
npm run db:reset && npm run db:seed
npm run build && npm start      # http://localhost:3100  (dev: npm run dev)
```
Sign in with a fixture email (e.g. `ines@example.test`); with `SHOW_DEV_LINKS=true` the sign-in link is shown on screen. Nothing is emailed.

Checks: `npm run lint`, `npm run typecheck`, `npm test`, `npm run smoke` (needs the server running).
Create an Administrator on a fresh database: `npm run admin:grant -- <org-code> <employee-code> <work-email> "<Full Name>"`.

Docs: `docs/decisions.md`, `docs/traceability.md`, `docs/handoff/phase-01.md`.

## Test isolation
`npm test` always uses the `transit_desk_test` database and `.storage-test`. If a shell `DATABASE_URL` points anywhere else the run refuses to start (guard in `tests/global-setup.ts`), so it cannot reset a development database. Scripts read `.env.local` only when run directly (`npm run db:*`, `admin:grant`), never when imported.

## Isolated end-to-end run
`bash scripts/e2e.sh all` (or `npm run e2e`) builds the app, resets and seeds its own `transit_desk_e2e` database with `.storage-e2e`, starts it on port 3101 and runs the HTTP smoke and the Playwright browser journeys (`scripts/browser.ts`, headless Chromium from the Playwright cache). `BROWSER_REPEAT=n` repeats the journeys, `BROWSER_ONLY=text` selects one, `SKIP_BUILD=1` reuses `.next`, `BROWSER_DEBUG=n` prints page text on failure. It never touches the development database. If Chromium is missing: `npx playwright-core install chromium`.

## Phase 2 (trips, LR, quote, advances)
Screens: `/work`, `/trips`, `/trips/new`, `/trips/:id`, `/fleet/readings`, `/advances`, `/advances/:batch`. Migration `006_phase2.sql`; fixtures add LR-A, LR-B, a Client B trip and V-FIX readings. All payments are synthetic records. See `docs/handoff/phase-02.md` and `docs/decisions.md` (D-P2-*).

## Phase 3 (delivery, POD, billing, collections, reporting)
Synthetic data only. "Billing Executive" = the Invoicing role. Pages: `/billing` (POD & billing queues, ageing), `/invoices`, `/collections`, `/reports`, and the Delivery & POD panel on each issued trip. Excel exports live under `/api/reports/*` and use the same scope as the pages. Rules, owner-pending defaults and Phase 4 linkage: `docs/handoff/phase-03.md` and `docs/decisions.md` (D-P3-*). `npm run e2e` and `npm run browser` now include the Phase 3 smoke checks and journeys.
