# Unified revamp — slice 3 handoff (2026-12-26): Collections, Vendor Settlement and GST, Trip Closure

Synthetic data only. Local/staging only; nothing committed, pushed, deployed or migrated live. **No migration in this slice** (rollback = revert the working-tree files). Staging (migrations 020–022 not applied there) and owner sign-off for Phases 2–4C are still **pending / unassessed**.

## 1. Owner sign-off caveats still open
D-FLOW-03 … 06 and D-UX-12 are unchanged (see `revamp-slice-2.md` §1). The POD hold is carried forward as is: strictly above ₹1,00,000 of recorded exposure, evaluated per write, **no headroom reserved**. New for closure (D-UX-14 … 16 in `docs/decisions.md`), awaiting the owner:
| Closure behaviour | Interpretation to confirm |
|---|---|
| What "closed" means | Operational only: advance paid (or none), POD accepted, invoice approved, vendor settlement paid. The `closed` trip event is written; the trip status stays `issued`. It never clears the client receivable. |
| GST release | Closure waits for the vendor settlement to be **fully paid, including GST** (so GSTR-2B verification gates closure). Confirm GST should hold closure open. |
| Zero-balance / forfeited F&F | A forfeited LR is excluded from settlement, so such a trip can never show "vendor settlement paid". How these trips close is **not defined**. |
| Reopen | There is no reopen of a closed trip. A returned advance reopens Trip Approval only before closure. |
| Client side | Closure does not wait for collection. Confirm that a trip may be closed while the client owes money. |

## 2. What changed
- **Collections** (`collections/page.tsx`, `ReceiptForm.tsx`): URL views (`?view=`): *Open balances*, *Awaiting client-booked date*, *Overdue*, *Completed receipts*, *Record a receipt* (`?client=` still opens it). Each task row shows outstanding, next step and a Record receipt action; on 390 px rows become cards. The receipt form flags a missing TDS certificate reference inline and shows a **review** (bank + reference, TDS + certificate, applied vs received, remaining balance per invoice) before saving; the server rule is unchanged.
- **Invoice record** (`invoices/[id]/page.tsx`): outstanding balance and next step first; Receipts-applied table with bank ref, TDS certificate ref and balance after each receipt; an **exact ledger reconciliation** (gross after notes − bank − TDS = open balance, and the sum of `ledger_entries` for the invoice, flagged if it ever differs).
- **Vendor settlement** (`settlements/page.tsx`, `settlements/[id]/page.tsx`): preview shows each LR as *Eligible* or *Blocked* with the single reason and a link to the page that resolves it (POD → Dispatch tab, invoice → Billing tab, settled/other month → settlement or month preview). The issued-and-posted invoice gate is untouched (`src/lib/settlements.ts` is unchanged). The detail page leads with totals and the next action, a five-step trail (Prepared by Billing → Approved by Finance → Non-GST paid → GSTR-2B verified → GST paid), then tabs: Actions, Calculation, Source LRs, Payments and UTRs (`?tab=all` stacks them). A paid settlement no longer offers Place hold or an empty action card.
- **Trip closure** (`trips/[id]/page.tsx`, `getTrip` now returns role-filtered `progress`): a compact *Trip closure* panel: the four checks with links to fix each, "Operationally closed", the unpaid client balance with a link to Collections, and links to the vendor settlement and the client/vendor ledger (only for roles allowed to open them; checks a role cannot see are not shown).
- **Mobile**: `table.stacked` turns task tables into labelled cards at ≤760 px; wide reconciliation and calculation tables sit in `.scrollx` so only they scroll.

## 3. Verification (actual results)
- `npx tsc --noEmit` clean; `npx eslint src tests scripts` clean; `npx vitest run`: **29 files, 330/330** (no unit test changed).
- `bash scripts/e2e.sh all` (fresh build): smoke passed, **23 passed, 0 failed**.
- "Whole chain, one record" was extended and passes against the redesigned pages: blocked LR with a status and resolving link in the preview; TDS without a certificate flagged inline; review shows certificate and remaining balance; part receipt with TDS leaves the exact balance; ledger entries equal invoice + receipt = open balance, and the invoice page says "matches the open balance"; Collections views (open, dates, receipts) work; after Close trip the closure panel says the client still owes the balance and links settlement, ledger and Collections; Operations Head sees the state; Billing and Operations are denied Close trip.
- Role checks (denied access): Collections is Finance-only; Settlements open to Admin/Finance/Billing; Executive/Manager/Head are denied (matrix below). GST release is not offered before GSTR-2B verification; Close trip is not offered before the vendor is paid or while GST is unreleased.
- Route capture: **636 views**, 0 console-error views, 0 overflow at 390 px, 0 unnamed controls, 0 unlabeled inputs, 0 invalid nesting.
- **Screen reader: not run.** No VoiceOver or NVDA session was performed (not available to this automated run). What was tested: keyboard reach and the accessibility tree (`ariaSnapshot`) for labels, landmarks and one current tab, plus the automated scans. A manual VoiceOver pass on the receipt and settlement journeys is still owed.

## 4. Evidence
`docs/evidence/revamp/` (git-ignored): `before/` (original), `slice1-after/`, `before-slice2/`, `after/` (slice 2), **`slice3-after/`** (636 views, per-role PNGs desktop and 390 px for captured roles, `matrix.json`). Slice-2 `after/` pages for Collections, Settlements and Trip detail are the "before" for this slice.

## 5. Route × role matrix (after)
| Route | Admin | Exec | Mgr | Head | Fin | Inv | Heading (first role that opens) | First action | 390px overflow | Controls without a name | Inputs without a label | Console errors |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `/` | open | open | open | open | open | open | Work | 3
POD pending
Open → | no | 0 | 0 | 0 |
| `/admin` | open | denied | denied | denied | denied | denied | Admin overview | Work | no | 0 | 0 | 0 |
| `/admin/access` | open | denied | denied | denied | denied | denied | People & access | Add person | no | 0 | 0 | 0 |
| `/admin/access/:id` | open | denied | denied | denied | denied | denied | Omar Operations | Save | no | 0 | 0 | 0 |
| `/admin/access/new` | open | denied | denied | denied | denied | denied | Add person | Save | no | 0 | 0 | 0 |
| `/admin/settings` | open | denied | denied | denied | denied | denied | Settings | Save LR numbers | no | 0 | 0 | 0 |
| `/admin/work-allocation` | open | open | open | open | open | open | Work Allocation | Allocate | no | 0 | 0 | 0 |
| `/advances` | open | denied | open | open | open | denied | Advances | Apply | no | 0 | 0 | 0 |
| `/advances/:id` | denied | denied | denied | denied | open | denied | Sheet ADV-20261221-03 paid | ← Advances | no | 0 | 0 | 0 |
| `/advances?view=sheets` | open | denied | open | open | open | denied | Advances | Apply | no | 0 | 0 | 0 |
| `/archive` | open | denied | denied | denied | open | denied | Archive the financial year | Package financial year | no | 0 | 0 | 0 |
| `/bank` | open | denied | denied | denied | open | denied | HDFC payment batch | HDFC-20261226-01 | no | 0 | 0 | 0 |
| `/bank/:id` | open | denied | denied | denied | open | denied | Batch HDFC-20261226-01 | Skip to content
Transit Desk
Home
Work
Trips & POD
Trips
New | no | 0 | 0 | 0 |
| `/billing` | open | denied | open | open | open | open | POD & billing | Export Excel | no | 0 | 0 | 0 |
| `/billing?view=blocked` | open | denied | open | open | open | open | POD & billing | Export Excel | no | 0 | 0 | 0 |
| `/clients/:id/rates` | open | open | open | open | open | open | Rates — BuildCo | R1-B | no | 0 | 0 | 0 |
| `/collections` | denied | denied | denied | denied | open | denied | Collections | Export receivables | no | 0 | 0 | 0 |
| `/collections?view=dates` | denied | denied | denied | denied | open | denied | Collections | Export receivables | no | 0 | 0 | 0 |
| `/collections?view=overdue` | denied | denied | denied | denied | open | denied | Collections | Export receivables | no | 0 | 0 | 0 |
| `/collections?view=receipts` | denied | denied | denied | denied | open | denied | Collections | Export receivables | no | 0 | 0 | 0 |
| `/collections?view=record&client=:id` | denied | denied | denied | denied | open | denied | Collections | Export receivables | no | 0 | 0 | 0 |
| `/fleet/readings` | open | open | open | open | open | denied | Fixed vehicle readings | Apply | no | 0 | 0 | 0 |
| `/fuel` | open | open | open | open | open | open | Diesel Master | Approve | no | 0 | 0 | 0 |
| `/history` | open | denied | denied | denied | open | denied | Old trips (imported history) | Import | no | 0 | 0 | 0 |
| `/imports` | open | open | open | open | open | open | Import (CSV or Excel) | Old trips | no | 0 | 0 | 0 |
| `/imports/:id` | open | open | denied | denied | denied | denied | Import batch — Daily trips (creates requisition drafts) | ← All batches | no | 0 | 0 | 0 |
| `/invoices` | open | denied | denied | open | open | open | Client invoices | Retrieve History | no | 0 | 0 | 0 |
| `/invoices/:id` | open | denied | denied | open | open | open | INV/2026-27/0006 | ← Invoices | no | 0 | 0 | 0 |
| `/invoices/:id/print` | open | denied | denied | open | open | open | Invoice INV/2026-27/0006 | Skip to content
Transit Desk
Home
Work
Trips & POD
Trips
New | no | 0 | 0 | 0 |
| `/invoices/new` | denied | denied | denied | denied | denied | open | Create invoice | ← Invoices | no | 0 | 0 | 0 |
| `/ledger` | open | denied | denied | open | open | open | Ledger | Show | no | 0 | 0 | 0 |
| `/masters` | open | open | open | open | open | open | Masters — setup order | Clients | no | 0 | 0 | 0 |
| `/masters/client` | open | open | open | open | open | open | Clients | Search | no | 0 | 0 | 0 |
| `/masters/client/:id` | open | open | open | open | open | open | BuildCo | ← Back to list | no | 0 | 0 | 0 |
| `/masters/client/new` | denied | denied | denied | denied | denied | open | New client | Save | no | 0 | 0 | 0 |
| `/masters/vendor` | open | open | open | open | open | open | Vendors | Search | no | 0 | 0 | 0 |
| `/notifications` | open | open | open | open | open | open | Inbox | Mark all 10 as read | no | 0 | 0 | 0 |
| `/overdue` | open | denied | denied | open | open | open | Overdue receipts and payables | Export Excel | no | 0 | 0 | 0 |
| `/pods` | open | denied | open | open | open | open | POD register | Retrieve History | no | 0 | 0 | 0 |
| `/reports` | open | denied | denied | open | open | open | Sales | Export Excel | no | 0 | 0 | 0 |
| `/search?q=a` | open | open | open | open | open | open | Search | Skip to content
Transit Desk
Home
Work
Trips & POD
Trips
New | no | 0 | 0 | 0 |
| `/settlements` | open | denied | denied | denied | open | open | Vendor settlement | Retrieve History | no | 0 | 0 | 0 |
| `/settlements/:id` | open | denied | denied | denied | open | open | Settlement VS/2026-27/0003 | All settlements | no | 0 | 0 | 0 |
| `/settlements?vendor=:id&month=2026-12` | open | denied | denied | denied | open | open | Vendor settlement | Retrieve History | no | 0 | 0 | 0 |
| `/sign-in` | open | open | open | open | open | open | Work | 3
POD pending
Open → | no | 0 | 0 | 0 |
| `/tally` | open | denied | denied | denied | open | denied | Tally export | Preview | no | 0 | 0 | 0 |
| `/tally/:id` | open | denied | denied | denied | open | denied | Export TLY-20261226-01 | Skip to content
Transit Desk
Home
Work
Trips & POD
Trips
New | no | 0 | 0 | 0 |
| `/trips` | open | open | open | open | open | open | Trips | Retrieve History | no | 0 | 0 | 0 |
| `/trips/:id` | open | open | open | open | open | open | TD-000001 LR issued | ← Back to trips | no | 0 | 0 | 0 |
| `/trips/:id/print` | open | open | open | open | open | open | Advay Corporation (synthetic) — Lorry Receipt | Skip to content
Transit Desk
Home
Work
Trips & POD
Trips
New | no | 0 | 0 | 0 |
| `/trips/:id?tab=advances` | open | open | open | open | open | open | TD-000001 LR issued | ← Back to trips | no | 0 | 0 | 0 |
| `/trips/new` | open | open | denied | open | denied | denied | New requisition | Save draft | no | 0 | 0 | 0 |
| `/work` | open | open | open | open | open | open | Work | 3
POD pending
Open → | no | 0 | 0 | 0 |


## 6. Clean-copy rehearsal
Fresh copy of the final working tree, own Postgres on :54339, `npm ci`, migrations + seed: lint exit 0, typecheck exit 0, **330/330** unit tests, production build, smoke passed, browser journeys ×3: **69 passed, 0 failed** (23 journeys × 3). The scratch Postgres was stopped afterwards.

## 7. Not done / next
- Dashboard carousels, the calendar and the remaining screens (next, not started).
- No real screen-reader pass (above). Receipt-form 390 px layout is a stacked card list verified by the overflow scan, not by a person.
- Collections "Overdue" and "Awaiting client-booked date" are views of the existing `receivables()` buckets; no new aging rules.
- "Already settled" blocked rows link to the settlements list, not the specific settlement.
- Staging and deployment untouched; migrations 020–022 are still not applied on staging.
