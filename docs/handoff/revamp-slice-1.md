# Unified revamp — slice 1 handoff (2026-12-26)

Synthetic data only. Local/staging only: nothing committed, pushed, deployed or migrated live; no migration in this slice (rollback = revert the working-tree files listed below). Owner sign-off for Phases 2–4C is still **pending**.

## 1. Baseline (measured before any change in this slice)
| Check | Result |
|---|---|
| Unit/integration (`npx vitest run`) | 28 files, 329/329 (after the scoped POD-hold fix) |
| Smoke + browser (`bash scripts/e2e.sh all`, fresh build) | smoke passed; 21 passed, 0 failed |
| Route capture (`scripts/screens.ts`, 6 roles × desktop/390 px × 45 routes) | 540 page views; `docs/evidence/revamp/before/` |
| Audit file | `Transit_Desk_Handwritten_Flow_and_Code_Gap_Audit.md` found in Downloads is the **older revision**: it has no ₹1,00,000 company-wide POD rule. The rule used is the owner-approved D-FLOW-05. The "corrected" revision was not found on this machine. |

## 2. What the baseline showed (confirmed defects, with evidence and status)
| # | Defect | Evidence | Status |
|---|---|---|---|
| 1 | At 390 px the menu was a clipped, horizontally scrolling strip ("New r…") and the header stacked search, inbox, name, scope and Sign out before any content | `before/operations_executive/work-390.png` | **Fixed**: Menu button + account menu (`after/.../work-390.png`); journey "Record tabs and mobile menu" |
| 2 | Work page: stale "arrive in later phases" copy; flat table of counts, zero queues mixed with real work | `before/.../work-desktop.png` | **Fixed** (cards first, zero queues collapsed, copy removed); journey "Work queue" re-proves all 55 totals |
| 3 | Trip page was one long scroll of every section for every role | `before/finance_head/trips-ID-desktop.png` | **Fixed**: URL tabs (D-UX-01) |
| 4 | Console errors on 22 page views: `<Link>` prefetched export endpoints (`/api/reports/*`, `/api/.../export`), giving 403/422/500 | `before/matrix.json` | **Fixed** (plain `<a>`): 22 → 2 |
| 5 | `/bank` overflowed horizontally at 390 px (a table inside an inline form) | matrix | **Fixed** |
| 6 | Unlabeled file input on `/imports`; inbox/sound links 21 px high | matrix | **Fixed** (aria-label, 36 px targets) |
| 7 | New-trip hold was visible only on `/trips/new` | code | **Fixed**: also on the Trips list, same actor-scoped message |
| 8 | React hydration error #418 on `/advances/:id` for Finance on one sheet (2 of 540 views); not reproduced in 3 later loads | `after/matrix.json` | **OPEN, not root-caused** |
| 9 | Trip detail: the invoice and settlement that include an LR were not linked from the trip | code | **Fixed** (Billing & Settlement tab, scoped by `invoice.view` / `settlement.view`) |

## 3. Route × role matrix (after)
`open` = the page rendered content for that role; `denied` = it showed the refusal or 404. Generated from `docs/evidence/revamp/after/matrix.json` by driving every role through every route (fixture user per role; the Manager fixture is scoped to North + BuildCo). Dynamic routes use one synthetic record. `/trips/:id`, `/invoices/:id` etc. repeat for `/print`. Legacy redirects: `/` and `/work` are the same page. No obsolete user-visible routes were found among these 45; `scripts/role-audit.ts` (earlier run in `role-audit.md`) is the older menu/URL-open audit.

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
| `/advances/:id` | denied | denied | denied | denied | open | denied | Sheet ADV-20261221-03 paid | ← Advances | no | 0 | 0 | 2 |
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
| `/clients/:id/rates` | open | open | open | open | open | open | Rates — BuildCo | R1-B | no | 0 | 0 | 0 |
| `/collections` | denied | denied | denied | denied | open | denied | Collections | Export receivables | no | 0 | 0 | 0 |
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
| `/notifications` | open | open | open | open | open | open | Inbox | Mark all 8 as read | no | 0 | 0 | 0 |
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
| `/trips/new` | open | open | denied | open | denied | denied | New requisition | Save draft | no | 0 | 0 | 0 |
| `/work` | open | open | open | open | open | open | Work | 3
POD pending
Open → | no | 0 | 0 | 0 |

Before/after totals over all 540 page views: console-error views 22 → 2; pages overflowing at 390 px 1 → 0; unnamed controls 12 → 0 (the 12 were a closed menu, now excluded by the scanner and named); unlabeled inputs 10 → 0.

## 4. What changed in this slice
| Area | Files |
|---|---|
| Shell: mobile menu, account menu, header | `src/components/Shell.tsx`, `src/components/SideNav.tsx`, `src/app/globals.css` |
| Work: needs-action cards | `src/app/(app)/page.tsx` (also `/work`) |
| Trip record tabs, linked records | `src/app/(app)/trips/[id]/page.tsx`, `src/components/TripBilling.tsx` (`part="pod" \| "billing"`) |
| Hold notice on list | `src/app/(app)/trips/page.tsx` |
| Download links | `invoices/[id]`, `collections`, `billing`, `reports` pages |
| Tests/tools | `scripts/browser.ts` (new journey, `?tab=all`), `scripts/smoke.ts`, `scripts/screens.ts` (new) |
No lifecycle, permission, posting or schema code changed: tabs are presentation only; every field is still gated on the server.

## 5. Verification
`npx tsc --noEmit` clean · `npx eslint src tests scripts` clean · `npx vitest run` 28 files, 329/329 · `bash scripts/e2e.sh all` smoke passed, **22 passed, 0 failed** (21 earlier journeys + "Record tabs and mobile menu") · **clean-copy rehearsal** (fresh copy, own Postgres on :54339, `npm ci`, migrations + seed, lint, typecheck, 329 unit tests, smoke, browser journeys ×3): every step exit 0, smoke passed, **66 passed, 0 failed** (22 journeys × 3 repeats). The copy was synced after the final code change. The production build ran inside that e2e step.

## 6. Final table for this slice
| Page | Role | Primary task | Screenshot (after) | Evidence | Remaining blocker |
|---|---|---|---|---|---|
| Work `/work` | all six | See what needs me | `after/operations_executive/work-390.png`, `.../work-desktop.png` | journey "Work queue" (55 totals), matrix | no period carousel / calendar |
| Trip record `/trips/:id` | Finance, Exec, Head, Manager, Invoicing, Admin | Know stage, blocker, next action; act | `after/finance_head/trips-ID-desktop.png` | journey "Record tabs and mobile menu", smoke reads `?tab=all` as every role | summary header does not yet show an approval timeline widget; Return vs Re-confirm are distinct buttons but not grouped in a labelled menu |
| Trips list `/trips` | Exec, Head, Admin | Find and open; see hold | `after/operations_executive/trips-desktop.png` | matrix; code | rows scroll horizontally at 390 px (no compact row cards yet) |
| Shell / menu / account | all | Navigate, sign out | `after/*/work-390.png` | journey | none known |
| All other pages | all | — | `after/<role>/<route>-desktop.png` (Admin, Exec, Finance for every route; 390 px for `/work`, `/trips`, `/trips/new`, `/`) | matrix scan only (no layout redesign) | **not redesigned**: progressive disclosure, labelled secondary-action menus, sticky invoice totals, collapsible filters, KPI cards with drill-down on Billing/Reports/Bank/Tally/Admin |

## 7. Not done in this slice (so nothing is implied)
- Optional dashboard summary carousel and calendar view; charts-behind-a-deliberate-view.
- Layout redesign of Advances, Billing, Invoices, Collections, Settlements, Bank/Tally, Reports, Admin, Masters, Imports, Notifications, History/Archive beyond the shell and the defects above.
- One single-record journey that also covers separate GST release, operational closure, and client receipt/TDS reconciliation; these are proven in separate journeys (Vendor settlement, Delivery → hard POD → receipt, Whole chain) but not as one trace.
- Cumulative CSV behaviour for the daily-trip batch hold ("crossing the limit inside a batch") is covered at preview/commit by `tests/workflow-gates.test.ts`; concurrent *submissions* of two creating requests against the hold are **not** tested (the hold is a read-then-insert, not a locked counter).
- Screen-reader pass (only keyboard and automated name/label scans were run).
- The decisions D-FLOW-03…06 interpretation caveats still await owner confirmation.
