# Unified revamp — slice 4 handoff (2026-12-26): Dashboard, Calendar, settled-LR link

Synthetic data only. Local/staging only; nothing committed, pushed, deployed or migrated live. **No migration in this slice.** Staging (migrations 020–022 not applied there) is unassessed; owner sign-off for Phases 2–4C is **pending**.

## 1. Owner sign-off caveats still open
D-FLOW-03 … 06, D-UX-12 and the closure questions in `revamp-slice-3.md` §1 are unchanged. The POD hold is carried forward as is: strictly above ₹1,00,000 of recorded exposure, evaluated per write, no headroom reserved. New for this slice, to confirm:
| Item | Interpretation |
|---|---|
| Expected delivery | Not stored anywhere. Derived as trip date + the route's `transit_days`, shown only until a delivery is recorded, labelled "Expected". Routes without transit days show no expected date. |
| Which dashboard cards are "outside" the carousel | Blocked LRs, overdue receipts, settlement holds, approvals and personal tasks are always visible. Pending POD, ready to invoice, awaiting submission, awaiting client date and documents expiring are optional summaries in the carousel. Confirm the split. |
| Overdue receipts card | Uses the existing overdue alert list (`/overdue`), not Collections' Overdue view; they are separate predicates. |

## 2. What changed
- **Dashboard** (`(app)/page.tsx`, `components/Carousel.tsx`): "Needs your action" first, ordered blockers → overdue → holds → approvals → tasks, each card opening the exact list it counts. New cards: Overdue client receipts (`/overdue`), Vendor settlements on hold (`/settlements?view=holds`). Optional summaries sit in a user-controlled carousel (native scroll with snap, Previous/Next buttons, keyboard-focusable track, nothing auto-advances, reduced motion respected). Cards are permission-gated by the same `can()` checks as before. `/fuel?filter=awaiting_me` was added because the diesel card excludes your own submissions and the old link listed everything.
- **Calendar** (`/calendar`, `lib/calendar.ts`): month grid on desktop, agenda at ≤760 px (`?view=grid|agenda` forces one). Events: planned trips, expected deliveries (forecast), actual deliveries (recorded), POD deadlines (open PODs), client payment due (outstanding invoices, Finance), vendor payment due (approved, unpaid settlements). Every event is a link to its record and the label text states expected vs actual. Scope is applied on the server with the same `tripScope` as the queues. An invoice sent without a client-booked date has no due date: it is counted in a banner linking to the missing-date queue (`/billing?view=clientdate`) and never placed on a day.
- **Settled-LR link**: the preview's "Already settled" row now opens its specific settlement (`Exclusion.settlement_id`, additive). A viewer without `settlement.view` would see only "Already settled", no number and no link (the preview page itself already refuses such roles, so this is defence in depth, not separately reachable).

## 3. Verification (actual results)
- `npx tsc --noEmit` clean; `npx eslint src tests scripts` clean; `npx vitest run` 29 files, **330/330**.
- `bash scripts/e2e.sh all` (fresh build): smoke passed, **26 passed, 0 failed** (23 earlier journeys incl. "Whole chain, one record", plus three new).
- **Dashboard journey**: six roles × desktop and 390 px. No dashboard scrolls sideways; next actions are the first section; no blocker, overdue, hold or approval card is inside the carousel; the carousel's Next button is visible and the track keyboard-reachable. At desktop every card with a list page was opened and its number compared with the rows the list shows (Overdue compares to the list heading). Masters and Admin lists were not row-compared. The first run found one real mismatch (diesel review card vs `/fuel`) which is fixed.
- **Calendar journey**: for the current, previous and next month, the set of (kind, date, record) on the Finance agenda equals an independent SQL derivation from trips, deliveries, POD records, invoices and settlements. A sent invoice with no client-booked date is absent from the calendar and the queue link is present. Six roles at desktop and 390 px: correct default view, no overflow, event links open (<400); Operations Executive sees no payment dates, scoped managers and the Head see no vendor dates.
- **Settled-LR journey**: Billing's preview row links `/settlements/<its id>`; Operations is denied the preview and sees no settlement link.
- Route capture: **684 views**, 0 console-error views, 0 overflow at 390 px, 0 unnamed controls, 0 unlabeled inputs, 0 invalid nesting.
- **Screen reader: not run.** No VoiceOver or NVDA session was performed (not available to this automated run) and this is a gap. Tested instead: keyboard reach, the accessibility tree (`ariaSnapshot`: landmarks, heading, labelled controls, one current tab) now including `/` and `/calendar`, plus the scans. A manual VoiceOver pass on the dashboard carousel and the calendar is owed.

## 4. Evidence
`docs/evidence/revamp/` (git-ignored): `before/`, `slice1-after/`, `before-slice2/`, `after/` (slice 2), `slice3-after/`, **`slice4-after/`** (684 views, `matrix.json`). Slice-3 `Work` captures are the "before" for the dashboard; `/calendar` is new.

## 5. Route × role matrix (after)
| Route | Admin | Exec | Mgr | Head | Fin | Inv | Heading (first role that opens) | First action | 390px overflow | Controls without a name | Inputs without a label | Console errors |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `/` | open | open | open | open | open | open | Work | 4
Blocked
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
Calendar
Trips & POD
 | no | 0 | 0 | 0 |
| `/billing` | open | denied | open | open | open | open | POD & billing | Export Excel | no | 0 | 0 | 0 |
| `/billing?view=blocked` | open | denied | open | open | open | open | POD & billing | Export Excel | no | 0 | 0 | 0 |
| `/calendar` | open | open | open | open | open | open | Calendar | ← Previous | no | 0 | 0 | 0 |
| `/calendar?view=agenda` | open | open | open | open | open | open | Calendar | ← Previous | no | 0 | 0 | 0 |
| `/calendar?view=grid` | open | open | open | open | open | open | Calendar | ← Previous | no | 0 | 0 | 0 |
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
Calendar
Trips & POD
 | no | 0 | 0 | 0 |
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
Calendar
Trips & POD
 | no | 0 | 0 | 0 |
| `/settlements` | open | denied | denied | denied | open | open | Vendor settlement | Retrieve History | no | 0 | 0 | 0 |
| `/settlements/:id` | open | denied | denied | denied | open | open | Settlement VS/2026-27/0003 | All settlements | no | 0 | 0 | 0 |
| `/settlements?vendor=:id&month=2026-12` | open | denied | denied | denied | open | open | Vendor settlement | Retrieve History | no | 0 | 0 | 0 |
| `/settlements?view=holds` | open | denied | denied | denied | open | open | Vendor settlement | Retrieve History | no | 0 | 0 | 0 |
| `/sign-in` | open | open | open | open | open | open | Work | 4
Blocked
Open → | no | 0 | 0 | 0 |
| `/tally` | open | denied | denied | denied | open | denied | Tally export | Preview | no | 0 | 0 | 0 |
| `/tally/:id` | open | denied | denied | denied | open | denied | Export TLY-20261226-01 | Skip to content
Transit Desk
Home
Work
Calendar
Trips & POD
 | no | 0 | 0 | 0 |
| `/trips` | open | open | open | open | open | open | Trips | Retrieve History | no | 0 | 0 | 0 |
| `/trips/:id` | open | open | open | open | open | open | TD-000001 LR issued | ← Back to trips | no | 0 | 0 | 0 |
| `/trips/:id/print` | open | open | open | open | open | open | Advay Corporation (synthetic) — Lorry Receipt | Skip to content
Transit Desk
Home
Work
Calendar
Trips & POD
 | no | 0 | 0 | 0 |
| `/trips/:id?tab=advances` | open | open | open | open | open | open | TD-000001 LR issued | ← Back to trips | no | 0 | 0 | 0 |
| `/trips/new` | open | open | denied | open | denied | denied | New requisition | Save draft | no | 0 | 0 | 0 |
| `/work` | open | open | open | open | open | open | Work | 4
Blocked
Open → | no | 0 | 0 | 0 |


## 6. Clean-copy rehearsal
Fresh copy of the final tree, own Postgres on :54339, `npm ci`: lint exit 0, typecheck exit 0, **330/330** unit tests, build, smoke passed, browser journeys ×3: **78 passed, 0 failed** (26 × 3). A first rehearsal had 77/78: the Login journey was throttled by the 5-codes-per-15-minutes limit because the new six-role journeys sign in more often; the journey now clears sign-in codes in the throwaway test database first (the throttle has its own tests). The scratch Postgres was stopped.

## 7. Not done / next
- Bank, Tally, Ledger and Reports, then Admin, Masters, Imports, Notifications and Archive (next, not started).
- No real screen-reader pass (above). The calendar grid is not a full ARIA grid; events are links in table cells and in the agenda.
- Calendar shows one month at a time; it has no kind filter and no week view.
- The calendar's client due dates come from `invoices.due_date`; there is no separate "promised payment" date.
