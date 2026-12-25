# Phase 3 handoff — delivery, POD, post-delivery charges, client billing, collections, reporting (closeout)

## Status, reported separately
| Gate | Status |
|---|---|
| Local, synthetic data | **Verified** (see "Verified results"; numbers filled from the actual runs) |
| Owner sign-off, Phase 3 | **Pending** |
| Owner sign-off, Phase 2 | **Pending** (unchanged; Phase 2 rule differences are listed under "Phase 2 holds") |
| Staging | **Not assessed** |
| Production | **Not ready** (see "Needed before production") |

Nothing is committed, pushed or deployed. No payment, bank, message or live integration exists. Rules and the 55-row owner-map reconciliation: `docs/decisions.md` (D-P3-01..14). Traceability: `docs/traceability.md`.

## What changed in the closeout
- Migration `008_phase3_closeout.sql`: `settlement_months`, `vendor_forfeitures`, `adjustment_payments`, `ledger_entries`, `settlement_finalisations`, new columns on POD, trips, clients, invoices, notes, adjustments and reminders, and the `billing` settings group.
- Billing (Invoicing role) now records delivery, POD and acceptance and prepares adjustments, invoices and notes; Finance verifies, approves, and pays extras; Admin approves unreimbursed extras.
- Invoice and note numbers are issued **at approval** from Billing Settings (prefix, first number). The series restarts only after Finance closes the financial year, not automatically on 1 April; LR numbers restart on 1 April. Drafts show `DRAFT-n`.
- Send date and client-recorded date are separate; only the client date starts credit days.
- `/billing` queues: pending POD, POD accepted awaiting invoice, pending submission, sent without client date. Settings has the Billing form.

## Stable identifiers for later phases
- LR-A `70000000-0000-4000-8000-000000000001` (TD-000001, `HARD-2027-001`), LR-B `…0002`, Client B `…0003`. Seeded invoice `INV/2026-27/0001` (LR-A + LR-B, ₹25,370 gross), credit note `CN/2026-27/0001` (₹500). Receipt 1: ₹20,000 bank + ₹1,000 TDS.
- **Phase 4 inputs** (all read-only here):
  - `eligibilityHandoff`: service month, qualifying receipt date, accepted date, eligible month, `rolled_from_month`, `cutoff_date`, `delivery_missing`, `vendor_fnf_forfeited` with reason, days and evidence.
  - `vendor_forfeitures`, `adjustments` (+ `adjustment_payments`: paid vs pending, advance vs final), `ledger_entries` (client and vendor, signed, unique per source), `receipts` / `receipt_allocations` (bank vs TDS), `bankMatchingFeed` (bank only), `notes`, `p3_events` (audit).
  - Phase 4 **writes** `settlement_months` (closes a month) and `settlement_finalisations` (enables margin).
- Reconciliation example: `tests/closeout.test.ts` "Phase 4 handoff example reconciles" (outstanding = gross − credits + debits − bank − TDS; ledger = notes only; bank feed excludes TDS).

## Definitions
- Delivery TAT: Route Settings days. POD window: client, then route, then default, max 7 days after actual delivery. Cutoff: 45 days from actual delivery, day 45 qualifies.
- Queue age starts: POD pending = actual delivery; accepted awaiting invoice = POD acceptance; pending submission = invoice preparation; sent without client date = send date. Bands 0–10 / 11–30 / 31–45 / 46+.
- Overdue by client: Due today, then 1–10 / 11–20 / 21–30 / 31+. No due date: no overdue bucket.
- Sales ex GST on April–March; month-to-date vs the same elapsed days last year. Margin only after `settlement_finalisations`.

## Worked example (reproduced in `tests/phase3.test.ts` and the seed)
LR-A ₹12,500 + LR-B ₹8,000 + ₹1,000 extra = ₹21,500, GST ₹3,870, gross ₹25,370; sent 10 Feb 2027, client recorded 12 Feb, 30 days → due 14 Mar 2027 (blank before the client date). ₹500 credit note → receivable ₹24,870; February sales ex GST ₹21,000. ₹20,000 bank + ₹1,000 TDS leaves ₹3,870; the final receipt closes it.

## Verified results
See the "Verification log" section at the end of this file.

## Phase 2 holds — superseded by the alignment pass
The rules below were aligned afterwards; see `docs/handoff/phase-02-alignment.md`. Original list:
Reporting-manager routing and escalation; trip creation by Operations Head and Admin; cumulative per-trip advance limit; all-daily-pump-rates-approved gate; Fixed 75 / Ad hoc 75 advance percentages; Finance-chosen payee separate from the GST-billing vendor; 95% cap by contract type with an Admin-only exception; fixed LRs with a Finance-approved amount; existing-UTR matching for a missing trip; LR numbering `ADV/FY/sequence` and the Consignor Copy layout. Details in `docs/decisions.md`. These need a Phase 2 pass; several change advances that Phase 4 settles.

## Needed before staging or production
- Real assets: invoice layout and numbering examples, LR layout, signatures, GST configuration per client, HDFC bulk-upload template, Tally export format and ledger mapping.
- Configured values: Billing Settings prefixes and first numbers, Delivery TAT per route, credit days, client GST treatments, advance percentages, report grants.
- Integration inputs: staff identity provider; WhatsApp after go-live; the hosted choice of scheduler for reminders (`npm run reminders` is built and verified locally; nothing is installed; see the alignment handoff).
- Separate Admin approvals for deployment and for live payments. Finance keeps the existing bank process until the HDFC file is verified.
- Import of masters, open items and history.
- Remaining Phase 2 visual pass beyond the named core screens (Work, Trips, Advances, Readings, Billing, Invoices, Collections, Reports were checked at desktop and 390 px).

## Not done / limits
- Out of scope: vendor settlement, GSTR-2B, external bank/GL, production migration, deployment.
- Disabled until approved: mixed-invoice receipts, tax-note variants, on-account cash, automatic waivers, outside messaging. Disputes and extra SLAs are not built (logged in decisions).
- Unspecified, not invented: a POD that never arrives past day 45; per-field Finance approval of client edits; per-user report grants; multi-GSTIN client master data.
- "Billing Executive" is mapped to the Invoicing role (assumption).
- The browser suite adds a 2026 copy of the BuildCo R1 rate to the e2e database only (fixture rates start 2027-01-01 and a delivery cannot be future-dated).
- No screen-reader pass was run; keyboard flow and 390 px were checked.

## Verification log (2026-12-22, clean copy: no `.env*`, data directories or `node_modules`; own Postgres on 54339, e2e on 3111; `npm ci` first)
- lint clean; typecheck clean; dev-database guard refuses a non-`_test` database.
- `npm test`: **222 / 222** (11 files; Phase 3 = 20, closeout = 10, permissions = 79; prior workflow, concurrency, rollback and receipt-replay tests kept).
- Production-build six-role HTTP smoke: **all checks passed**.
- Browser suite 3 runs × 10 journeys: **30 / 30**. Journey 9 now exercises Billing recording delivery and POD, send date then client date (due date pending until entered), issued invoice number, receipt, denied paths and 390 px.
- First failures found and fixed during the closeout: (1) the first browser run showed vendor cost and margin on the trip page to Operations Executive and Manager (the new post-delivery panel); the panel is now shown only to roles with an adjustment ability; (2) two Phase 2 tests were date-fragile against the real clock and now use today's IST date; (3) the earlier receipt idempotency-key bug (fixed before).
- An earlier clean-copy run, before fix (1), reported 21 / 30 browser journeys; the numbers above are from the re-run after the fix.
- Not run: screen-reader pass; staging; any live integration.
