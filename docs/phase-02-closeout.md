# Phase 2 closeout (2026-12-21)

Local and staging only. Synthetic data. No deployment, no provider, no bank processing, no commit. Phase 3 (POD, invoicing, settlement) is not started.

**Baseline:** the repository has **no commit** (`git log`: "current branch 'main' does not have any commits yet"). There is no baseline hash to compare against. Nothing was committed or pushed.
**Companion owner questionnaire (Q1–Q9):** not present in the repository or the starter pack (searched for "Q1", "question*", "owner*"). Q-references below are therefore *not* cross-checked; each decision lists the exact question instead.

## 1. Decision register D-P2-01 … D-P2-09
Verbatim text of each decision is in `docs/decisions.md` (rows D-P2-01…09, unchanged except D-P2-03, see below). "Blocks local sign-off" = the owner's answer can change money or access rules already built; "rollout" = needed only before staging/production use.

| ID | Current implementation (default) | Roles / records | Exact question for the owner | Status and held path | Blocks |
|---|---|---|---|---|---|
| D-P2-01 | Role/action matrix in section 2, derived from the Phase 1 baseline's later-phase rules. Anything not listed is denied. | all roles; trips, advances, sheets, payments, readings | Confirm the matrix in section 2, in particular: may Operations Head also create requisitions (now: no, Executive only)? may Finance Head who prepared a sheet record the payment (now: yes, only *verify* is separated)? who breaks a tie when two in-scope Managers overlap (now: either may act, first action wins, history keeps who)? | **Pending.** Nothing broader than the matrix is granted. | local sign-off |
| D-P2-02 | Rate and payee = GST-billing vendor (the allocator when the vehicle is allocated). | trips, rates, payments | Is the GST-billing vendor always the vendor paid the advance? | **Pending.** Primary, allocating and billing vendor stored separately, so a change is data-only. | local sign-off |
| D-P2-03 | **Changed in this closeout.** The 95% cap applies to *designated percent-of-revenue agreements*: a vendor share above 95% is held. A contract-rate cost may exceed 95% of revenue while it does not exceed revenue (worked case: ₹12,200 cost on ₹12,500 revenue = 97.6%, margin ₹300, quote ok). Cost above revenue is held. Manual vendor cost above 95% stays held (an override). | clients (cost mode, share %), rate lines, quotes | (a) Which agreements are the designated 5%-margin cement agreements, and should that be a stored flag on the client or rate line (none exists today; "percent-of-revenue mode" is the proxy)? (b) Is the cap on vendor cost ÷ total revenue (current, charges included) or ÷ freight only? | **Pending.** Proxy designation and the 95/100% holds stay until answered. | local sign-off |
| D-P2-04 | Manual diesel rate refused (no policy flag configured); same-day pending rate blocks until Finance approves. | diesel rates, advances | Is a manual diesel rate ever allowed? By whom, with what limit? | **Pending.** Held (refused). | rollout |
| D-P2-05 | Monthly rental: quote blocks with a reason, inputs retained. | rate lines | Phase 4 costing basis for monthly rentals? | Held (Phase 4). | no |
| D-P2-06 | `PREFIX-000001` continuous, or `PREFIX/YYYY/000001` per IST calendar year; own counter for trips; row-locked counter (two-connection test added). Print labelled **SAMPLE**. | LR numbers, print | Confirm the numbering mode and prefix; supply the Advay Corporation Goods Consignment Note layout and approved artwork. | **Pending.** The reference layout is not in the repository; it could not be compared. | print approval only |
| D-P2-07 | Executive and Manager do not see revenue, vendor cost or margin; requester sees the advance target and their own advance. | trips, advances | Confirm. | Default is the safe side. | no |
| D-P2-08 | Sheet export Finance-only, last four account digits only. Verified sheet can be returned by a checker before any payment. | exports, batches | Does Finance need full account numbers in a bank-upload file? (needs a bank format, a separate staged input) | **Pending.** Masked export retained. | rollout |
| D-P2-09 | `/work` = role queue; `/admin/work-allocation` unchanged and reachable (Head, Administrator and others, browser-tested). The old `/work` → work-allocation redirect was removed in the build. | navigation | Confirm `/work` should be the queue and allocation stays at the admin path. | **Pending.** No owner answer on record. | no |

### Owner answers already received (preserved and tested)
Invoicing keys rates, independent Finance/Administrator approves (D-04); no gaps: R1-A applies at 08:59 IST on 1 Feb, R1-B at 09:00 (D-07; `phase2.test` "effective-time cutoff"); Finance verifies KYC (D-21); Finance approves Invoicing CSV (D-23); edit requests expire at the IST date change (D-02/03); Administrator may see full account numbers (D-03); D-01 access = Phase 1 baseline. Tests: `decisions.test.ts`, `permissions.test.ts`, `phase2.test.ts`.

### Owner instruction vs code (with worked examples)
1. **D-05 "Invoicing can create clients".** Code: an Invoicing user with all clients can; one scoped to Client B (Rohan) cannot, because the new client would be invisible to them. Example: Rohan → New client → "Not permitted". Question: should scoped Invoicing create clients and be auto-assigned the new client?
2. **95% rule** (D-P2-03). Before this closeout every cost above 95% was held. Now the contract-rate example above prices; before it held with `held_cost_over_95pct`.
3. **Finance limit.** Direct accept ≤ ₹6,000.00; ₹6,000.01 or a blank limit escalates (tested). The owner has not restated the limit; ₹6,000 is the seed value.

## 2. Role / action / scope matrix (as built)
| Action | Who | Scope and separation |
|---|---|---|
| Create and submit requisition, submit trip | Operations Executive | own client scope; own drafts |
| Review requisition, final review and LR issue | Operations Manager, Operations Head, Administrator | Manager only inside region/client scope; never the maker; out-of-scope reads as *not found* |
| Missing trip | Executive raises → Operations Head → Finance Head (final, issues LR) | three different people |
| See revenue, vendor cost, margin | Finance, Administrator, Invoicing, Operations Head | Invoicing only for assigned clients |
| Request advance | Executive, Operations Head | own trips |
| Approve advance | Finance (within limit, or final after chain); above limit or blank limit → Manager (scope) → Administrator → Finance | requester ≠ approver; each step logged |
| Prepare sheet / record UTR | Finance Head | |
| Verify (check) sheet, return sheet | Finance Head ≠ preparer | verification freezes payee last-4 and hash |
| Raw bank data | Finance (write, reveal), Administrator (reveal); everyone else masked | never in search, exports, audit or HTML for others |
| Sheet export | Finance Head only | account numbers masked to last 4 |
| Record / view fixed-vehicle readings, proofs | record: Executive, Head; view: those + Manager, Administrator, Finance | proofs private to those roles |
| Trip evidence (POD upload) | Executive, Head, Administrator | trip scope |
| KYC verify / import approve | Finance Head | uploader ≠ approver for imports |
| Rate approve | Finance Head, Administrator | not the person who keyed it |

Assignment precedence between work-allocation and region/client scope is **not defined** by the owner; the code does not use work allocation for trip visibility. Open question under D-P2-01.

## 3. Changes made in this closeout
| Change | Evidence |
|---|---|
| Work queue defect: "Sheets awaiting a checker" and "Verified sheets awaiting payment records" linked to an unfiltered `/advances` with no matching count. Now `/advances?sheet=checker|payment` applies the same filter (checker excludes own sheets) and shows the count. Found by reading the page against the Work query; the earlier browser failure itself was a test timing fault (see section 4). | browser journey 1 (34 totals clicked, counts equal) |
| 95% rule (D-P2-03) | `phase2.test` "vendor cost…" |
| LR counter two-connection test | `phase2.test` "LR numbering under concurrency" |
| Repeatable browser suite and isolated runner (`scripts/browser.ts`, `scripts/e2e.sh`, `playwright-core` dev dependency) | section 4 |

## 4. Work queue diagnosis
Original failure ("Work totals link to filtered lists") was in the ad-hoc Playwright script: it read the table before the server-rendered page had settled. A direct request as Operations Head showed correct links. The suite now waits for the rendered table, clicks each total as five roles (Operations Head, Finance, Executive, scoped Manager, Administrator), waits for the destination URL and heading, compares the destination's own count (`N trip(s)`, `Advances (N)`, `Date-wise sheets (N)`, `N record(s)`) with the Work total, checks the filter control state, the empty state, and returns with the filter retained. Repeated: **10 consecutive runs of that journey on a fresh database, 10/10 passed**; the whole suite 3 consecutive runs, 24/24.

## 5. Verification record (actual runs, 2026-12-21)
Commands, from a clean copy (no `.env*`, no `.pgdata`, `.storage*`, `node_modules`, `.next`, workbook data or browser traces) with its own Postgres cluster on port 54339 and its own e2e database: `npm ci`, `npm run lint`, `npm run typecheck`, dev-DB guard, `npm test`, `BROWSER_REPEAT=2 bash scripts/e2e.sh all` (production build, migrations 001–006 reset, seed, six-role HTTP smoke, browser suite). Final numbers: see the log lines in `docs/handoff/phase-02.md`.

| Check | Result |
|---|---|
| Dev-DB guard | `DATABASE_URL` pointing at `transit_desk` → "Refusing to run tests against database "transit_desk" (must end in _test)" |
| Imported-script env regression | `tests/env-isolation.test.ts` (inside `npm test`) |
| Browser journeys (production build) | Work queue; out-of-scope Manager; return and resubmit; trip issue + SAMPLE print + hidden financials + ₹7,000 escalation; independent batch, mismatch, duplicate UTR, grouped UTR, Finance-only export; diesel-only receipt; fixed-vehicle readings with both uploads and proof privacy; keyboard, skip link and 390 px |
| Fixture results kept | LR-A ₹12,500 / ₹10,000 / ₹2,500, advance ₹7,000, bank ₹4,150, diesel ₹2,850, discount ₹60; LR-B and Client B ₹8,000 / ₹6,000 / ₹5,400; V-FIX 300 km |

**Not run / still open (exact dependency):**
- Supplied consignment-note layout and artwork: not in the repository, so copy labels, page layout and approval of the print could not be verified. Print stays SAMPLE.
- Screen-reader pass and a full keyboard-only pass of every form: not done (keyboard: skip link, search form; 390 px width on six pages). Phase 1's open accessibility and invite checks are unchanged: invite e-mail delivery is out of scope (no SMTP); screen reader not run.
- Direct invocation of server actions with forged requests: covered at the service layer (`tests/*`) and by HTTP denial of pages, exports and downloads; raw server-action POSTs are not scripted.
- Bank-file format, gateway, Supabase/MySQL choice (D-20), hosted CI, staging and production: no input or authority.

## 6. Outcomes
- **Local Phase 2 verification:** done as listed. **Owner sign-off: pending** on D-P2-01, 02, 03 (and the D-05 reading).
- **Staging readiness:** not assessed; no staging environment and no authority to deploy.
- **Production readiness:** not ready (synthetic data only, no integrations, open decisions, print layout unapproved).

## 7. Alignment pass (2026-12-22)
The held rules listed in the Phase 3 reconciliation were aligned afterwards; see `docs/handoff/phase-02-alignment.md`. Phase 2 sign-off remains pending.
