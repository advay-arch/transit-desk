# Unified revamp — slice 5 handoff (2026-12-26): Finance path (Bank, Tally, Ledger, Reports)

Synthetic data only. Local/staging only; nothing committed, pushed, deployed or migrated live. **No migration in this slice.** Staging (migrations 020–022 not applied there) is unassessed; owner sign-off for Phases 2–4C is **pending**. No live bank, Tally, GST-portal or email activity. The GitHub repository is still **public**.

## 1. Owner decisions and provider inputs still open
| Item | State |
|---|---|
| Official HDFC template | Not supplied. Output stays labelled "SYNTHETIC HDFC TEMPLATE v0 – NOT FOR BANK UPLOAD". Finance must supply and validate the redacted template. |
| Tally import format and ledger mapping | Not supplied. The mapping stays `SYNTHETIC_MAP`, labelled on every Tally screen. No test-company import has been run against real Tally. |
| Trip advances outside a verified advance sheet | Shown as "Not supported" on Bank → What a batch supports. Owner to say whether they should be batchable. |
| Notes net in the sales headline | The sales headline includes approved credit/debit notes; the drill-down lists invoices only. Owner to say whether a notes list is wanted. |
| Phase 2–4C sign-offs, staging verification | Pending, kept as separate release gates. |
The POD hold (strictly above ₹1,00,000, evaluated per write, no headroom reserved) is untouched.

## 2. Before → after
| Screen | Before | After |
|---|---|---|
| `/bank` | One page: a lines table, then batches. A hold or a bad bank detail was a red pill on a line, or absent (held settlements simply disappeared). | Leads with four figures and **What needs your attention**: holds (with reason), invalid beneficiary details (link to the vendor record), GST legs waiting for GSTR-2B, batches awaiting a second approver, files generated but not paid, payment mismatches. Each row has a reason and a named link, shown only if the viewer can open the target. Tabs: Payable lines, Batches, What a batch supports (supported types, incl. the trip-advance exclusion). Synthetic label kept. |
| `/bank/:id` | One page with status line, a table, forms. | Tabs Summary (four-step status: prepared, approved, file generated, payments recorded; approve/cancel), Lines, UTR reconciliation (contained scroll, next step per line), History. Button reads "Generate file and download" / "Download file again". |
| `/tally` | Period form, preview table, exports table. | Reporting period, figures (exportable, blockers, already exported, Dr = Cr), blockers with a link to the source, tabs Voucher preview / Past exports / Cancellation history. Statuses: "File generated · not downloaded", "Exported · Tally acceptance unverified", "Tally result recorded: n accepted, m rejected", "Cancelled". |
| `/ledger` | Select + dates, one table. | Search by name, explicit period banner with Retrieve History and quick periods, Opening + Movements = Closing, running balance, each entry expandable with invoice, bank ref, TDS certificate ref, settlement, UTR, GST leg, adjustment or reversal, and a link when permitted. |
| `/reports` | One sales page. | Reports by question (links limited to what the role may open), a basis line (as-of, month, FY, scope, export and margin grants), headline totals that link to the rows they count, LR counts that open the LRs, export link only for roles with `report.export`. |
| Nav | "HDFC batch", "Sales & margin" | "Bank payments", "Reports" (match the page titles). |
Drill-down support: `/invoices` and `/trips` accept `from`/`to` (an explicit period returns the **complete** period, not the 15-month window) and `/trips` accepts `vendor`; both show a "Filtered list … Clear" note.

## 3. Routes and role coverage
Desktop route × role from the capture (open / denied). Columns: Administrator, Operations Executive, Manager, Operations Head, Finance Head, Invoicing.
| Route | Admin | Exec | Mgr | Ops Head | Finance | Billing |
|---|---|---|---|---|---|---|
| `/bank`, `/bank?tab=…`, `/bank/:id` (+`?tab=lines/utr`) | open | denied | denied | denied | open | denied |
| `/tally`, `/tally?tab=exports/cancelled`, `/tally/:id` | open | denied | denied | denied | open | denied |
| `/ledger` (client) | open | denied | denied | open | open | open |
| `/ledger?party=vendor&id=…` | open | denied | denied | denied | open | denied |
| `/reports` | open | denied | denied | open | open | open |
Within them: Admin sees Bank and Tally but has no prepare, approve, download or generate controls; only Finance Head downloads files; export of the sales report needs `report.export` (Admin, Finance, Billing; not Operations Head); margin needs `report.margin` (Admin, Finance; Billing sees "Restricted"); the client-B-only Billing user sees "scope: 1 assigned client" and only that client's invoices in the drill-down and the Excel file.

## 4. Defects found and fixed during the slice
- `listTallyExports`: first draft compared `audit_events.entity_id` (text) with a uuid; caught by the new unit test, fixed with a cast.
- Whole-chain journey: a stats lookup matched two tiles because "Movements" is a substring of the closing-balance hint; the check now anchors on the label. The first bank attention row did not carry the settlement number; it now does (`VS/… · BATCH`).
- Empty Bank page offered "Prepare batch for approval" with no lines; the form now appears only when there are lines.
- Nav labels did not match page titles.

## 5. Verification (actual results)
- `npx tsc --noEmit` clean; `npx eslint src tests scripts` clean; `npx vitest run` **30 files, 335/335** (5 new in `tests/slice5.test.ts`).
- `bash scripts/e2e.sh all` (fresh build): smoke passed, **28 passed, 0 failed** (26 earlier journeys plus "Finance screens…" and "Reports: a headline figure…"). Two earlier full runs failed while I was building the journey (listed in §4 and below).
- **Whole chain, one record**, extended with: a hold shows on Bank with its reason and a link and the held line is not batchable; the GST leg is flagged "GST not verified" and is not batchable before GSTR-2B verification, then becomes batchable after; batch prepared by Finance, approved by a second Finance user; download refused for Admin, Billing and Operations (403) and allowed for Finance; the generated file shows as "Awaiting payment" with a link and the batch shows ₹0.00 recorded (a file is not a payment); roles without bank access see no Bank page; Admin sees no full account number; after the UTR is recorded, the batch total, payment recorded and awaiting figures reconcile to the paisa against the amount paid; client and vendor ledger closing balances equal the database sums to the paisa and opening + movements = closing; the TDS certificate reference, bank reference, settlement, UTR and GST leg are visible behind the entries and link to the invoice and settlement; Billing, Operations Head, Manager and Operations are denied the vendor ledger; Tally preview count and total equal an independent SQL sum of the entries posted today, Dr = Cr, and the invoice entry is listed.
- "HDFC batch and Tally" journey: also asserts that after an export the entries are counted as already exported (duplicate protection). The unit test asserts a second generate for the same entries throws.
- "Reports" journey: for Finance and the Client-B user, the invoice count on the headline = rows on the drill-down = the Excel file's invoice count, and the Excel invoice base equals the screen to the paisa; scope text is correct; LR counts open a filtered trips list. "Finance screens" journey: four roles × 1280 and 390 px × nine pages, no sideways scroll, no unnamed link or button; permission checks above.
- Unit tests: held settlement with reason and link; link removed for a role without settlement access; supported/unsupported types; Tally blocker with source link and old problem text; status wording; ledger details link and opening + movements = closing; sales headline = drill-down rows and base, including a scoped role.
- Route capture: **780 views** (6 roles × desktop and 390 px), 0 console-error views, 0 overflow at 390 px, 0 unnamed controls, 0 unlabeled inputs, 0 invalid nesting, 0 server errors.
- The dashboard journey failed once in a full run after the Whole chain journey had aborted partway (a card click timed out); it passed in isolation and in the next two full runs, including the final one. I did not find the cause of that one failure; it did not recur once the chain journey passed.
- Clean-copy rehearsal: see §6.
- **Screen reader: not run.** No VoiceOver or NVDA session was performed (an automated run cannot drive one), so the **Slice 4 carousel and calendar check is still outstanding** along with the new Bank, Tally, Ledger and Reports pages. Tested instead: accessibility-tree checks (landmarks, one heading, labelled controls, one current tab), keyboard reach to the skip link, named links and buttons, and 390 px reflow.

## 6. Clean-copy rehearsal
Fresh copy of the final tree (own Postgres on :54339, `npm ci`): lint exit 0, typecheck exit 0, unit tests exit 0 (335), build, smoke passed, browser journeys ×3: **84 passed, 0 failed** (28 × 3). The scratch Postgres was stopped. The rehearsal ran after the last code change (nav labels and the empty-state Prepare form); the docs were edited afterwards.

## 7. Not done / risks
- Payment **mismatch** is covered by the existing Phase 4C unit tests and the UI states, but no browser journey records a deliberately different amount.
- Ledger entry details run one small query per entry; fine for a page of entries, to be revisited if a party has thousands in one period.
- The Tally blocker link for an entry with no settlement or invoice goes to that party's ledger.
- Sales drill-down lists at most 200 invoices (the existing list limit).
- Excel export on Bank, Tally and Ledger does not exist and was not added.
- Next (not started): Admin, Masters, Imports, Notifications and Archive, connecting setup and bulk entry to the role queues. The Phase 2–4C owner sign-offs and staging verification stay visible as separate release gates.
