# Phase 1 traceability

Source rules: `Transit_Desk_Starter_Pack/` (Operating Manual §1–6, `PHASE_01_PERMISSIONS_BASELINE.md`, Phase 1 prompt). "Ext" = extension/design choice not stated in the pack (see `decisions.md`).

| Requirement | Where implemented | Evidence |
|---|---|---|
| Versioned migrations, reset, seed | `db/migrations/00{1,2,3}*.sql`, `scripts/migrate.ts`, `scripts/seed.ts` | `npm run db:reset` applies all three; test DB rebuilt on every `npm test` |
| Server-side permissions, unspecified = denied | `src/lib/access.ts` (`can`, ability table from the baseline) | `tests/permissions.test.ts` (every role × ability matrix, denied-by-default) |
| DB isolation (RLS) | `003_…_rls.sql`, `app_org()`, non-bypass role `td_app` | permissions tests: cross-org reads/writes return nothing; direct SQL as `td_app` limited to org |
| Audit trail, append-only | `src/lib/audit.ts`, `audit_events`, trigger + revoked UPDATE/DELETE | permissions tests (update/delete rejected) |
| Private attachments | `src/lib/files.ts`, `api/attachments` | files tests + smoke (spoofed file 422, other-org 404, unauthenticated 401, `nosniff`) |
| Employee Master, invite-only sign-in | `employees.ts`, `auth.ts`, `login` | files-auth-work tests (single use, unknown email gets nothing, suspended/future/expired) |
| Effective-dated access revisions, assigned clients, manager scope | `employee_access_revisions`, `loadActor` | permissions tests (future start, expiry, revocation takes effect on next action) |
| Finance direct-acceptance limit | `access.ts` `advanceRouting` | tests: ≤ limit direct, > limit escalate, no limit escalate, zero not required |
| Work allocation; one-use edit authorisation | `work.ts` | files-auth-work tests (self-approval refused, second use refused, expiry) |
| Client Master incl. charge rules, mandatory switches (§2) | `masters/registry.ts` `client` | masters tests; browser check of validation + preserved input |
| Rate Master (§3), revisions, freeze after activation, no-current-rate flag, per-client list | `rates.ts`, `rate_lines`, `clients/[id]/rates` | rates tests (R1-A/R1-B gap at 1 Feb, 09:00 IST boundary, ambiguity, restrictions) |
| Place / Route / Driver / Vehicle (§4) | registry + eligibility checks in `eligibility.ts` | masters + rates tests (document validity inclusive, origin/destination-only places) |
| Vendor, Vendor Bank, fuel masters (§5); bank masked | `masters/vendor.ts`, `fuel.ts` | permissions test (mask vs reveal), diesel submit/review tests |
| Workflow Settings (§6) | `workflow.ts`, `settings` | masters tests (defaults, effective-dated revisions, advance resolution priority) |
| Save and set client rates | `MasterForm`, `actions.ts` | smoke + browser run (redirect to `/clients/<id>/rates?new=1`, line pre-linked to the client) |
| Archive / restore | `service.ts setArchived` | masters tests |
| Import: template, dry run, idempotent commit | `imports.ts`, `api/imports/template`, `ImportPanel` | imports tests (formula injection, unknown/archived/ambiguous refs, replay is a no-op, all-or-nothing) |
| Fixtures (BuildCo, RoadFleet, R1, V1, R1-A/B, Client B, V-FIX, Finch/Casey, Manager North, expired, suspended) | `src/lib/fixtures.ts` | seeded into dev and test DBs; used throughout tests |
| IST dates / UTC instants / integer paise | `time.ts`, `money.ts` | rates tests (UTC edge), money tests |
| Local/staging only, no live connectors | no outbound code; `outbox_emails` only | `grep` shows no network clients; mail is captured, never sent |
| Secrets template | `.env.example` | local/staging environment configuration template |
| Ext: reads open to all active roles; edit-request roles | `access.ts` | decisions D-01, D-02 |

## Closeout: revamp brief vs working Phase 1 (2026-12-21)
Tags: **OK** verified in this build · **EXT** scope extension (design choice) · **GAP** genuine gap, logged · **LATER** deliberately not built in Phase 1.

| Revamp item | Status | Notes |
|---|---|---|
| Navy nav, light workspace, teal actions (tokens `#122738`, `#edf3f6`, `#087c71`) | OK | `globals.css`; visible focus ring added; current-scope chip in the top bar (EXT) |
| Narrow-screen layout | OK | nav stacks, tables scroll inside their block; no page overflow at 390 px (`docs/evidence/narrow-*`) |
| Readable errors, typed input kept | OK | journey 1 |
| Sign-in and invite states | OK (local adapter) | invalid/used link message; revoked access sends the user back to sign-in |
| Master load order | OK | import page lists order; imports resolve references by name and block unknown/archived/ambiguous |
| Import preview New/Update/Duplicate/Blocked, row-error download | Partly | New/Duplicate/Blocked and CSV download added; **Update is not supported** (G-01) |
| Import of Places, Petrol Pumps, Diesel Rates, rights/assignments, dated charge rules | GAP | Places, Routes, Drivers, Vehicles, Clients, Vendors, Rate lines import. Petrol pumps are Finance-only import via registry; diesel rates, rights and assignments are intentionally not importable (D-15); dated charge rules not modelled (G-02) |
| Source file, row mapping, owner, history for imports | OK | `import_batches`/`import_rows` + audit; original file bytes are **not** retained (G-05) |
| Vendor KYC, contacts history, GST effective history | GAP | single GST effective date; no KYC status or multiple contacts (G-03) |
| Dated petrol-pump discount | GAP | one value per pump (G-04) |
| Beneficiary details with evidence | OK | encrypted number, leading zero kept, Finance-only proof upload |
| Vendor placement review with reason | OK | journey 2 |
| Rate effective dating (trip dates vs IST activation) | OK | R1-A/R1-B tests; rate list shows scheduled/active |
| Per-role Work entry point | LATER | Phase 2 |
| Filters surviving drill-down | GAP (minor) | list search is not carried into the detail back-link (G-06) |
| LR issuance, trip pricing, advances/payout, diesel-to-advance calculation, 95% cement cap, toll/unloading actuals, POD/invoicing/collections, settlement, bank matching | LATER | Phases 2–4. Open contract details: 95% cap basis, actuals treatment, extra credit-start bases, ageing wording, bank/document layouts |
| Company master data loaded from workbooks | NOT DONE | no workbook available here; fixtures prove behaviour only. Seed totals (synthetic): 2 orgs, 12 employees, 3 clients, 4 vendors, 5 vehicles, 5 rate lines |

## Revamp alignment (second pass, 2026-12-21)
Closes G-01 to G-06 from the first closeout (except where noted). Tests: `tests/revamp.test.ts`; screens: `docs/evidence/r*.png`.

| Revamp item | Status | Where |
|---|---|---|
| Route map: `/sign-in`, `/`, `/masters/:type`, `/imports/:batch`, `/admin/access`, `/admin/work-allocation`, `/admin/settings` | OK | old addresses redirect (`next.config.mjs`); `/work` as an *assigned queue* is `/` |
| Role-based short Work view, each total opens its list | OK | `(app)/page.tsx` + shared `WORK_FILTERS` (test: dashboard and list share one definition) |
| Top bar: navigation, search, current scope | OK | `Shell.tsx`, `/search` (names only) |
| Setup dependencies screen | Removed | nothing linked to it; each master list is opened from the sidebar |
| Import: New / Update / Unchanged / Duplicate / Blocked | OK (G-01 closed) | `imports.ts` update by `legacy_id` |
| Import: row-error download, source file kept, owner, row mapping, reconcile counts | OK (G-05 closed) | `/imports/:batch`; source stored as private attachment |
| Import: placeholder dates, formulas, leading zeros, ambiguous/archived references | OK | blocked with a reason per row |
| Import of Diesel Rates / rights and assignments | NOT BUILT by design | D-23 |
| Vendor KYC (status, evidence, reviewer), PAN, secondary contact | OK (G-03 closed) | migration 004, `setKyc`, vendor page |
| GST effective history | OK | derived from append-only revisions (`gstHistory`) |
| Dated petrol-pump discount | OK (G-04 closed) | `petrol_pump_discounts`, `pumpDiscountOn` |
| Dated client charge policy | OK (G-02 closed for storage and lookup) | `client_charge_policies`, `chargeRulesOn`; not importable; trips consume it in Phase 2 |
| Filters survive drill-down | OK (G-06 closed) | `?back=` carries search, status, page and work filter |
| Upload progress, inline errors | OK | `UploadForm` |
| Keyboard: skip link, visible focus, current-page marker | OK | verified first Tab = "Skip to content"; no full screen-reader pass |
| Phone layout | OK | nav becomes a scrolling strip; no page overflow at 390 px on 7 screens |
| Typed values survive errors in inline panels | OK (defect found and fixed) | `ActionForm` |
| Export scope and confidentiality | OK | CSV only; bank values excluded; audited |
| Excel export, in-app reminders, return reasons beside fields, trip/LR/advance/billing/settlement screens | LATER | Phases 2–4 |

## Phase 2
| Requirement | Code | Tests |
|---|---|---|
| Requisition, mandatory switches, goods | `trips.ts` cleanTripInput/validateForSubmit | phase2.test (requisition validation) |
| Pre-loading checks | `eligibility.ts` via `trips.ts` | phase2.test, rates.test |
| Approval, maker/reviewer, missing trip, LR issue | `trips.ts` | phase2.test |
| Quote, rates, charges, 95% hold | `pricing.ts`, `rates.ts` | phase2.test, rates.test |
| Advance, diesel, approval chain | `advances.ts` | phase2.test |
| Sheet, checker, export, UTR | `advances.ts`, `/api/advances` | phase2.test, smoke, browser |
| Fixed readings | `readings.ts`, `files.ts` | phase2.test |
| Owner decisions D-01..D-23 | `access.ts`, `rates.ts`, `imports.ts`, `work.ts` | decisions.test, permissions.test |
| Work queue totals = destination counts, filters, empty state, return | `src/app/(app)/page.tsx`, `advances/page.tsx` | `scripts/browser.ts` journey 1 (10/10 repeats) |
| Contract-rate cost above 95% within revenue; percent-of-revenue cap | `pricing.ts` | phase2.test (vendor cost) |
| LR counter under two concurrent connections | `trips.ts nextSeq` | phase2.test (LR numbering under concurrency) |
| Browser journeys: trip issue/print, ₹7,000 chain, batch/UTR, diesel-only, readings, return/resubmit, out-of-scope Manager, keyboard/390 px | pages, actions-p2 | `scripts/browser.ts` via `scripts/e2e.sh` |
| Delivery, exceptions, TAT vs POD TAT, POD status machine, eligible month, corrections | `delivery.ts`, `TripBilling.tsx` | phase3.test (POD/delivery), browser journey 9 |
| Adjustments, Q6 gate, duplicate-unloading guard, stable event keys | `adjustments.ts`, `collections.ts postAdjustmentCredit` | phase3.test (adjustments) |
| Invoice create/approve/reject/submit, 100-LR cap, one active reservation (DB index), frozen snapshot, due date | `invoices.ts`, migration 007 | phase3.test (worked example, 100 v 101, concurrency, rollback), browser journey 9 |
| Receipts (bank + TDS), idempotent replay, over-allocation, reversal, bank-matching feed | `collections.ts`, migration 007 triggers | phase3.test (receipts, race), smoke |
| Queues, bands, party ageing, sales/margin, reminders | `reports.ts`, `/billing`, `/reports`, `/collections` | phase3.test (boundaries 0/10/11/20/21/30/31), browser journey 10 |
| Excel exports (stable ids, text identifiers, formula-safe, scoped) | `xl.ts`, `/api/reports/[kind]` | phase3.test (export), smoke (403/401/200) |
| New abilities (deny by default) | `access.ts` | permissions.test |

## Phase 3 closeout (2026-12-22): owner map P3-01..16
| Owner row | Code | Tests |
|---|---|---|
| P3-01..03 Billing records delivery and accepts POD; Route Delivery TAT; client-only soft/hard; 7-day cap; forecast labelled | `delivery.ts`, `access.ts`, `TripBilling.tsx`, route panel | phase3.test (POD), closeout.test (forecast), browser journey 9 |
| P3-04 rollover to next open month; 45-day cutoff from actual delivery; vendor F&F forfeiture record | `delivery.ts reviewPod`, migration 008 (`settlement_months`, `vendor_forfeitures`) | closeout.test (day 45/46, delayed recording, no delivery, closed month) |
| P3-05 Billing → Finance verify → Admin approve; separate payment fact | `adjustments.ts` | phase3.test (adjustments, Q6, extra approval/payment) |
| P3-06..08 maker/approver, same GSTIN, FY series, GST snapshot | `invoices.ts`, Billing Settings | phase3.test (worked example), closeout.test (GSTIN, series reset, no gap, client GST) |
| P3-09 client-recorded date starts credit days | `invoices.ts recordClientDate` | phase3.test (10 Feb sent, 12 Feb client, due 14 Mar), browser journey 9 |
| P3-10 bank + TDS, short pay open, idempotency | `collections.ts` | phase3.test (receipts, replay conflict, race) |
| P3-11 notes, separate series, ledger once | `collections.ts`, `ledger.ts` | closeout.test (CN/DN series, ledger sign), phase3.test (duplicate credit) |
| P3-12/13 bands 0–10/11–30/31–45/46+; due today, 1–10/11–20/21–30/31+, unsent/client-date-missing | `reports.ts` | phase3.test (boundaries, queues) |
| P3-14 reminders and 3-day escalation | `reminders.ts` | phase3.test (reminders) |
| P3-15/16 April–March, same-elapsed-day comparator, margin after finalisation, report grants | `reports.ts`, `access.ts` | closeout.test (FY, 29 Feb, margin pending/available/restricted), permissions.test |
| Phase 4 handoff reconciliation | `delivery.ts eligibilityHandoff`, `ledger.ts`, `bankMatchingFeed` | closeout.test (handoff example) |

## Phase 2 alignment (2026-12-22)
| Rule | Code | Tests |
|---|---|---|
| Contract-type advance %, per-trip limit, full payment | `workflow.ts`, `advances.ts tripRouting` | alignment.test, phase2.test |
| Payee separate from billing vendor | `advances.ts setAdvancePayee` | alignment.test |
| Base-freight cap, Admin exception | `pricing.ts`, `trips.ts approveCapException` | phase2.test |
| Fixed vendor amount | `trips.ts approveFixedAmount` | phase2.test |
| Existing UTR for missing trip | `advances.ts linkExistingUtr` | alignment.test |
| Reporting managers, escalation, creation rights | `trips.ts`, Employee Master | alignment.test, phase2.test, smoke |
| Pump-rate gate | `fuel.ts pumpRateGate` | alignment.test |
| LR `ADV/FY/0001`; invoice series reset on FY close | `trips.ts`, `invoices.ts closeFinancialYear` | closeout.test |
| Scheduled reminders, 3-day escalation | `reminder-runner.ts`, `scripts/run-reminders.ts` | alignment.test, CLI run |
| Access Levels: view / export / margin / vendor payments | `access.ts`, `/api/reports/[kind]` | alignment.test, permissions.test, smoke |
| Settlement inputs for a trip | `settlement-inputs.ts` | alignment.test (reconciliation) |

## Phase 4A vendor settlement (2026-12-22)
| Requirement | Code | Tests |
|---|---|---|
| Preview with exclusion reasons | `settlements.ts collect/previewSettlement` | settlement.test (preview) |
| Balance, TDS, onboarding recovery, GST split, beneficiary vs billing vendor | `settlements.ts compute`, migration 010 | settlement.test (RECONUTR0001) |
| Prepare / approve / freeze / no duplicates | `prepareSettlement`, `approveSettlement`, `freeze_settlement` trigger, partial unique indexes | settlement.test |
| Non-GST payment, GSTR-2B verification, GST payment, hold | `recordBasePayment`, `verifyVendorGst`, `recordGstPayment`, `placeHold` | settlement.test, browser journey 11 |
| Ledger once, margin feed, overdue feed | `postLedger`, `settlement_finalisations`, `overdueVendorBalances` | settlement.test, smoke |
| Closed-month rollover | `closeSettlementMonth`, `reviewPod` | settlement.test |

## Phase 4B overdue alerts, retention and archive (2026-12-22)
| Requirement | Code | Tests |
|---|---|---|
| Popup sections, due boundary, exceptions, holds | `overdue.ts`, `OverduePopup.tsx`, dashboard | phase4b.test, browser journey 12 |
| Acknowledge (stays visible), adjustment propose/approve/reverse, partial payment, scope, export | `acknowledgeOverdueItem`, `resolutions.ts`, `/api/reports/overdue` | phase4b.test, smoke |
| Old FY, 15-month window, Retrieve History | `retention.ts`, invoices and settlements pages | phase4b.test |
| Archive prompt, package, verify, approve removal, dry run | `archive.ts`, `/archive`, migration 011 | phase4b.test |
| Windows on trips, PODs, receipts, ledger; period reports complete | `retention.ts windowSql`, `history.ts`, `/pods`, `/ledger`, `/trips`, `/collections` | phase4b-retrieval.test |
| Retrieve LR and ledger from archive or backup; opening-balance carry-forward and reconciliation | `retrieveLr`, `retrieveLedger`, `cleanupDryRun`, migration 012 | phase4b-retrieval.test |
| Dashboard, drill-down, export and vendor-ledger permissions agree | `access.ts`, `overdue.ts` | phase4b-retrieval.test (matrix) |

## Phase 4C HDFC and Tally (2026-12-22, synthetic templates)
| Requirement | Code | Tests |
|---|---|---|
| Vendor overdue queue is its own grant; Billing keeps settlement prepare/detail | `access.ts overdue.vendor`, `overdue.ts`, `settlements.ts`, popup, API, export | phase4b-retrieval.test (matrix), smoke |
| HDFC preview, validation, batch total reconciliation, audit | `bank.ts`, `/bank`, migration 013 | phase4c.test |
| File generation separate from payment recording | `generateBankBatch` vs `recordBasePayment`/`recordGstPayment`, `reconcileBatch` | phase4c.test |
| Tally voucher mapping, no duplicate export, audit | `tally.ts`, `/tally`, migration 013 | phase4c.test |
| Vendor balance survives archival | `cleanupDryRun` | phase4b-retrieval.test |

## Final closeout additions (2026-12-22)
| Requirement | Code | Tests |
|---|---|---|
| HDFC maker/checker, frozen snapshot, revalidation, advance lines, diesel out, LR detail | `bank.ts`, `/bank`, migration 014 | phase4c.test, browser journey 13 |
| Tally accepted/rejected, replay-safe, no cancel after acceptance, month vs sample | `tally.ts`, `/tally/[id]`, migration 014 | phase4c.test, journey 13 |
| Hosted email links, public-URL safety | `mailer.ts`, `actions.ts` | mailer.test |
| Private object storage (S3-compatible) | `objectstore.ts`, `files.ts`, `bank.ts`, `tally.ts`, `archive.ts` | objectstore.test (SigV4 vector, fake endpoint) |
| Encrypted archive | `archive.ts` | phase4b-retrieval.test |
| Mixed-target / reset / pooler guards, preflight | `db-target.ts`, `migrate.ts`, `run-reminders.ts`, `scripts/staging-preflight.ts`, migration 015 | hosted-guards.test |
| Reminder boundary after three days | `reminders.ts` | alignment.test |

## Unified revamp, slice 1
| Requirement | Where implemented | Evidence |
|---|---|---|
| Role-aware Work first screen; each count opens the list it counts | `src/app/(app)/page.tsx` | browser journey "Work queue" (55 totals, 5 roles) |
| Narrow-screen menu, account menu, keyboard close | `Shell.tsx`, `SideNav.tsx`, `globals.css` | journey "Record tabs and mobile menu" |
| Record page with Overview / Dispatch & POD / Advances / Billing & Settlement / History as stable URLs; role-limited content | `trips/[id]/page.tsx`, `TripBilling.tsx` | same journey; smoke reads `?tab=all` as every role (Executive sees no revenue/margin) |
| Linked invoice and settlement from the trip, scoped | `trips/[id]/page.tsx` | D-UX-02 |
| POD-hold notice on the Trips list, actor-scoped | `trips/page.tsx`, `podhold.ts` | D-UX-06; `tests/workflow-gates.test.ts` (redaction) |
| Downloads not prefetched | `<a>` links | console-error views 22 → 2 (`docs/evidence/revamp/*/matrix.json`) |
Handoff, matrix and open items: `docs/handoff/revamp-slice-1.md`.

## Unified revamp, slice 2
| Requirement | Where implemented | Evidence |
|---|---|---|
| Advance list/sheet around next action, decision status, bank vs diesel; allocations and history behind tabs | `advances/page.tsx`, `advances/[batch]/page.tsx`, `ADVANCE_WAITING` | journeys "Independent batch…", "Changed pages…" |
| Exact LR / POD link from advance and trip; one reason when Billing cannot proceed | `trips/[id]/page.tsx`, `blockerTab` | "Whole chain, one record" (Blocked → Fix it → Advances tab) |
| Billing queues Ready / Blocked / Awaiting Finance approval / Awaiting client-booked date | `lib/reports.ts`, `billing/page.tsx` | `tests/workflow-gates.test.ts`, journey |
| Invoice list/prepare/detail; issued invoice and client-ledger posting on one trail | `invoices/page.tsx`, `new/page.tsx`, `InvoiceForm.tsx`, `[id]/page.tsx` | journey asserts one `inv:<id>` entry and the trail/Ledger tab |
| Concurrent trip-creation under the ₹1,00,000 hold | `tests/concurrent-hold.test.ts` | D-UX-12 |
| Single record to closure with part receipt + TDS and balance still visible | `trips/[id]/page.tsx`, journey | "Whole chain, one record" |
| React #418 | root cause (form in `<p>`) fixed | D-UX-13; raw-HTML scan in `scripts/screens.ts` |
Handoff: `docs/handoff/revamp-slice-2.md`.

## Unified revamp, slice 3
| Requirement | Where implemented | Evidence |
|---|---|---|
| Collections views: awaiting client-booked date, open, overdue, completed receipts | `collections/page.tsx` | journey "Whole chain" (views), matrix |
| Outstanding and next action first on the invoice; bank, TDS, certificate, remaining together; exact ledger reconciliation | `invoices/[id]/page.tsx`, `collections/ReceiptForm.tsx` | journey: TDS flag, review, "matches the open balance" |
| Each LR eligible/blocked with reason and fix link; distinct preview, preparation, approval, net, GSTR-2B, GST | `settlements/page.tsx`, `settlements/[id]/page.tsx` | journeys "Vendor settlement", "Whole chain" |
| Trip closure panel; closed but client owes stays in Collections | `trips/[id]/page.tsx`, `getTrip().progress` | journey "Whole chain" |
| 390 px cards, scroll-contained reconciliation | `globals.css` (`table.stacked`, `.scrollx`) | 636-view capture: 0 overflow |
Handoff: `docs/handoff/revamp-slice-3.md`.

## Unified revamp, slice 4
| Requirement | Where implemented | Evidence |
|---|---|---|
| Role next actions first; approvals, POD, ready, overdue receipts, settlement holds; exact drill-downs; carousel for optional summaries | `(app)/page.tsx`, `components/Carousel.tsx`, `/settlements?view=holds`, `/fuel?filter=awaiting_me` | journey "Dashboard: every card opens the exact list it counts…" |
| Calendar: agenda on mobile, month on desktop; planned, expected, actual, POD, payment dates; links to sources; no invented due date | `lib/calendar.ts`, `(app)/calendar/page.tsx` | journey "Calendar: dates match source records…" |
| Already-settled LR opens its settlement | `lib/settlements.ts` (`settlement_id`), `settlements/page.tsx` | journey "Already-settled LR opens its own settlement…" |
Handoff: `docs/handoff/revamp-slice-4.md`.

## Unified revamp, slice 5 (Finance path)
| Requirement | Where implemented | Evidence |
|---|---|---|
| Bank: attention first, reasons and authorised links, batch tabs, file vs payment, synthetic label, supported types | `lib/bank.ts` (`bankAttention`, `BANK_PAYMENT_TYPES`, `BATCH_LABEL`), `(app)/bank/page.tsx`, `(app)/bank/[id]/page.tsx` | `tests/slice5.test.ts`; journeys "Whole chain…" (6a), "HDFC batch and Tally…", "Finance screens…" |
| Tally: period, exportable, blockers with source links, preview/past/cancelled tabs, verifiable statuses | `lib/tally.ts` (`blockers`, `tallyStatusLabel`), `(app)/tally/page.tsx`, `(app)/tally/[id]/page.tsx` | `tests/slice5.test.ts`; journeys "Whole chain…" (9), "HDFC batch and Tally…" |
| Ledger: find party, period, opening/movements/closing, entry details and links | `lib/ledger-detail.ts`, `(app)/ledger/page.tsx` | `tests/slice5.test.ts`; "Whole chain…" (9) compares closing to the database sum |
| Reports by task, as-of/scope/filters, drill-downs, export parity, independent grants | `(app)/reports/page.tsx`, `listInvoices`/`listTrips` `from`/`to`/`vendorId`, invoices and trips filter notes | `tests/slice5.test.ts`; journeys "Reports: a headline figure…", "Finance screens…" |
Handoff: `docs/handoff/revamp-slice-5.md`.

## Unified revamp, slice 6 (Admin, access, Masters, CSV, inbox, Archive)
| Requirement | Where implemented | Evidence |
|---|---|---|
| Admin landing: set up, staff and access, exceptions, exact links | `(app)/admin/page.tsx`, `components/AccessTabs.tsx`, `(app)/admin/access/{roles,managers}/page.tsx` | "Admin and Masters" journey (card counts vs rows) |
| Settings grouped with who/when/history | `(app)/admin/settings/page.tsx` | "Settings" journey |
| Admin-managed username and password, reset, lockout, session revocation, last Admin | `db/migrations/023_admin_credentials.sql`, `lib/credentials.ts`, `lib/employees.ts`, `LoginForm.tsx` | `tests/slice6-credentials.test.ts`; "Staff credentials" journey |
| Masters by work, tabs, prerequisites | `(app)/masters/page.tsx`, `(app)/masters/[entity]/[id]/page.tsx` | "Admin and Masters" journey |
| CSV on each screen, coverage matrix | `lib/import-coverage.ts`, `(app)/imports/page.tsx`, import links on Masters and Trips | existing `imports`, `daily-import`, `history-import` tests |
| One inbox | `(app)/notifications/page.tsx` | "Inbox, Archive and Import guide" journey; `notifications` tests |
| Archive guide and read-only retrieval | `(app)/archive/page.tsx`, `archiveRetrieveAction` | `phase4b-retrieval` tests; journey above |
Handoff: `docs/handoff/revamp-slice-6.md`.

## Slice 7 (email-code sign-in, CSV-to-closure acceptance, clean environment)
| Requirement | Where implemented | Evidence |
|---|---|---|
| Email code leads; password and Google off by default | `lib/signin-methods.ts`, `sign-in/page.tsx`, `LoginForm.tsx`, `actions.ts` | "Gate 1" journey; clean-environment check |
| Admin adds staff with role, scope, reporting manager | `EmployeeForm.tsx`, `admin/access/new`, `saveEmployee` | "Gate 1" journey; acceptance run |
| Administrator password denial, no revival | `lib/credentials.ts` | `tests/slice6-credentials.test.ts` (regression) |
| Mail test adapter | `lib/mailer.ts` (`mailMode`) | `tests/mailer.test.ts`; "Gate 1" journey reads the outbox |
| CSV masters, daily indents, history, opening balances on a fresh database | `scripts/accept.sh`, `scripts/acceptance.ts`, batch page row links | `docs/evidence/slice7/acceptance.json` |
| Imported indent to operational closure, reconciled | `scripts/acceptance.ts` (`chain`, `reconcile`) | same |
| Fresh install, upgrade from 001-020, clean environment | `scripts/clean-rehearsal.sh`, `clean-env-check.ts`, `migrate.ts --up-to` | `docs/evidence/slice7/onboarding-*.json` |
Handoff: `docs/handoff/revamp-slice-7.md`.


## Access control revamp (D-ACC-1, D-ACC-2)
Migration 025; `src/lib/access.ts` (`can` reads overrides), `src/lib/access-admin.ts`, `src/lib/ability-catalogue.ts`, `src/app/actions-access.ts`; screens `/admin/access/roles` (presets), `/admin/access/[id]` (Reports to, What this person can do), `/admin/access/managers` (tree). Tests: `tests/access-control.test.ts`, browser journey "Access control".
