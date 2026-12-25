# Transit Desk final closeout (2026-12-22)

**One-line status:** built and verified **locally on synthetic data**. Hosted staging was **not assessed** (no Supabase, Netlify, Resend or BookMyHost access existed). Nothing was committed, pushed, deployed, migrated with real data or sent to a bank, Tally or any provider.

## 1. Baseline
Reported baseline: 281 tests, smoke pass, 36 browser checks, clean build. Re-verified before any change this session (and again at the end, below). Verification log: section 9.

### Proposed Git baseline for `https://github.com/advay-arch/transit-desk.git` (nothing staged, committed or pushed)
`git` has no commits; `git ls-files --others --exclude-standard` is the source of truth, **not** any handwritten group total. Count recorded in section 9 after the last edit.
- **Include:** `src/`, `db/migrations/`, `scripts/`, `tests/`, `docs/` (decisions, traceability, handoffs, runbooks), `Transit_Desk_Starter_Pack/*.md` (approved operating reference Markdown), `README.md`, `package*.json`, configs, `.env.example` (placeholders only), `.gitignore`.
- **Excluded by `.gitignore`, kept locally:** `docs/evidence/` (generated screenshots), `Transit_Desk_Revamp_Preview.html` (standalone demo), `Transit_Desk_Starter_Pack.zip` (duplicate), `*.docx` (duplicate reference), `.env*`, `.pgdata*`, `.storage*`, `node_modules`, `.next`, `.playwright-mcp`, `.claude`.
- **Scan of the proposed content:** no credentials, keys, tokens, private keys, connection strings with real passwords, uploads, databases or archives. The only secret-shaped strings are placeholders (`.env.example`: local `td_app_local` role password, all-zero `BANK_ENC_KEY`, `change-me…` `APP_SECRET`) and the throwaway e2e values in `scripts/e2e.sh`. All names, phone numbers, GSTINs, IFSCs and bank values in `src/lib/fixtures.ts` are synthetic. **No real beneficiary detail was found.**
- **Needs the owner:** (a) approve the staged scope above (or ask for evidence/preview/docx to be versioned); (b) confirm the remote is the private company repo and that it is private (not checked: no network action was taken); (c) say "commit and push". Until then no commit exists, so there is no commit hash to record. Automatic production release stays off (no CI/deploy config was added).

## 2. What changed in this closeout
HDFC maker/checker with frozen snapshot, revalidation, advance-sheet lines, diesel excluded, LR detail (migration 014, `bank.ts`); Tally per-voucher outcomes and replay-safety (`tally.ts`); browser journey 13 for `/bank` and `/tally`; hosted email links over SMTP (`mailer.ts`); S3-compatible private object store (`objectstore.ts`); encrypted archive; hosted guards, `npm run preflight`, migration 015 (Data API roles stripped); runbooks; decisions and traceability. Details: `docs/decisions.md` D-FIN-01..06, `docs/handoff/phase-04c.md`, `docs/runbooks/operations.md`.

## 3. Status by phase (kept separate)
| Phase | Owner sign-off | Local evidence | Staging evidence | Production readiness |
|---|---|---|---|---|
| 1 Foundation and masters | pending | tests + browser journeys | none | not ready: hosted stack unverified |
| 2 Trips and advances (+ alignment) | pending | phase2/alignment tests, browser journeys | none | not ready |
| 3 Delivery, billing, collections | pending | phase3/closeout tests, browser journey | none | not ready; **print layouts, GST evidence** missing |
| 4A Vendor settlement | pending | settlement tests, browser journey | none | not ready |
| 4B Overdue, retention, archive | pending | phase4b + retrieval tests, overdue-popup journey | none | not ready; **real removal not built** |
| 4C HDFC and Tally | pending | phase4c tests, HDFC/Tally journey | none | **blocked**: synthetic templates only |

## 4. Staging connections: what exists and what was proved
| Area | Built and proved locally | Not proved (needs the real provider) |
|---|---|---|
| Supabase PostgreSQL | env names inventoried (`.env.example`); ordered one-time migrations; `--reset` refused off-localhost; transaction pooler refused for migrations; app is pooler-compatible (transaction-local `set_config`, no named prepared statements); runtime needs no owner rights; RLS on every business table; Data API roles stripped (015); `npm run preflight` checks all of it | actual SSL connect, pooler behaviour, role creation, `td_app` grants on the real project, migration run and recovery drill |
| Auth + email | own sessions with Employee Master authority, no public sign-up, fail-closed on inactive staff (existing tests); email delivery by SMTP tested against a fake server; links use `APP_BASE_URL` | Resend sender verification, deliverability, real invite/login/reset/logout/offboarding on staging. **Supabase Auth is deliberately not used (D-FIN-03).** There is no password or reset flow: sign-in is by emailed link only |
| Netlify | `next build` clean; nothing Netlify-specific added (no `netlify.toml` yet) | build on Netlify, scoped settings, preview secrecy, scheduled functions, function timeouts for the largest Excel export |
| Private bucket | SigV4 verified against the published AWS test vector; PUT/GET/404/refusal against a fake endpoint; keys cannot climb out | the BookMyHost endpoint, bucket policy, direct uploads, size limits at the edge, signed-URL behaviour |
| Archive | encrypted, verified against an independent copy, read-only restore of LR and ledger, idempotent carry-forwards, dry-run only | runner setup, restore drill on staging, Finance confirmation of retention |

## 5. Accessibility
Run: the existing keyboard, skip-link and 390 px journey. **Not run: any screen-reader pass** (no screen reader in this environment) on login, dashboard popups, finance actions or downloads. The popup uses `role="alertdialog"`; forms use labels. A real screen-reader check is a blocker for go-live.

## 6. Migration and import
Import (CSV or Excel, `/imports`): masters (create/update by source key), **old trips** (`historic_trips`, read-only history at `/history`, LR must be new) and **opening balances** (`opening_balances`, one ledger `balance_adjustment` per client or vendor, committed by a Finance Head only, once per party). All use preview, row errors, source file kept, all-or-nothing commit and replay-safe batches. The old-trip and opening-balance column layouts are a **proposed template, not matched to the real old system**: send a sample (B7) and the template is adjusted. Importers for open invoices, receipts and vendor payment history are not built. Nothing real was migrated.

## 7. End-to-end staged trip
The synthetic end-to-end (trip with LR, paid advance, POD, invoice, receipt, vendor settlement, separate GST release) is covered piecewise by the delivery-to-receipt, vendor-settlement and HDFC/Tally browser journeys and by `alignment.test`'s reconciled trip (not by one single script); HDFC sample file and Tally import are the synthetic files. A **Tally test import was not performed** (no Tally). Counts and amounts were compared inside the tests, not on a hosted staging.

## 8. Blocker register
| # | Missing input | Supplied by | Blocks (test or step) |
|---|---|---|---|
| B1 | Redacted HDFC bulk-upload template, field rules, acknowledgement and statement samples | Finance | real HDFC file format test; bank acknowledgement/UTR matching; replacing the synthetic file |
| B2 | Tally version, import format, voucher examples, ledger mapping, test company access | Finance | real Tally test import; accepted-identifier capture; reversal path; closed-month sample check against a real approved sample |
| B3 | Supabase staging project (URL, pooler + direct strings, role creation), Netlify site, Resend domain/sender, BookMyHost bucket and keys | Owner/Advay | every item in the "not proved" column of section 4 |
| B4 | Company domain and DNS control | Owner | https `APP_BASE_URL`, sender verification, production URLs |
| B5 | Approved invoice/LR print layouts, signatures, numbering examples | Owner/Finance | print-layout acceptance (prints are labelled SAMPLE) |
| B6 | GST evidence (GSTR-2B samples, vendor invoices) and the accountant's view on CGST s.36 retention | Finance/accountant | GST verification evidence checks; retention rule before any removal |
| B7 | Source files for open items, historical transactions, other masters | Owner/Finance | importers, dry-run reconciliation, duplicate clarification |
| B8 | Screen-reader pass by a person with the tool | Owner/Advay | accessibility sign-off |
| B9 | Owner decisions in `docs/decisions.md` "Residual choices" 1-7 | Owner | D-FIN-03 deviation, `settlement_due_days`, day-46 advance recovery |
| B10 | Written authority for: commit/push, staging deploy, production deploy, real data migration, live bank activity, archive removal | Owner | each action; none was taken |

## 9. Verification log
Working tree, local synthetic data only (no hosted service touched):
- `tsc --noEmit` clean; `eslint .` clean.
- `vitest run`: 19 files, 294/294 tests.
- Clean-copy rehearsal (rsync of the tree without `.env*`, `.pgdata*`, `.storage*`, `node_modules`, `.next`, `.git`, `docs/evidence`; own Postgres and ports): lint exit 0, typecheck clean, 294/294 tests, smoke "all smoke checks passed", browser 39 passed, 0 failed (13 journeys x 3).
- An earlier clean-copy run gave browser 37 passed / 2 failed: the HDFC/Tally journey left an unverified-GST hold that added popup rows to the Work-queue journey on repeats 2 and 3. Fixed in the journey (it now verifies GSTR-2B and pays GST); rerun is the 39/39 above.
- Git: nothing staged or committed. `git ls-files --others --exclude-standard` lists 207 files (excludes ignored evidence, preview HTML, DOCX, local env and data).
- Not run: screen reader, any hosted service, real HDFC/Tally samples.


See also `docs/handoff/workflow-audit.md` for the later workflow-audit plan and what is still unbuilt (passwords, notifications, further importers).

## 10. Verification log, 2026-12-25 (after OTP sign-in, inbox, daily trip CSV, settings page)
- Clean-copy rehearsal (rsync without `.env*`, `.pgdata*`, `.storage*`, `node_modules`, `.next`, `.git`, `docs/evidence`, `.tmp`; own Postgres on 54339, e2e on 3111; `npm ci` first, `CI=true`): lint exit 0, typecheck exit 0, **313/313** tests, smoke passed, browser **57 passed, 0 failed** (19 journeys x 3).
- An earlier clean-copy run gave 44 / 13 failed. Cause: signing out ended **every** session of that person, so the new Login journey logged out the shared Invoicing session used by later journeys. Fixed in the product (sign-out ends only that session; migration 019), not only in the journey.
- Role-by-role audit: `docs/handoff/role-audit.md` (generated by `scripts/role-audit.ts`: ability table, real sidebar per role, every menu page opened in a browser as every role, API status codes). It found one defect, fixed: `/admin/access`, `/admin/settings`, `/admin/access/new` and `/admin/access/<id>` showed an error page ("Something went wrong") instead of a clean refusal to non-Administrators. They now return the same 404 as `/admin`.
- Not run: screen reader, any hosted service, real mail, real Google sign-in, real HDFC/Tally samples.
