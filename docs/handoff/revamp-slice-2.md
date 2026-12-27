# Unified revamp — slice 2 handoff (2026-12-26): Advances, Dispatch/POD links, Billing, Invoices, closure

Synthetic data only. Local/staging only; nothing committed, pushed, deployed or migrated live. **No migration in this slice** (rollback = revert the working-tree files). Owner sign-off for Phases 2–4C is still **pending**.

## 1. Owner sign-off caveats (D-FLOW-03 … 06) — unchanged, still awaiting confirmation
| Decision | Interpretation the owner must confirm |
|---|---|
| D-FLOW-03 invoicing gate | "Cleared advance" = advance **paid**, or Finance confirmed **zero advance** with a reason. Wording "Not required" vs "no advance row" is open. A bounced bank payment does not yet reopen Trip Approval. |
| D-FLOW-04 F&F gate and ledger | Receipts now post to the client ledger (amends the earlier "receipts stay in the bank feed"). Tally invoice/receipt vouchers are **synthetic mappings**; ledger names need confirming. Client receipts are *not* required before F&F. |
| D-FLOW-05 POD hold | The ₹1,00,000 limit is a **constant**, enforced at **new-record creation** (the indent and trip are one record), and a CSV batch is refused **as a whole**. If the hold should sit at indent approval, only the gate's location changes. |
| D-FLOW-06 concurrent reviewers | One LR, one winner; the loser is told the trip is no longer awaiting review. |
| D-UX-12 (new) | Under competing creations the hold is evaluated per write (no reservation). See `tests/concurrent-hold.test.ts`. |

## 2. What changed
| Area | Change | Files |
|---|---|---|
| Advances list | Three URL views (Advances / LRs without an advance / Sheets); each row shows decision, **who it waits on**, and bank and diesel in separate columns; LR links open the trip's Advances tab | `advances/page.tsx`, `lib/advances.ts` (`ADVANCE_WAITING`) |
| Advance sheet | Next-action line, bank/diesel/total/vendors-paid summary, tabs Vendors & payments / LR allocations / History; **#418 root cause fixed** | `advances/[batch]/page.tsx` |
| Trip ↔ billing links | One reason when Billing cannot proceed ("Billing cannot proceed: … Fix it →") that opens the tab where it is fixed; Advance-cleared → "record delivery and POD" link; Dispatch tab explains an open advance; Billing roles see advance **status** (no amounts) | `trips/[id]/page.tsx`, `lib/reports.ts` (`blockerTab`) |
| Billing queues | **Ready to invoice**, **Blocked** (reason + fix link), **Awaiting Finance approval**, send, **Awaiting client-booked date**, then POD pending / Delivery. Ready and Blocked share `lrBlockers` | `lib/reports.ts`, `billing/page.tsx`, `(app)/page.tsx` |
| Invoice list | "Next step" column and counts by next step | `invoices/page.tsx` |
| Invoice preparation | "Ready by client" table first (ready LRs, value, blocked count), sticky live review totals, select-all | `invoices/new/page.tsx`, `InvoiceForm.tsx` |
| Invoice record | Trail Prepared → Approved/issued → **Posted to client ledger** → Sent → Client-booked date → Collected; tabs Overview / Notes, receipts & follow-up / Ledger & history | `invoices/[id]/page.tsx` |
| Closure | After operational closure the trip, its Billing tab, Collections and receivables still show the client balance | `trips/[id]/page.tsx` |
| Tests/tools | New `tests/concurrent-hold.test.ts`; "Whole chain" extended to one record through closure; accessibility journey; `screens.ts` raw-HTML nesting scan | `tests/`, `scripts/` |

## 3. React #418 on the Finance advance sheet
**Root cause found and fixed**, not left open. Conditions: Finance (`advance.utr`) viewing a sheet where a vendor's *bank* payment was already recorded. The "Mark returned" form (`ActionForm` → `<form>`) was rendered inside a `<p>`. The browser's HTML parser closes the `<p>` before a `<form>`, so server HTML and the client tree disagree, which React reports as #418. Not seen for diesel-only sheets (no form) or for roles without `advance.utr` (no form), which is why it appeared in 2 of 540 views and not in three earlier reloads of other sheets. After the fix: 0 console errors across 576 captured views, and the new raw-HTML scan finds no block/form inside `<p>` on any route. Conditions tested before the root cause: 3 reloads of 2 sheets as Finance at 1366 px and 390 px (no error), server-HTML vs DOM text diff (inconclusive because the parser had already repaired the markup, hence the raw-HTML scan).

## 4. Verification (actual results)
| Check | Result |
|---|---|
| `npx tsc --noEmit`, `npx eslint src tests scripts` | clean |
| `npx vitest run` | 29 files, **330/330** (adds `concurrent-hold`, Ready/Blocked assertions) |
| `bash scripts/e2e.sh all` (fresh build) | smoke passed; **23 passed, 0 failed** |
| Route capture (6 roles × desktop/390 × 48 routes) | 576 views: console-error views **0**, 390 px overflow **0**, unnamed controls **0**, unlabeled inputs **0**, block-in-`<p>` **0** |
| Clean-copy rehearsal | see section 7 |

### Concurrent POD-hold test (`tests/concurrent-hold.test.ts`, real committed transactions)
(A) total exactly ₹1,00,000.00: 5 simultaneous creations → 5 created. (B) ₹1,00,000.01: 5 simultaneous → 5 refused with the hold, 0 rows. (C) the qualifying POD lands mid-flight: every outcome is either created (one row each) or the hold conflict, no other error and no orphan rows. (D) after release a new creation succeeds. Matches the approved rule: strictly above the limit holds; at or below does not.

### Links and queues, checked as the role that uses them (browser journey "Whole chain, one record")
| Step | Role | Checked |
|---|---|---|
| Advance returned → Trip Approval reopened, same LR kept | Finance, Ops Head, in-scope Manager, out-of-scope Manager | reopened with "Re-confirm (LR stays)"; out-of-scope manager sees nothing |
| Advance unpaid, POD accepted | Billing | LR is in **Blocked** (advance reason), not in **Ready**; "Fix it →" opens the trip's Advances tab (status and waiting-on, no amounts); LR not offered on invoice preparation |
| Advance paid | Billing | LR moves to **Ready to invoice**, leaves **Blocked** |
| Invoice drafted | Finance, Billing | invoice in **Awaiting Finance approval**; LR no longer Ready; vendor F&F preview names the LR and "draft awaiting approval" |
| Keyboard-only selection of the LR | Billing | Tab reaches the LR checkbox, Space selects, sticky totals update (live region) |
| Invoice approved | Finance | trail shows **Posted to client ledger: Done**; Ledger tab shows the posting; exactly one `inv:<id>` ledger entry; invoice appears in the send queue; trip links to the invoice |
| F&F | Finance, Billing | prepared by Billing, approved by Finance; GST release unavailable until GSTR-2B verification; net paid, then GST released; "Close trip" unavailable before both |
| Part receipt with TDS | Finance | bank 70% + TDS 10%, exact balance 20% outstanding; ledger = invoice entry + receipt entry − (bank+TDS) = open balance |
| Operational closure | Finance (not Billing or Operations) | closed; trip says "Operationally closed… client balance still outstanding"; Collections and receivables view still list the invoice |

### Keyboard and screen-reader checks on the changed pages
Automated, in the "Changed pages…" journey, on Advances, Sheets, Billing (Blocked), Invoices, Create invoice, trip Advances tab and Work, as the role that uses each: landmarks (`navigation "Main"`, `main`), the level-2 page heading in the accessibility tree, every visible control has an accessible name, exactly one current tab, first Tab is the skip link. Keyboard-only invoice selection is in the chain journey. **Not done:** a manual pass with a real screen reader (VoiceOver/NVDA); only the accessibility tree and keyboard were exercised.

## 5. Evidence
- Desktop before (original design, before any revamp): `docs/evidence/revamp/before/<role>/…-desktop.png`.
- 390 px before for the changed pages (code as of slice 1, captured from the clean copy): `docs/evidence/revamp/before-slice2/<role>/…-390.png`.
- After, desktop and 390 px: `docs/evidence/revamp/after/<role>/…`. Slice 1's after is kept in `slice1-after/`.
- Raw matrices with the automated checks: `…/matrix.json` in each folder (gitignored with `docs/evidence/`).

## 6. Route × role matrix (after)
`open` = rendered content for that role; `denied` = refusal or 404.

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

## 7. Clean-copy rehearsal
Fresh copy of the working tree (synced after the last code change), own Postgres on :54339, `npm ci`, migrations + seed, then: lint exit 0, typecheck exit 0, 330/330 unit tests, production build, smoke passed, browser journeys ×3: **69 passed, 0 failed** (23 journeys × 3). The scratch Postgres was stopped afterwards; nothing touched the development or hosted databases.

## 8. Not done / next
- **Next slice (requested):** the Collections, Vendor Settlement, GST release and Trip Closure **pages** are not redesigned yet. This slice proves the single-record behaviour end to end in the browser; their screens still use the older layout. Then dashboard carousels and the calendar.
- No manual screen-reader pass. Compact mobile row cards for tables are not built (tables scroll horizontally at 390 px).
- Concurrency: the hold is evaluated per write, not reserved (D-UX-12); two LR *issuances* that jointly cross the limit are not blocked by it, by design of the approved rule.
