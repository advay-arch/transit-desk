# Unified revamp — slice 6 handoff (2026-12-26): Admin, staff access, Masters, CSV, inbox, Archive

Synthetic data only. Local/staging only; nothing committed, pushed or deployed. **One new migration, 023, applied to the local test and e2e databases only. It is NOT applied to staging (020–023 are all unapplied there).** Applying it needs the owner database URL and separate authorisation. The repo stays public; push is not authorised.

## 1. Owner decisions still open
| Item | State |
|---|---|
| Settings maker/checker | Settings have audit and effective dates but **no approval step**. The brief says "existing approval rules apply"; none exist for settings, so none were invented. Owner to say whether a second approver is wanted (D-ADM-6). |
| Credentials for Administrators | Administrators keep emailed code or Google. Only an Administrator can issue a username and password, and only for non-Admin staff (D-ADM-3). Owner to confirm. |
| Password policy | Admin issues a 12-character temporary password shown once; no expiry, no forced change at first sign-in, no self-service change. Owner to say whether staff should choose their own. |
| Help-request routing | Goes to every active Administrator in the in-app inbox only. No email, by the email limits in the brief. |
| CSV not built (guards in §3) | Diesel rates is the one candidate worth building next. Others should stay manual. |
| Official HDFC and Tally formats, Phase 2–4C sign-offs, staging verification | Pending, tracked as separate release gates. |
The POD hold (strictly above ₹1,00,000, evaluated per write, no headroom reserved) is untouched.

## 2. What changed
| Area | Before | After |
|---|---|---|
| `/admin` | Setup checklist and a link list | Three tasks: **Set up the business** (the next incomplete step with a button), **Manage staff and access** (people, scheduled changes, staff without a username, unread help requests, pending overrides), **Resolve exceptions** (rates, vendors, vehicles, diesel, imports awaiting approval, failed imports), each card linking to the exact filtered list |
| People & Access | One page with a reporting-manager drawer | Sub-pages: People, Role permissions (read-only matrix from the code's abilities), Reporting managers, Work allocation and overrides |
| Settings | One long page | Trips / Advances / Billing / Retention; each setting shows who can change it, when a change takes effect, that approved work keeps its snapshot, and its own history; Retention is read-only |
| Sign-in | Emailed code, invite, Google | Adds username and password and an "I cannot sign in" help request; the emailed code and Google remain for everyone |
| Masters | Setup-order table | Grouped by work: Indent entry (clients, places, routes, rates) and Placement and advances (vendors, vehicles, drivers, pumps); counts and "needs attention" links equal the lists they open; Import CSV on each; record pages have Current values / Approvals and dated rules / History and a "Before this is usable" list |
| CSV | Import page only | Five-step strip (Template, Upload, Preview, Submit, Outcome); Import CSV links from Masters and Trips; coverage matrix on the page; filters for awaiting-approval and problem batches |
| Inbox | Notices only | "Needs your action" (reminders, escalations, overdue items) above "Notices" with kind filter, read state and "what to do" |
| Archive | Table and step forms | Windows explained, per-year package contents, which copies were verified, reconciliation exceptions, read-only LR retrieval from the archive or the backup copy, carried-forward balances with original FY |

## 3. Import coverage matrix (source: `src/lib/import-coverage.ts`, also shown on `/imports`)
| Screen | CSV | What it creates | Guard |
|---|---|---|---|
| Clients, places, vendors, routes, drivers, vehicles, petrol pumps | Supported | New / update / unchanged rows | Same validation as the form; parents before dependants; scope per row |
| Client rates | Supported | Rate lines **pending** | A different person (Finance Head) approves each |
| Daily trips (indents) | Supported | Requisition **drafts** owned by the uploader | Normal approval; the LR is issued only at final approval; no advance, no POD bypass |
| Old trips (history) | Supported | Read-only history rows | Separate reconciliation and approval; no LR, invoice, advance or ledger entry |
| Opening balances | Supported | One ledger entry per party | Committed by Finance Head, posted once per party |
| Fixed-vehicle readings | Not supported | — | Two private proof photos and a different-person review per reading |
| POD metadata | Not supported | — | Receipt date, reference, proof and a reviewer other than the recorder |
| Client receipts | Not supported | — | Per-invoice allocation to the paisa, TDS certificate, duplicate bank-reference protection |
| Advances and sheets | Not supported | — | Finance decision, second-user sheet verification, UTR, POD hold per advance |
| Diesel rates | Not supported | — | Candidate: import as "submitted" only, with the existing different-reviewer approval. Not built. |
| Staff, roles, credentials | Not supported | — | Access revisions, effective dates, last-Admin rule, credential audit |
| Invoices, settlements, bank batches, Tally exports | Not supported | — | Generated by workflows from approved records |
Preview classes already present: **new**, **update**, **unchanged** (this is the "duplicate" class, and a whole replayed file is detected by source hash), **blocked** (row with an error naming the column and reason). An error CSV downloads from the preview; the original file is retained as an attachment; a retry of the same file adds nothing (existing tests `imports`, `daily-import`, `history-import`).

## 4. Route and role coverage (desktop capture, administrator / Ops Exec / Manager / Ops Head / Finance / Billing)
| Route | Admin | Exec | Mgr | Head | Fin | Bill |
|---|---|---|---|---|---|---|
| `/admin`, `/admin/access`, `/admin/access/roles`, `/admin/access/managers`, `/admin/settings`, `/admin/work-allocation` | open | denied | denied | denied | denied | denied |
| `/masters`, `/masters/:entity` (filters) | open | open | open | open | open | open (read-only where no write grant) |
| `/imports` (+ `?filter=`, `?master=`) | open | open | open | open | open | open (preview and commit limited by ability) |
| `/notifications` (+ `?kind=`) | open | open | open | open | open | open (each sees only their own) |
| `/archive` | open | denied | denied | denied | open | denied |
Values come from the 888-view capture (`docs/evidence/revamp/slice6-after/matrix.json`); the exact per-role cells are in that file.

## 5. Defects found and fixed during the slice
- The app role could not read `employee_credentials.password_hash`; a `coalesce(password_hash)` update therefore failed. Statements were split so no statement reads the hash.
- Admin smoke check and three browser selectors targeted removed text or anchors (Admin heading, Settings "POD & invoices" anchor, duplicate "Work email" label on sign-in); updated.
- A new journey that reset a cached staff member's password revoked that person's cached browser session in repeat runs (run 2 failed). Fixed by having the journey create its own person. This is the revocation working as designed.
- No change to the POD hold, advance, ledger or settlement rules.

## 6. Verification (actual results)
- `npx tsc --noEmit` clean; `npx eslint src tests scripts` clean; `npx vitest run` **31 files, 340/340** (baseline 335 plus 5 credential tests; the scoped-retrieval proof is added assertions inside an existing test, so it adds no test count).
- `bash scripts/e2e.sh all` with `BROWSER_REPEAT=3` on a fresh build: smoke passed; **93 passed, 0 failed** (31 journeys × 3 runs). Slice 6 added three journeys: "Admin and Masters" (every card on `/admin` with a filter and every card on `/masters` compared with the rows it opens, for Administrator, Operations Head, Finance and Executive, at desktop and 390 px, no sideways scroll), "Staff credentials" (issue, wrong password refused, sign in, reset ends the old session, old password refused, new works, Finance cannot see the controls), "Inbox, Archive and Import guide".
- Carousel/dashboard journey: passed in all three repeated runs of the full suite (and in the earlier Slice 5 runs); the one earlier unexplained failure did not recur.
- Payment mismatch in the browser: the "Independent batch" journey enters a UTR amount one paisa off and checks it is refused (this was already present; it ran in all three repeats). No new mismatch journey was added.
- Archive retrieval: `tests/phase4b-retrieval.test.ts` now also proves a Finance-level user scoped to a different client cannot retrieve this client's LR (with its proof) or ledger from either the archive or the backup copy.
- Unit tests for credentials: only Admin may issue; Admin targets refused; reset revokes sessions and replaces the password; no secret in audit or database; lockout after five wrong tries cleared by a reset; removed access signs out and cannot sign in; emailed-code sign-in still works after a username is issued; the last active Administrator cannot be demoted or deactivated; help requests reach Administrators once per hour and reveal nothing for unknown names.
- Route capture: **888 views** (6 roles × desktop and 390 px): 0 console-error views, 0 overflow at 390 px, 0 unnamed controls, 0 unlabeled inputs, 0 invalid nesting, 0 server errors, no "undefined" or "[object Object]".
- Clean-copy rehearsal: see §7.

## 7. Clean-copy rehearsal
See the addendum at the end of this file (written after the rehearsal completed).

## 8. Not done / risks
- **Screen reader: not run.** No VoiceOver or NVDA session was performed (an automated run cannot drive one). Owed: the Slice 4 carousel and calendar, the Slice 5 pages, and now `/admin`, People & Access, Settings, Masters, `/imports`, `/notifications`, `/archive` and the sign-in help form. Tested instead: accessibility-tree names, landmarks, keyboard reach, 390 px layout.
- Notifications: the in-app inbox now shows reminders and overdue items, but the sound controls (opt-in after a click, mute, one beep per rise in the unread count) are the existing Slice-earlier component, unchanged. A notice the same person already heard is not replayed because the beep fires only when the unread count rises. No browser audio check was possible.
- Emails remain limited to the three events and deduplicated (existing `notifications` tests, including the payment that completes a settlement); the test adapter only captures, live send is off.
- Acknowledging an overdue item keeps it listed in "Needs your action" as "acknowledged, still open" until the record is resolved.
- Real removal in Archive stays disabled; "Approve removal" and the dry run only report.
- Admin credentials are not available to Administrator accounts; the last-Admin guard is conditional on there being exactly one active Administrator in the test, which the fixtures do not provide (the test builds that state itself).
- Settings changes still have no second approver (see §1).
- Migration 023 is untested on staging.
- Next, after this slice: one release rehearsal on the whole app, with owner sign-off, staging verification, the official HDFC and Tally formats and manual accessibility checks reported separately from the local build result. Not started.

## Addendum: clean-copy rehearsal (rehearse 12)
Fresh copy of the final tree (own Postgres on :54339, `.env*` and `.pgdata*` excluded from the copy): lint exit 0, typecheck exit 0, unit tests **340/340** exit 0, build, smoke passed, browser journeys ×3: **93 passed, 0 failed** (31 × 3). The scratch Postgres was stopped (0 processes left). This is a local build result only; owner sign-off, staging verification (migrations 020–023 unapplied there), the official HDFC and Tally formats and the manual screen-reader pass remain separate and open.
