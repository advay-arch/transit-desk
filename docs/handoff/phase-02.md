# Phase 2 handoff — trips, LR, quote, advances, sheets, synthetic UTR (2026-12-21)

Local and staging only. Synthetic data. No bank API, no real payment, no deployment, no git commit (not authorised).

## What was built
Migrations 005 (owner decisions) and 006 (trips, trip_events, lr_sequences, advances, advance_events, reimbursable_actuals, advance_batches/rows, advance_payments, payment_allocations, fixed_readings; RLS, append-only history, DB trigger making an issued trip immutable).
Libs: `trips.ts` (requisition → trip → final review → LR; missing-trip path), `pricing.ts` (quote), `advances.ts` (request, approval chain, sheets, checker, export, UTR, recovery info), `readings.ts`.
Screens: `/work`, `/trips`, `/trips/new`, `/trips/:id` (+`/print`), `/fleet/readings`, `/advances`, `/advances/:batch`, `/api/advances/:batch/export`.

## Linkage data for later phases (stable fixture ids)
| Item | Id / value |
|---|---|
| LR-A | trip `70000000-0000-4000-8000-000000000001`, hard copy `HARD-2027-001`, system LR `TD-000001`, trip `TRIP-000001`. Revenue ₹12,500, vendor cost ₹10,000, margin ₹2,500. Advance ₹7,000 (diesel 30.00 L × ₹95 = ₹2,850; cash ₹3,000, FASTag ₹500, unloading ₹500, bhatta ₹150), bank ₹4,150, pump discount ₹60 tracked separately. Chain Finance→Manager→Admin→Finance, checked sheet, one synthetic payment UTR `SYNTHUTR0001`. |
| LR-B | `…0002`, `HARD-2027-002`, `TD-000002`: ₹8,000 / ₹6,000, 90% = ₹5,400, advance accepted, waiting for a sheet. |
| Client B trip | `…0003`, `HARD-2027-003`, `TD-000003`: 10 t × ₹800/₹600, ₹5,400 at 90%, no advance yet. Different client, outside BuildCo's invoice. |
| V-FIX readings | vehicle `10000000-0000-4000-8000-000000000002`, 2027-02-02, 10,000→10,300 = 300 km, two proofs. |
| Recovery | `recoveryInfo(tripId)` returns total advance, diesel, bank part, bank paid, discount, LR and hard-copy ids. |
Invoicing must group by client; Client B must not join BuildCo's invoice.

## Verified results (this session, actual runs)
- `npm run lint` and `npm run typecheck`: clean.
- `npm test`: see final report for the last count (170 passed at the last full run before the UI/smoke additions; no test changed afterwards).
- `npm run build`: OK. `npm run smoke` (six roles, incl. Phase 2 pages, masking, export and download denial): all passed.
- Browser (Playwright, production build): requisition with client-driven fields, suspended-vendor reason beside the vehicle field, form values kept after error, manager approval, final approval and LR issue, print (labelled sample), executive hides revenue, ₹6,999.99 refused, escalated advance through Manager/Admin/Finance, sheet, preparer blocked from verifying, checker verify with masked payee, mismatched amount refused, grouped payment with one UTR, Finance export 200, 390 px no overflow on six pages, skip link first, filter retained on return.

## Closeout verification (2026-12-21, clean copy, own cluster on 54339; details in `docs/phase-02-closeout.md`)
`npm ci`; lint clean; typecheck clean; dev-DB guard refuses `transit_desk`; `npm test` 10 files, **171/171**; production build; six-role HTTP smoke: all passed; browser suite (`scripts/browser.ts`, 8 journeys) **3 consecutive runs, 24/24**; Work-queue journey alone 10/10 on a fresh database. Reported earlier (not re-run as such): the ad-hoc Playwright run listed above.

## Not done / limits
- Clean-copy rehearsal and the browser journeys for diesel-only receipt, reading upload, return path and out-of-scope Manager are now done (see closeout). Still open: consignment-note layout and artwork, screen-reader pass, raw forged server-action requests, D-P2 answers.
- Goods rows, mandatory fields etc. are validated; there is no autosave, only "Save draft".
- Bank-file/payment-gateway integration, WhatsApp/email, and monthly-rental costing are out of scope (Phase 4).
- Sheet export masks account numbers; if Finance needs full numbers in the file that is a decision for review.
- Pending owner confirmations: D-05 interpretation, D-P2-01..09, the 95% basis, the manual-diesel policy, the consignment-note layout.
- Carried from Phase 1: master upsert is built; full KYC is built (Finance-verified); source-workbook retention is built for imports. The live company workbook has not been loaded.

## Outcomes
- Local Phase 2: verified as above; **owner sign-off pending** (D-P2-01, 02, 03 and the D-05 reading).
- Staging readiness: not assessed (no staging environment, deployment not authorised).
- Production readiness: **not ready** — synthetic data only, no integrations, open owner decisions.
Stopped at the Phase 2 gate.
