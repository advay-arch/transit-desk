# Slice 7 handoff (2026-12-27): email-code sign-in, CSV-to-closure acceptance, clean Advay environment

Synthetic data only. Everything here ran locally on isolated databases (`transit_desk_accept`, `_clean`, `_upgrade`, `_fresh_ref`) and separate storage. Nothing was committed, pushed, deployed or migrated on a hosted database. The one hosted action was a **read-only inspection** of the staging target (§5). Evidence files: `docs/evidence/slice7/` (`acceptance.json`, `records.json`, `onboarding-fresh.json`, `onboarding-upgrade.json`). They contain no code, password or token.

## 0. Release status, kept separate
| Track | State |
|---|---|
| **Local verification (this tree)** | **Passed**: lint, typecheck, 342 unit tests, smoke, 31 browser journeys × 3 runs (93/93), the acceptance run, the clean-environment rehearsals and the clean-copy rehearsal (§7). |
| **Staging verification** | **Not done / Blocked.** The hosted database holds migrations 001–020 and no organisation (§5). 021–023 are not applied (needs the owner connection and your separate authorisation). No hosted sign-in, mail or onboarding check was possible. |
| **Owner sign-off** | **Pending** for Phases 2–4C and for this slice. |
| Official HDFC template | Open. Output stays labelled "SYNTHETIC HDFC TEMPLATE v0 – NOT FOR BANK UPLOAD". |
| Tally import format and ledger mapping | Open. Mapping stays `SYNTHETIC_MAP`. |
| Settings second approver | Open. Settings have audit and effective dates only (D-ADM-6). |
| Screen-reader pass (VoiceOver/NVDA) | **Not run** (§8). |

## 1. Gate results
| Gate | Result | Evidence |
|---|---|---|
| **1 Admin creates staff; employee signs in by email code** | **Passed with the mail TEST adapter. Real inbox delivery: Blocked.** | §2 |
| **2 CSV imports produce usable records** | **Passed** (with the exceptions listed in §3.4) | §3 |
| **3 One imported indent to operational closure** | **Passed** | §4 |
| **4 Clean Advay environment** | **Passed locally (fresh and upgrade). Hosted target: inspected, nothing to clean; hosted sign-in and onboarding Blocked.** | §5 |

## 2. Gate 1: sign-in
**Built.** Email code leads the sign-in page. Password and Google are off unless `SIGNIN_PASSWORD=true` / `SIGNIN_GOOGLE=true` (D-SEC-1); with password off, the Admin People page offers no username/password card and the password action refuses. The new-person form takes email, role, assigned clients, manager scope and a **reporting manager**.
**Tested.**
- Browser journey "Gate 1" (runs in every full run): Admin adds an employee with role, client scope and reporting manager; the manager appears on the managers page; a separate session shows no password or Google option; an address nobody added gets the **identical reply and no mail**; a wrong code is refused; a resend replaces the older code (the old one is refused); the right code lands in the **Work** queue with no Admin menu; a used code cannot be used again in a fresh session; **removing access ends the open session at once and no further code is sent**.
- Acceptance run on a fresh database: the bootstrapped Admin and six staff (Executive with a reporting manager, Manager scoped to region North, Operations Head, two Finance Heads, Invoicing) each sign in by emailed code and land in their own queue.
- Unit tests (existing, re-run): expired, wrong (five guesses burn the code), reused, newer code replaces older, five codes per 15 minutes, inactive and unknown addresses get nothing, a deactivated user's session is cut, last active Administrator cannot be demoted or switched off.
- New regression test (`tests/slice6-credentials.test.ts`): an existing credential row cannot sign in once the person is an Administrator, the old password stays dead after a later demotion, and an authorised reset makes it usable again (D-SEC-2). The only supported route into Administrator is the owner scripts (`bootstrap-admin`, `grant-admin`); the in-app role change cannot reach it.
**OTP delivery result, recorded separately.**
- Test adapter (`MAIL_ADAPTER=test`, writes to `<STORAGE_DIR>/mail-outbox`): **Passed**. This is not a real inbox.
- Real inbox: **Blocked.** Missing locally and unset in `.env.local`: `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (approved sender), `APP_BASE_URL` (https), and an authorised test inbox address from you. Nothing was sent anywhere.
**Found on the staging settings:** `.env.local` has `SHOW_DEV_LINKS=true`, which prints the sign-in code on the page. That must be unset for Advay. `npm run preflight` already fails on it and now also fails on a set `MAIL_ADAPTER`, `SIGNIN_PASSWORD` or `SIGNIN_GOOGLE`.

## 3. Gate 2: CSV
### 3.1 Exact CSVs, required columns, approvals (downloaded from `/api/imports/template?master=…&format=csv`)
| CSV | Uploader (ability) | Required columns | Approval |
|---|---|---|---|
| client | Invoicing | name, credit_days, credit_start, pod_mode, vendor_cost_mode | Invoicing upload waits for a Finance Head to approve the batch |
| place | Operations Head | name, state, allowed_as | none; applied on commit |
| vendor | Invoicing | name, gst_registered | batch approved by Finance Head; placement then approved by the Operations Head on the record |
| route | Operations Head | name, origin_place_name, destination_place_name | none |
| driver | Operations Head | name, phone | none |
| vehicle | Operations Head | number, primary_vendor_name, insurance_valid_to, permit_valid_to, fitness_valid_to | none |
| petrol_pump | Finance Head | name, location, state, discount_rupees | none |
| rate_line | Invoicing | line_ref, client_name, business_model, applicable_from, activation_at | batch approved by Finance Head; each line is created **pending** and a different Finance Head approves it before it can price a trip |
| daily_trips | anyone who can create trips | hard_lr_ref, trip_date, client_name, vehicle_no, route_name, consignee, tonnes | creates **draft** requisitions owned by the uploader; normal indent and trip approvals; the POD hold applies |
| historic_trips | Finance Head / Admin | lr_no, trip_date, client_name | read-only history; no LR, invoice, advance or ledger entry |
| opening_balances | Finance Head / Admin | party_type, party_name, as_on_date, amount_rupees | Finance Head commits; one ledger entry per party |
Settings, vendor placement, vendor bank details, rate approval, diesel rates, fixed-vehicle readings, POD, receipts and advances have no importer (see the coverage matrix in `docs/handoff/revamp-slice-6.md` §3); they were done on the normal screens.
Observed role limits: only Invoicing can write clients, vendors and rates, so Admin cannot import them.

### 3.2 Files tested and resulting records (full ids: `records.json`; batch ids: `acceptance.json`)
| File | Rows | Preview | Approval | Records |
|---|---|---|---|---|
| client.csv | 2 | 2 new, 0 blocked | Finance Head | BuildCo Accept, Retail Accept |
| place.csv | 3 | 3 new | none | Delhi, Jaipur, Ludhiana |
| vendor.csv | 2 | 2 new | Finance Head | RoadFleet Accept (GST 07AAAAV0001C1Z1), PendingFleet Accept |
| route.csv | 1 | 1 new | none | Delhi-Jaipur (TAT 2 days, POD 3 days) |
| driver.csv | 1 | 1 new | none | Driver One |
| vehicle.csv | 2 | 2 new | none | DL01AC0001 (approved vendor), DL01AC0009 (pending vendor) |
| petrol_pump.csv | 1 | 1 new | none | Accept Fuel Station |
| rate_line.csv | 2 | 2 new | Finance Head, then second Finance Head per line | R1-A ₹12,000 / vendor ₹10,000 from today-30; R1-B ₹13,000 from today+10 |
| daily-mixed.csv | 2 | 1 new, **1 blocked** | n/a | **none created** |
| daily-indents.csv | 2 | 2 new | n/a | two DRAFT indents `ACC-<run>-A`, `-B` |
| opening.csv | 1 | 1 new | Finance Head | one ledger entry |
| history.csv | 1 | 1 new | Finance Head | one history row, no trip, no ledger entry |

### 3.3 What was verified for each master
Template download (HTTP 200, header used as the file header; a column not in the template fails the script) → preview writes nothing → Invoicing upload waits for Finance, nothing exists before approval → commit → every changed row links to its record (batch page "N of N changed rows linked", "Open record" opens it) → **replay of the same file** is recognised and adds no record, and no ledger entry for opening balances. Daily CSV: the batch row links to its draft indent; the source file downloads for the uploader and **not** for the Operations Head, Invoicing or Finance (HTTP and page both refused).
Downstream: the route page states the imported Delivery TAT; the imported vehicle of the approved vendor is selectable on the requisition form; the imported rate priced the LR at base ₹12,000 + unloading ₹500 = revenue ₹12,500 with vendor cost ₹10,000; **R1-B (₹13,000, from today+10) was ignored**. The imported daily indent appeared in the uploader's "Your requisitions to complete or fix", then in the routed manager's "Requisitions awaiting review".
**Mixed-validity file (actual behaviour):** the whole file is blocked. The preview says "1 new … 1 blocked. A file with any blocked row imports nothing: fix the rows (Row N, column, reason) and upload it again", the Commit button is disabled, the batch page names the row and column, and no trip exists. There is no partial commit.

### 3.4 Not exercised in the browser acceptance (stated plainly)
- Update and "duplicate of existing" rows: covered by `tests/imports.test.ts`, not by the acceptance files (no legacy ids were used).
- The ₹1,00,000 POD hold through manual **and** CSV entry: covered by `tests/workflow-gates.test.ts` ("is above the limit only"): ₹99,999.99 and ₹1,00,000 pass, ₹1,00,000.01 blocks manual creation and the CSV preview and commit; Operations sees no amounts, the Head does; existing work stays workable. Not re-run inside the acceptance database.
- Two observations, not changed: KYC status is informational (not a placement gate); a vehicle of a vendor whose placement is pending is still selectable on the requisition form (eligibility is checked at placement).

## 4. Gate 3: the one chain (run `MY4TOOWL`; all ids in `records.json`)
LR **TD/2026-27/000001**, trip `32c6f7a2-d561-4677-b498-0a3a43fe4aca`, trip no TRIP/2026-27/000001, from daily row `ACC-MY4TOOWL-A`.
| Handoff | Role | Queue (Work card → list) | Next action |
|---|---|---|---|
| Draft indent | Executive | Your requisitions to complete or fix → `/trips?stage=requisition&mine=1` | Submit requisition |
| Indent approval | Manager North (reporting manager) | Requisitions awaiting review → `/trips?status=requisition_submitted` | Approve into trip draft |
| Trip creation | Executive | Your trips ready to submit for final review → `/trips?status=trip_draft&mine=1` | Submit trip for final review |
| Trip approval, LR issue | Manager North | Trips awaiting final review and LR issue → `/trips?status=trip_submitted` | Approve and issue LR |
Each row above was asserted to list the exact `/trips/<id>` link. After the LR the remaining handoffs are driven and asserted by the whole-chain steps: advance requested (Executive) → **returned by Finance → Trip Approval reopens with the same LR and Re-confirm (LR stays)** → advance revised, accepted, put on a sheet, verified by the second Finance Head, UTR paid → delivery and hard POD accepted (Billing) → the LR is Blocked with one reason and a "Fix it" link until the advance clears, then Ready to invoice → vendor F&F excludes the LR until the invoice is issued and posted → invoice prepared, Finance approves, posted once to the client ledger → settlement prepared, approved, a hold placed and released, base paid by UTR through a bank batch, **GST release blocked until GSTR-2B verification**, then paid → client part receipt with TDS certificate → **operational closure with the client balance still owed in Collections, the ledger and the Billing tab**.
**Indent B** was taken to final review and **returned to its indent before LR issue**: no LR, status `requisition_returned`, the uploader sees the reason and the Submit action.
**Reconciliation to the paisa** (checks all true; in `acceptance.json`): trip revenue ₹12,500.00 = invoice base; GST 18% ₹2,250.00; invoice gross **₹14,750.00** = client-ledger invoice entry; receipts ₹11,800.00 (bank + TDS) leave **₹2,950.00** outstanding = client ledger total; vendor cost ₹10,000.00 = settlement cost; advance ₹4,200.00 fully allocated to its payment = advance applied on the settlement; TDS ₹200.00; base payable ₹5,600.00 = base-leg payment; GST ₹1,800.00 = GST-leg payment; vendor ledger nets to **₹0.00**. One trip row holds the LR, one advance record, **no duplicate email event or in-app notification**, and the first-LR notice was queued once per recipient and not again on re-confirmation.
To repeat during acceptance testing: `bash scripts/accept.sh` (about 3 minutes; fresh database, test adapter, production build).

## 5. Gate 4: clean environment
| Check | Result |
|---|---|
| All 23 migrations on a new database | Passed (`transit_desk_clean`) |
| Upgrade: 001–020 (the staging baseline) + Admin, then 021–023 | Passed; the upgraded schema is **identical to a fresh install** (`pg_dump -s` compared), the Administrator is kept |
| Clean-environment check, **before anyone signs in** (fresh and upgraded) | Passed: only organisation 1, employee 1 (the authorised Admin, active), access revision 1, audit event 1 (grant), migration ledger; **0** sessions, sign-in codes, invites, notifications, queued emails, uploads, masters, trips, advances, invoices, settlements, ledger entries; storage holds **0** files; sign-in page has no dev shortcut, no banner, no prefilled value, no demo account; no `SHOW_DEV_LINKS`, `MAIL_ADAPTER`, `SIGNIN_PASSWORD`, `SIGNIN_GOOGLE` |
| Admin sign-in and employee onboarding on the clean copies | Passed (test adapter) |
| **Hosted staging target, read-only inspection** (`scripts/inspect-target.ts --env-local`, read-only transaction, runtime role) | 20 migrations applied (last `020_scheduled_orgs`); **0 organisations; all 64 business tables empty**. There are no dummy or company records to remove, so no backup or removal list is needed. Storage was not inspected (no access). |
| Hosted: apply 021–023, bootstrap the authorised Admin, verify sign-in and onboarding | **Blocked**: needs `DATABASE_OWNER_URL`, your separate authorisation, the Admin's real email, SMTP and `APP_BASE_URL` |
The Admin email used in the rehearsals (`admin@advay.example`) is a placeholder. Fixtures remain available in the test environment only (`scripts/seed.ts`, `npm run db:reset`).

## 6. Defects found and fixed
- Sign-in page showed the 'Work email' label twice and led with the password form: reordered (email code first), help form relabelled.
- `.env.local` switches the dev shortcut on for any process that reads it, including a production build: the rehearsal scripts now force `SHOW_DEV_LINKS=false` and the checks fail on it.
- Import batch page did not link rows to records or offer the row-error file; the preview did not say a mixed file imports nothing: fixed (D-IMP-1).
- No way to give a new employee a reporting manager at creation: added.
- An Invoicing-uploaded batch's approval message vanished after revalidation, found by the acceptance run: the script now checks the committed state instead (no app change).
- A Slice 6 journey that reset a cached person's password revoked a cached session in repeat runs: replaced by the Gate 1 journey.

## 7. Verification (final tree)
- `npx tsc --noEmit` clean; `npx eslint src tests scripts` clean.
- `npx vitest run`: **31 files, 342/342** (340 + the Administrator-denial regression + the mail-adapter test).
- `bash scripts/e2e.sh all` with `BROWSER_REPEAT=3` on a fresh build: smoke passed; **93 passed, 0 failed** (31 journeys × 3; the carousel journey passed in all three).
- `bash scripts/accept.sh`: all steps passed (fresh DB, production build, test adapter, no dev shortcut).
- `bash scripts/clean-rehearsal.sh fresh` and `upgrade`: passed.
- Clean-copy rehearsal: see the addendum.

## 8. Not done, and risks
- **VoiceOver/NVDA: not run.** An automated session cannot drive a screen reader. Owed: Slice 4 carousel and calendar, Slice 5 and 6 pages, the sign-in page (email code lead, help form), the new-person form, the import batch page and the clean-environment sign-in. Tested instead: accessibility-tree names, landmarks, keyboard reach, 390 px layout.
- Real OTP delivery, hosted onboarding and hosted migration are Blocked on the items in §2 and §5.
- The acceptance queue table covers the four handoffs before LR issue with explicit queue evidence; the later handoffs rely on the whole-chain assertions (Billing queues, Bank rows with links), not on a Work-card trace.
- Password sign-in is off by default; the action-level refusal is covered by the page journey (no form) but has no dedicated unit test.
- The acceptance data uses synthetic GSTINs and bank details; no real payment, bank API, GST portal call or outside message occurred.
- **Next after owner confirmation of §5 inputs:** apply 021–023 on the hosted database, bootstrap the real Admin, switch on SMTP, and repeat Gate 1 with the authorised test inbox.

## Addendum: clean-copy rehearsal (final tree)
Source copied without `node_modules`, `.next`, `.env*`, local databases, storage, `.git` or evidence, onto its own Postgres: install, lint, typecheck, **342/342** unit tests, build, smoke, then the browser suite three times: **93 passed, 0 failed, exit 0**.

## Addendum: hosted staging, as reported by the owner (not verified by me)
- Migrations 001–023 applied to the hosted database. I confirmed read-only (runtime role): 23 applied, last `023_admin_credentials.sql`.
- Owner ran the Admin bootstrap for vibhay@advaycorp.in. Output reported: organisation ADV created, person created, Administrator access granted. **Not independently confirmed**: the runtime role cannot see organisation rows through row-level security. Confirm with `scripts/clean-env-check.ts vibhay@advaycorp.in` using the owner URL from the owner's shell.
- Owner reports SMTP is working in Netlify. I cannot read Netlify settings and no mail was sent from here. **(Superseded: see the owner confirmation at the end.) Real OTP delivery stayed Blocked until** a deployed build, with `SHOW_DEV_LINKS` unset and `MAIL_ADAPTER`, `SIGNIN_PASSWORD`, `SIGNIN_GOOGLE` unset, sends a code to the authorised inbox and the Admin signs in with it.
- The owner database password was pasted into chat and must be rotated.
- Staging verification and owner sign-off remain pending.

## Addendum: navigation to the owner's index, Dashboard and Approvals
- Sidebar now follows the owner's index: Home (Dashboard, Approvals), Operations, Finance, Settings (Masters, Reports, plus an "Also" group for Receipts, Import other data, Work allocation, Admin overview, Settings, Old trips, Year archive). Titles match the menu labels.
- Dashboard opens with "Where work stands": scoped counts in the order a trip moves, each linking to its list.
- Test scripts (`e2e.sh`, `accept.sh`, `clean-rehearsal.sh`) now blank `SMTP_*` and `S3_ENDPOINT`: `.env.local` now carries real SMTP and storage settings, and an e2e run had tried the real SMTP server (refused, 535; nothing delivered).
- After the Administrator overhaul (migration 024): lint and typecheck clean, 349 unit tests, smoke and 31 journeys pass once. Not repeated three times; clean-copy rehearsal and acceptance run not re-run on this tree.

## Addendum: final rerun (Dashboard first, all screens' wording simplified)
- `/` now opens **Dashboard**; **Approvals** is second (`/approvals`). The overdue pop-up and archive reminder show on both.
- Plain-language headings and one-line descriptions on Operations, Finance, Settings and Reports screens; masters list pages now say what each master is for. Page titles follow the menu labels (Client overdue, Fixed vehicle kms, Diesel, and so on).
- Migration 024 is applied to the hosted database (read-only check: 24 applied).
- Rerun on this tree: lint and typecheck clean; 349/349 unit tests; smoke; browser suite 31 journeys × 3 = **93/93**; acceptance run passed (reconciliation checks all true); clean-environment rehearsal fresh and upgrade passed; clean-copy rehearsal (lint, typecheck, tests, smoke, 93/93, exit 0).
- Test scripts changed for the Administrator overhaul: Admin is no longer expected to be refused bank download or batch preparation. Full account numbers must still stay hidden from Admin.
- Owner's step-by-step check: `docs/handoff/owner-check.md`.

## Owner confirmation: real OTP delivery
The owner reports that a real emailed sign-in code arrived and worked on the deployed site (not observed by me; no mail was sent from this checkout). Gate 1 real-inbox delivery: **Passed, owner-confirmed**. Recorded separately from the test-adapter result. Staging verification of the rest (owner-check.md) and owner sign-off remain pending.

## Addendum: access control revamp (Administrator only)
Design `docs/superpowers/specs/2026-12-27-access-control-design.md`; decisions D-ACC-1, D-ACC-2. New migration **025_access_control.sql** (Finance Executive role, `role_abilities`, `employee_abilities`): **not yet applied to the hosted database**; the owner must apply it before deploying this build.
Verified locally: lint and typecheck clean; 355/355 unit tests; smoke and 32/32 browser journeys (once, not three times); acceptance run passed; clean-environment rehearsal fresh and upgrade passed (26 migrations). Clean-copy rehearsal not re-run.
