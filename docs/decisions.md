# Decisions and unresolved rights

Status: **D** = decision taken for Phase 1 (reversible, needs review) · **OPEN** = needs an owner answer; behaviour is not enabled until answered.

| ID | Topic | Decision / question | Status |
|---|---|---|---|
| D-01 | Reads | Every active signed-in employee may read masters (needed for trip entry in Phase 2). Client scope still hides out-of-scope clients and their rate lines. Employee Master and Workflow Settings screens are Administrator only. The baseline lists writes only. | D – confirm |
| D-02 | Edit requests | Any active employee may *raise* an edit request; only Operations Head or Administrator may *decide*, never the requester. Approval is one-use and expires after 60 min. Baseline says "separate approver" without naming roles. | D – confirm |
| D-03 | Bank reveal | Only Finance Head sees full account numbers (baseline: "authorised Finance staff"). Administrator is **denied** reveal. | D – confirm |
| D-04 | Rate approval | The baseline gives Invoicing the write on contract rates and defines no rate-approval step. No approval grant exists; the "approved fixed vehicle contract" fixture is simply an active rate line (FIX-A). | **OPEN** – who approves rates, if anyone? |
| D-05 | Scoped users creating clients | A user restricted to assigned clients cannot create a *new* client (it would be outside their own scope). Unrestricted Invoicing can. | D – confirm |
| D-06 | Active rate lines are frozen | After `activation_at` passes, price/applicability fields cannot be edited; a revision (new line, `supersedes_id`) is required. Only signed ref, order type and recovery terms stay editable. This implements "preserve older price revisions". | D |
| D-07 | R1-A has an end date | R1-A applies 1–31 Jan 2027 (R1-B starts 1 Feb). Therefore 1 Feb before 09:00 IST yields **no eligible rate** (the gap case) instead of silently using R1-A. An open-ended R1-A would instead keep applying until 09:00. | D – confirm intent |
| D-08 | Unspecified rate restrictions | A line restricted to vendor/route/vehicle matches only when the trip supplies that same value; a line with no restriction matches anything. Specificity = number of restrictions; ties → latest `applicable_from`, then latest activation; still tied → *ambiguous* (explicit selection required). | D |
| D-09 | Credit-start | The three choices (Invoice date / Invoice submission / Customer acceptance) are stored. Due date rule exposed to Phase 3 is `actual submission date + saved credit days` (`dueDateRule` in the pre-loading report). Default choice: Invoice submission. | D (per starter pack) |
| D-10 | POD terms | Client POD mode is required and always wins; POD days: client → route → workflow default. The route hard-copy flag is recorded but only matters if a client mode were absent. | D |
| D-11 | Built-in defaults | Advance 70% / 90%; LR prefix "LR", continuous, 6 digits, start 1. Default POD days and default client GST are **blank** until Admin sets them. Fixtures set 7 days and 18% as *synthetic* configuration. | D |
| D-12 | GSTIN / IFSC checks | Format checks only (regex). The GSTIN check digit is not verified; real values need validating against the GST portal. | D – limitation |
| D-13 | Vendor TDS fixture | RoadFleet uses 2% as the "TDS policy example"; it is a synthetic policy value, not tax advice. | D |
| D-14 | Fixed-vehicle fixture | FIX-A (V-FIX, FixedFleet, BuildCo) stores vendor rent ₹28,000, vendor maintenance ₹5/km, calendar-day proration, service span 1–14 Feb 2027. Customer-side monthly figures were not specified and are left blank. Monthly costing is Phase 4. | D |
| D-15 | Imports | Vendor placement, bank details, employee roles/grants, diesel rates and rate approval are *not importable* (they stay in their own channels). Import is all-or-nothing: any problem row blocks commit; fix the file and upload again. | D |
| D-16 | Administrator | Not selectable on the employee form. Created by the fixture bootstrap or `npm run admin:grant`. An Administrator cannot deactivate themself. | D |
| D-17 | Clock | "Now" for effective access/settings is the database clock; IST is used for every business date and scheduled time. | D |
| D-18 | Vehicle allocation | "Allocated by other vendor" is only allowed when the primary vendor is not GST registered, and the allocating vendor must be GST registered with GST billing. | D (manual §4) |
| D-19 | Place archive | Archiving a place/vendor/etc. does not cascade. Archived records stay readable and restorable but cannot be chosen on new records. | D |
| D-20 | Staff identity | Phase 1 ships a local invite-only identity (single-use hashed email links, server-side sessions). Supabase Auth is the target but no project/SMTP exists yet. | **OPEN** – provider access (integration guide P2/P3) |

## Closeout treatment (2026-12-21) — local test defaults, **not owner approval**

| ID | Closeout treatment | Evidence / change |
|---|---|---|
| D-01 reads | Reads are limited to records the role may reach (client scope, org isolation); bank numbers stay Finance-only. Vehicle/driver documents are readable by any signed-in role of the organisation (browser check: Invoicing, Operations and scoped Invoicing got 200; another organisation 404; anonymous 401). **Owner to decide** whether document reads should be narrower. | journey 7 |
| D-02 edit requests | Requesting grants no write right. Approval today goes to *any* Operations Head or Administrator (never the requester). **Owner to decide** whether a designated approver per employee/request is required. Not changed. | tests/files-auth-work |
| D-03 bank reveal | Finance Head only; Administrator, Operations Head and Invoicing see `••••8901`. Full number absent from HTML, RSC payload, audit detail and revision snapshots (checked). | journey 3 |
| D-04 rate approval | No dedicated grant. Rate maintenance (Invoicing) is audited and revisions are new rows. If the owner wants a maker/checker, we need the role, whether the maker may be the checker, and whether activation waits for approval. | unchanged |
| D-05 scoped client creation | Denied in backend (`forbidden`) and the form is no longer offered to scoped users. | journey 1, `new/page.tsx` |
| D-07 rate gap | R1-A ends 2027-01-31 **in the synthetic fixture only**. No default gap/expiry is inferred for real contracts. Tests: January prices from R1-A, no eligible rate at 08:59 IST on 1 Feb, R1-B at 09:00 IST. | tests/rates (existing, re-run green) |
| D-20 staff identity | Local invite adapter kept for local tests. Recommended for shared staging/production: Supabase Auth, pending owner confirmation and provider access. Needs: project + redirect URLs, SMTP sender/domain, private bucket + backup policy, secret store. Local invite journeys are not evidence of SMTP or Supabase behaviour. | journey 5 |
| D-09 credit start | Manual rule kept: actual submission date + saved credit days. The other two choices are stored only; they create no due-date rule until confirmed. | unchanged |

**Divergences noted (action → expected outcome):**
- Revamp "master import shows Update rows" vs code: imports are create-only; matching names report *Duplicate*, so *Update* is always 0 (stated in the preview). Needs a stable-key policy before updates are allowed.
- Revamp "dated petrol-pump discount" vs code: one current discount per pump, no history (gap, G-04).
- Revamp "KYC evidence on vendors" vs code: file upload exists (Contract/Other) but no KYC fields/status (G-03).
- Revamp "Work view by role" vs code: `/work` is work allocation; the morning-work dashboard is Phase 2 and its nav item is disabled.

## Revamp alignment decisions (2026-12-21) — local defaults, need owner review

| ID | Decision | Why / how to change |
|---|---|---|
| D-21 | **Vendor KYC status** (pending / verified / rejected) is set by the same roles as placement (Operations Head, Finance Head, Administrator). Invoicing uploads KYC documents but cannot verify. Verifying needs at least one KYC document; rejecting needs a reason. KYC documents are readable only by vendor maintainers and those reviewers. | The baseline names no KYC right, so it stays denied for everyone else. Change by editing `vendor.placement.set` or adding a separate ability. |
| D-22 | **Dated rules are prospective only**: a petrol-pump discount or client charge policy cannot start before today (IST). Past trips keep what applied. Older history must be loaded as the base value or by a controlled migration. | Matches "new rates and access take effect prospectively". |
| D-23 | **Imports**: create-or-update by `legacy_id` (source key). Unknown key → new; known key with changes → update (revision bumps, history kept); identical → unchanged. Name-only matches without a key are blocked as duplicates. Diesel rates, staff rights, client assignments, manager scope, placement and bank details remain **not importable**: they have maker/checker or access-control rules that a bulk file would bypass. | The revamp asks to extend import to rights and assignments; that conflicts with "unspecified permission stays denied". Needs an owner ruling on a maker/checker for bulk access changes. |
| D-24 | **Import source files** are stored privately with each batch and readable only by writers of that master (previously any signed-in role could read them). | Fix found while building batch history. |
| D-25 | **Charge policy** applies by trip date via `chargeRulesOn`; the base client charge rules apply before the first dated entry. Phase 2 must call it instead of reading the client row. | Not yet consumed by trips (Phase 2). |
| D-26 | **Search** covers master names only; bank numbers and documents are never searched. **Export** is a CSV of the list columns, scope-limited, formula-safe, audited; never includes sensitive fields. Excel export is not built. | |
| D-27 | **Mobile numbers** stay contact fields; sign-in is by work email link only until OTP enrolment and recovery are agreed. | Stated on the sign-in screen. |

## Owner decisions (2026-12-21) — applied

| ID | Owner answer | How it is implemented |
|---|---|---|
| D-21 (supersedes the local default above) | **Finance verifies KYC.** | `vendor.kyc.set` = Finance Head only. Operations Head/Administrator no longer verify. |
| D-01 | Access levels are those in `PHASE_01_PERMISSIONS_BASELINE.md`. | Writes follow the baseline; reads stay open as built. Phase 2 abilities come only from its "Rules used by later phases". Vehicle documents were not exposed on any new route. |
| D-23 (supersedes the local import default for Invoicing) | CSV uploads by Invoicing must be approved by Finance. | Invoicing batches get `requires_approval`; only Finance Head (not the uploader) can apply them. Other roles still apply their own master uploads. |
| D-02/D-03 | An edit request expires at the end of the day (IST date change). Administrator sees account numbers. | `decideEdit` sets expiry to the next IST midnight; `vendor.bank.reveal` = Finance Head + Administrator. |
| D-05 | Invoicing creates clients. | Already so for unscoped Invoicing. **Interpretation to confirm:** an Invoicing user scoped to specific clients stays denied, because a client they create would be invisible to them. |
| D-04 | A rate is keyed by Invoicing, then approved by Finance or Administrator. | `rate_lines.approval_status`; only approved lines are selectable; any edit sends the line back to pending; approver ≠ maker. |
| D-07 | No gap; the gap was not intended. | R1-A has no end date; a line stays in force until its superseder's start date and activation time arrive. The synthetic "no rate at 08:59" case in the Phase 2 prompt is therefore **not** built; instead 08:59 prices on R1-A and 09:00 on R1-B. |
| D-20 | Supabase vs MySQL undecided; no outside integrations; company workbook loaded later. | Local adapter kept, no providers, no data import. |

## Phase 2 decisions (local defaults — need owner review)

| ID | Decision |
|---|---|
| D-P2-01 | Abilities (derived from the baseline's later-phase rules; all others denied): requisition create/submit = Operations Executive; requisition and final trip review = Operations Manager (in scope)/Head/Administrator, never the maker; missing trip = Executive → Operations Head → Finance Head (different people); advance request = Executive or Operations Head; Finance accepts within its limit; above/blank → Manager (scope) → Administrator → Finance; sheet prepare/verify/UTR = Finance Head with a different checker. |
| D-P2-02 | **Rate and payee vendor = the effective GST-billing vendor** (the allocator when the vehicle is allocated by another vendor). Primary, allocating and billing vendor are stored separately on the trip. |
| D-P2-03 | **95% (revised at closeout):** the cap applies to designated percent-of-revenue agreements (vendor share above 95% is held). A contract-rate cost above 95% of revenue prices while it is within revenue; above revenue is held. Manual cost above 95% stays held. The designation mechanism (a stored flag) and the cap basis are open: see `docs/phase-02-closeout.md`. |
| D-P2-04 | **Manual diesel rate** is refused unless a policy flag is passed (none is configured) and a reason is given. A same-day pending rate blocks until Finance approves it. |
| D-P2-05 | **Monthly rental** has no per-LR basis; the quote blocks with a reason and keeps the rental inputs for Phase 4. Fixed-term supports per-trip and per-tonne. |
| D-P2-06 | **LR numbers**: `PREFIX-000001` (continuous) or `PREFIX/YYYY/000001` (calendar year, IST year of issue); trip numbers use their own counter. Counters are row-locked. The supplied consignment-note layout was not in the pack: the print is labelled SAMPLE. |
| D-P2-07 | Operations Executive and Manager do not see revenue, vendor cost or margin. The requester sees the advance target and own advance. |
| D-P2-08 | The sheet export is Finance-only and shows only the last four account digits. A verified sheet can be returned by a checker (before any payment) and rebuilt; a bank change after verification blocks payment until then. |
| D-P2-09 | `/work` is now the role queue; work allocation stays at `/admin/work-allocation` (the old `/work` redirect was removed). |


Phase 2 closeout register, role matrix, owner-vs-code examples and open questions: `docs/phase-02-closeout.md`. The companion owner questionnaire (Q1–Q9) is not in the repository, so no Q-number cross-reference was made.

## Phase 3 decisions (closeout, 2026-12-22) — aligned to the owner decision map; owner sign-off still pending

Supersedes the earlier local defaults D-P3-01..11. "Billing Executive" in the owner map is implemented as the existing **Invoicing** role (assumption; confirm).

| ID | Rule as built | Owner row |
|---|---|---|
| D-P3-01 | Billing creates the invoice (pending approval); an independent Finance user approves. Rejection releases the LRs and takes **no number**. | P3-06 |
| D-P3-02 | Billing records delivery, shortage/damage, POD receipt and accepts the POD (the recorder may accept; Operations no longer has these abilities). Corrections are requested by Billing and decided by Finance. **POD mode comes from the Client Master only** (hard needs a recorded physical receipt, soft needs a private upload; insufficient proof never qualifies). POD window = client, then route, then default, **capped at 7 days from actual delivery**. | P3-01..03 |
| D-P3-03 | Route Settings holds origin, destination and **Delivery TAT** (`transit_days`). Without an actual delivery the trip shows a **forecast** (trip date + Delivery TAT), labelled, and nothing is forfeited from a forecast. | P3-02, P3-03 |
| D-P3-04 | Service month = trip-date month. A late receipt moves to the receipt month; the eligible month then **rolls to the next open settlement month** past closed months (`settlement_months`), remembering `rolled_from_month`. The 45-day cutoff counts from the **actual** delivery date (day 45 qualifies, day 46 does not); a later qualifying date records one `vendor_forfeitures` row (dates, reason, evidence, audit) for Phase 4. Invoice eligibility and forfeiture are separate. Nothing is paid, no advance is altered, no waiver is automatic. A POD that never arrives has no specified path; none is invented. | P3-04 |
| D-P3-05 | Adjustments: Billing proposes; **Finance verifies against the contract or client approval** (basis + reference required for a charge); **Admin approves an extra the client will not reimburse**; Finance records payment (advance or final settlement) as a separate, idempotent fact capped at the payable amount. Reimbursable actual toll/unloading stays outside the percentage advance. Vendor cost, expected recovery and margin impact are shown. The `toll_reimbursable_advance` flag is removed. | P3-05 |
| D-P3-06 | Still gated off (owner has not approved): mixed-invoice receipts, tax-note variants, on-account cash, automatic waivers, outside messaging. Disputes and extra SLAs are out of scope (logged below). Credit/debit notes carry no GST. | P3 scope |
| D-P3-07 | Same client **and same billing GSTIN** per invoice (`trips.billing_gstin`, default = client GSTIN; Billing may set it before invoicing). Max 100 LRs. Billing Settings holds the invoice prefix and first number; the invoice and note series continue across 1 April and **restart only after Finance closes the financial year** (`fy_closures`; until then the old series keeps going; the first number comes from Billing Settings). **LR numbering is different: `ADV/FY/0001` restarts on 1 April.** the number is issued at approval (drafts show `DRAFT-n`). GST = client setting (**Finance-only**) else the 18% default setting; the approved invoice keeps its snapshot and `gst_source`. Layout remains **SAMPLE** until the real layout is supplied. | P3-07, P3-08 |
| D-P3-08 | **Send date is separate from the client-recorded date.** Only the client-recorded date starts calendar credit days (due = date + days). Due date is blank/pending until then; send date is never used. First client date by Billing, a change by Finance with a reason. | P3-09 |
| D-P3-09 | Finance records bank + client TDS; closes when covered; a short payment stays open. Idempotent request key, conflict on reuse with different money, bank-only feed for Phase 4. Reversal still needs an Admin. | P3-10 |
| D-P3-10 | Credit and debit notes: Billing prepares, Finance approves, **separate series** (prefix, FY, counter), number issued at approval, one signed `ledger_entries` row per note (credit −, debit +) with invoice/note linkage; unique per source so it cannot post twice. Nothing is posted outside the app. | P3-11 |
| D-P3-11 | Queue ages: POD pending from **actual delivery**, accepted-awaiting-invoice from **POD acceptance**, pending approval/submission from **invoice preparation**, sent-without-client-date from the **send date**. Bands 0–10 / 11–30 / 31–45 / 46+. Receivables: Due today separate, overdue 1–10 / 11–20 / 21–30 / 31+; no due date means no overdue bucket; unsent and sent-without-client-date are distinct states. | P3-12, P3-13 |
| D-P3-12 | Sales report on **April–March**; month-to-date compares the **same elapsed days last year** (29 Feb clamps). **Gross margin is shown only after vendor settlement is finalised** (`settlement_finalisations`, written by Phase 4); otherwise "pending". `report.margin` is a separate ability (Finance, Administrator). Provisional margin is never published as final. | P3-15, P3-16 |
| D-P3-13 | In-app reminders go to the responsible member (POD recorder/owner, POD acceptor, invoice creator) and **escalate to every active Operations Head after 3 days**. `runReminderJob(db, org, istDate)` is an isolated, idempotent function; reminders resolve when the item does. There is **no scheduler**; it runs on opening `/billing`. WhatsApp, mail and live jobs are disabled. | P3-14 |
| D-P3-14 | Report access is by Access Level (role matrix) and client/region scope, enforced server-side including exports. **Per-user report grants are not built**: a role-based matrix only. | P3-16 |

### Reconciliation of the owner map (55 rows)

Legend: **match** = built and tested; **fix** = changed in this closeout; **asset** = waits for a real asset; **decision** = owner input still needed; **hold** = Phase 2 rule differs, not changed here.

| Owner rows | Status | Evidence |
|---|---|---|
| P3-01..16 | **fix → match** (see D-P3-01..14) | `tests/phase3.test.ts` (20), `tests/closeout.test.ts` (10), `tests/permissions.test.ts`, browser journeys 9–10 |
| P3-07 layouts and numbering examples | **asset** | real invoice layouts and client numbering not supplied; SAMPLE stays |
| P3-12 start dates "validated in dashboard UAT" | **decision** (UAT) | implemented as listed in D-P3-11 |
| P3-16 per-user grants | **decision** | role matrix only |
| Phase 1 D-01..D-20, P1-01..05 | **match** (earlier phases; unchanged; D-20 staff identity provider partial) | `docs/handoff/phase-01.md`, permission tests |
| Phase 2 Q1 reporting-manager route and escalation; creation by Operations Head and Admin | **match (aligned 2026-12-22)** | `reporting_managers` (Admin edits in Employee Master); creator picks when several; none → Operations Head, then Administrator; Head and Admin create trips. alignment.test (reporting-manager routing and escalation), phase2.test (Head and Admin create) |
| Phase 2 Q2 cumulative per-trip advance limit, no partial payment, Manager→Admin routing | **match** | limit is a Settings value (per trip, cumulative across approved/paid advances); unset or above → Manager then Admin; payment must equal the full sheet total. alignment.test (limit 6999.99/7000/unset, partial refused) |
| Phase 2 Q5 daily pump rates approved before trip creation | **match** | `pumpRateGate`: new requisitions refused until every active pump location has an approved rate for today (IST); Executive enters, Finance approves, Admin if Finance entered it; setting `pump_rate_gate` all/off. alignment.test (pump-rate gate). Assumption: only exact-date approved rates count. |
| Phase 2 Q6 advance percentages Cement 70 / Non-cement 90 / Fixed 75 / Ad hoc 75 | **match (mapping assumed)** | Settings; contract type = fixed vehicle or monthly rental → Fixed, else category, else Ad hoc. alignment.test (contract-type percentages). **Assumption needs owner confirmation.** |
| Phase 2 D-P2-02 payee chosen by Finance, separate from GST-billing vendor | **match** | `advances.payee_*`, `setAdvancePayee` (Finance, reason when different, until on a sheet). alignment.test (payee selection), reconciliation test |
| Phase 2 D-P2-03 95% cap by contract type, Admin-only exception | **match** | cap on base freight per contract type (Settings, blank = off); `cost_over_cap` blocks, Admin `approveCapException` (not the maker, reason) downgrades to a warning. phase2.test (vendor cost) |
| Phase 2 P2-02 fixed LRs: Finance-approved amount drives the advance | **match** | `approveFixedAmount`; ₹10,000 at 75% = ₹7,500; advance refused until approved. phase2.test (fixed LR flow) |
| Phase 2 P2-03 existing-UTR matching for a missing trip | **partial** | `linkExistingUtr` (Finance, missing trips, advance approved, amount must equal the bank amount, replay refused). Ops Head approves the trip, then Finance links the UTR; the Finance-final step is retained. alignment.test (existing UTR) |
| Phase 2 Q9 LR `ADV/FY/sequence`, Consignor Copy layout | **match (numbering) / asset (layout)** | `ADV/2026-27/0001`, restarts 1 April (closeout.test). Real layout not supplied; SAMPLE stays. Fixtures keep TD-continuous numbers for stable ids. |
| Phase 4 inputs (HDFC upload template, Tally format, WhatsApp after go-live, import of masters/open items, separate Admin approval for deployment and live payments) | **asset / out of scope** | recorded in `docs/handoff/phase-03.md` |

Phase 2 sign-off is **still pending**. The rows above were aligned in the Phase 2 alignment pass (2026-12-22); see `docs/handoff/phase-02-alignment.md`. They are local-verified, not owner-approved.

### Requests logged, not built

| Request | Scope | Owner |
|---|---|---|
| Disputes workflow | not in an agreed requirement | owner to scope |
| SLAs other than Delivery TAT, POD TAT, credit ageing | not agreed | owner to scope |
| Per-user report grants | P3-16 asks for Access Level grants | owner to confirm role matrix is enough |

Phase 3 handoff, definitions and Phase 4 fixtures: `docs/handoff/phase-03.md`.

## Phase 4A decisions (2026-12-22) — local defaults, owner sign-off pending
| ID | Decision | Evidence |
|---|---|---|
| D-P4A-01 | Settlement is per GST-billing vendor and month; beneficiary is a separate field (default: LRs' advance payee; Finance chooses if they differ). | settlement.test (RECONUTR0001) |
| D-P4A-02 | Billing (Invoicing) prepares, a different Finance user approves; approval recomputes and must equal the prepared hash, then freezes. | settlement.test (maker-checker, frozen, stale inputs) |
| D-P4A-03 | One live settlement per LR (partial unique index); one prepared draft per vendor and month. | settlement.test (duplicate) |
| D-P4A-04 | Non-GST part payable first; GST only after Finance verifies the vendor invoice in GSTR-2B (typed attestation); full payments only; UTR unique. | settlement.test (GST gate) |
| D-P4A-05 | TDS = Vendor Master rate on pre-GST gross; GST = Settings vendor GST % on GST-billing vendors; blank rate refuses. Due days default 7 (assumption). | settlement.test |
| D-P4A-06 | Day-46 forfeited and pending-POD LRs are excluded with reasons; closed months roll to the next open month. | settlement.test (preview, rollover) |
| D-P4A-07 | Ledger posts once per source key; finalised cost (cost + extras − recoveries) feeds gross margin. | settlement.test (ledger, finalisation) |
| D-P4A-08 | Maintenance and performance bonuses deferred. | `docs/handoff/phase-04a.md` |

## Phase 4B decisions (2026-12-22) — local defaults, owner sign-off pending
| ID | Decision | Evidence |
|---|---|---|
| D-P4B-01 | One red popup, receipts and approved vendor payables in separate sections; overdue begins the day after the due date; a missing deadline is a configuration exception. | phase4b.test (boundary, missing) |
| D-P4B-02 | GST awaiting GSTR-2B is a hold with its own total, outside overdue payables. | phase4b.test (GST hold) |
| D-P4B-03 | A reason alone never clears an overdue alert. Finance/Admin may acknowledge (item stays visible, labelled). It clears only by receipt, recorded payment or an approved adjustment (Finance proposes with evidence, a different Administrator approves; reversal restores it). Adjustments post a separate `balance_adjustment` ledger entry. Invoices only. | phase4b.test, phase4b-retrieval.test |
| D-P4B-04 | Old FY flag after 12 months from the original FY end, shown in the same popup. | phase4b.test (Old FY) |
| D-P4B-05 | 15-month normal view; Retrieve History = current FY plus previous two; unresolved always visible. Applied to invoices, settlements, trips, PODs, receipts and the ledger. Reports, counts and period ledger views are never windowed. | phase4b.test, phase4b-retrieval.test |
| D-P4B-07 | Archive retrieval is read-only, from a verified archive or its backup copy, re-hashed on every read, under the live ability and scope rules. | phase4b-retrieval.test |
| D-P4B-08 | Cleanup dry run re-checks archive and backup, reconciles per-party balances against the archive, and writes proposed opening-balance carry-forwards linked to the original FY and archive; idempotent; never posted in this phase. | phase4b-retrieval.test |
| D-P4B-09 | Proposed: archive reminder starts 1 March. Billing keeps settlement preparation and detail, but the vendor overdue queue is a separate grant `overdue.vendor` (Finance, Admin) across popup, counts, list, API and export. | phase4b-retrieval.test |
| D-P4C-01 | HDFC batch: Finance generates, Finance and Admin view; Admin cannot download (account numbers). Lines are approved, unpaid, not-on-hold settlement legs (GST only after GSTR-2B); the batch total must equal the line sum and the approved payable amounts. Generating a file records no payment; payments stay with UTR in Vendor settlement. A line sits in one live batch. Template is a labelled synthetic placeholder. | phase4c.test |
| D-P4C-02 | Tally export: ledger entries map to balanced vouchers via a labelled synthetic mapping; an entry exports once (database-enforced while live); an unmapped entry or cancelled settlement blocks the period; cancelling frees entries. Finance exports, Finance and Admin view. | phase4c.test |
| D-P4C-03 | Every preview-to-file step is audited (generate, download, cancel) with the file checksum; downloads re-verify the checksum. | phase4c.test |
| D-P4B-06 | Archive: Finance/Admin package, Finance verifies archive and backup, Admin approves removal; cleanup is dry-run only; incomplete or altered packages cannot proceed. | phase4b.test (archive) |

## Final build and rollout closeout (2026-12-22)
Existing decision IDs are unchanged. Anything below is either a build decision that follows an existing one, or a **residual choice for the owner**.

| ID | Decision | Evidence |
|---|---|---|
| D-FIN-01 | HDFC batch is maker/checker: prepare freezes, a different Finance user approves, release re-validates; advance-sheet bank allocations use the same controls; diesel stays out of totals; LR detail kept. | phase4c.test, browser journey 13 |
| D-FIN-02 | Tally vouchers carry exported / accepted / rejected outcomes with the test-company import evidence; accepted vouchers are never re-exported or cancelled. | phase4c.test, journey 13 |
| D-FIN-03 | **Auth deviation, owner to confirm:** the app keeps its own server-side sessions with Employee Master as the authority (D-27 sign-in by work email link); Resend SMTP delivers the links; links are built from `APP_BASE_URL`, never the Host header. **Supabase Auth is not used**: using it would add a second identity store that must be kept in step with the Employee Master and its effective-dated scopes. Supabase is used for PostgreSQL only. | mailer.test, files-auth-work.test |
| D-FIN-04 | Private files go through one object-store door: the S3-compatible bucket when `S3_ENDPOINT` is set (SigV4, path-style), local disk otherwise. Bank and Tally files and attachments use it; the archive stays on the company runner. | objectstore.test |
| D-FIN-05 | Archive data files and proofs are encrypted at rest (AES-256-GCM, `ARCHIVE_ENC_KEY` or a key derived from `BANK_ENC_KEY`); the manifest is readable. | phase4b-retrieval.test |
| D-FIN-06 | Hosted guards: `--reset` only on a local database; migrations refuse the transaction pooler; the reminder job refuses mixed database targets; migration 015 strips Data API roles of all privileges. | hosted-guards.test, `npm run preflight` |

**Verified, not changed (by reading the code and tests):** effective-dated rate selection and per-pump discounts (D-04, pump discounts) are unchanged; Billing/Manager grants are as in `access.ts` plus the new `overdue.vendor`; the three-day reminder boundary (day 0, nothing on days 1–2, escalation on day 3, replay-safe) is proved in `alignment.test`; the missing-trip UTR behaviour is the approved P2-03 (Ops Head approves the trip, Finance links the existing UTR, amount must equal, replay refused); vendor GST % comes from Settings (blank refuses preparation), the vendor TDS rate from the Vendor Master (blank refuses preparation), Delivery TAT from the Route Master; no fixture value is read by any business rule (`fixtures.ts` is imported only by seed and tests).

**Residual choices for the owner** (nothing is enabled beyond what is stated):
1. Confirm D-FIN-03 (own sessions instead of Supabase Auth).
2. `settlement_due_days` defaults to **7**, an assumption from Phase 4A; confirm or set the real figure in Settings before go-live.
3. **Day-46 forfeiture:** the LR is excluded from the settlement and "any advance already paid is recovered outside this settlement". If the advance should be recovered inside the vendor ledger automatically, say so; today it is a manual step.
4. HDFC settlement lines show gross cost per LR for reference only; confirm the bank needs no per-LR split of the net.
5. The 1 March archive reminder start (D-P4B-09).
6. Whether the same Finance user may both approve a batch and later download it (today yes: only prepare and approve must differ).
7. Confirm retention and holds with Finance before any production deletion (the three-FY window and Old FY flag are built; removal is not).
Deferred and still out of the first release: maintenance and performance bonuses, optional adjustments beyond the ones listed, GSTR-2B import and portal automation, WhatsApp, vendor-side balance adjustments, restore into a live database, real archive removal.
