# Browser journeys (Playwright, local app, synthetic data) — 2026-12-21
Evidence: `docs/evidence/*.png` (synthetic values only; the bank screenshot shows a fake account number). Storage backend used: local filesystem (`.storage`), not a bucket.

| # | User → route | Expected | Actual | Result |
|---|---|---|---|---|
| 1 | Invoicing → `/masters/client/new` | invalid 120% rejected, typed values kept; fixed value saves; "Save and set client rates" opens `/clients/:id/rates?new=1`; rate line created and still listed after reload (scheduled, 09:00 IST) | as expected (`j1-*`) | PASS |
| 1b | Invoicing scoped to Client B | no BuildCo in list; cannot create clients | BuildCo hidden; new-client form offered but backend forbids → **fixed**: form now shows "Not permitted" | PASS after fix (re-checked in browser: "Not permitted") |
| 2 | Invoicing registers vendor; Operations Head sets placement | Invoicing has no placement control; Head sets approved with reason; history shows reason | as expected (`j2-*`) | PASS (direct-request denial covered by tests/permissions, not by raw HTTP) |
| 3 | Finance saves bank `0012345678901`; Invoicing/Ops Head/Admin view | leading zero kept; full number only for Finance; masked elsewhere; no leak in HTML, RSC, audit, revisions | as expected | PASS (no bank export exists to test) |
| 4 | Ops Head submits two rates; Finance approves one, rejects one | submitter sees no review buttons; approved/rejected shown; rejected not usable | as expected; backend self-review and rejected-rate unavailability covered by new tests | PASS |
| 5 | Admin invites new Invoicing user (Client B); invitee signs in | scope = 1 client, sees only Client B; reused link refused; deactivated user cut off at next request | as expected; **expiry** covered by a new library test, not by the browser | PASS (no SMTP/Supabase evidence) |
| 6 | Ops Head imports places/routes; Invoicing imports vendor | blocked rows shown with downloadable CSV; commit disabled while blocked; commit once; replay writes nothing; leading zero `007` kept; Executive gets no import options and 403 on template | as expected; DB shows 3 places, 1 route, no duplicate "Closeout Delta" | PASS |
| 7 | Ops Head uploads vehicle proof; others fetch it | owner 200 `application/pdf`; other org 404; anonymous 401 | as expected; other same-org roles also get 200 (D-01) | PASS with owner question |
| 8 | Narrow (390 px) clients list and client form | no horizontal page overflow | no overflow | PASS |

Not run in a browser: keyboard-only walk-through, screen reader, expired download link (library test only).

## Revamp alignment journeys (second pass)
| # | Journey | Actual | Result |
|---|---|---|---|
| R1 | Operations Head opens Work; total "Vendors without verified KYC" (4) opens the filtered vendor list; vendor page "Back to list" returns to the same filter | link and back href carry `filter=kyc_open` | PASS |
| R2 | Import places v1 (2 new) → v2 (1 new, 1 update, 1 unchanged) → commit → batch page | place state changed in place, revision 2, one record per source key; batch page shows mapping, source download 200, reconciliation | PASS |
| R3 | Invoicing uploads KYC; Operations Head verifies; Operations Executive does not see the file | as expected | PASS |
| R4 | Finance adds a dated pump discount: past date refused with typed values kept; future date saved and listed | as expected | PASS |
| R5 | Invoicing adds a dated client charge policy; listed with rules | as expected | PASS |
| R6 | Search "Road" finds the vendor; search for an account number finds nothing (smoke) | as expected | PASS |
| R7 | 390 px: Work, Masters, Clients, New client, Imports, Search, Vendor page | no horizontal page overflow after nav/top-bar fixes | PASS |
| R8 | Keyboard: first Tab lands on "Skip to content"; current nav item marked | as expected | PASS (no full keyboard-only walk) |
Defects found during this pass and fixed: inline forms wiped typed values after an error; narrow top bar and menu overflowed; import source files were readable by any signed-in role.
