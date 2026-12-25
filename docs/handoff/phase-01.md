# Phase 1 handoff and closeout — 2026-12-21

Three separate statuses:
1. **Local functional gate: PASS** for everything exercised below, with the exceptions listed.
2. **Business/access decisions: OPEN** (owner answers needed, `docs/decisions.md`).
3. **Staging/production readiness: NOT VERIFIED.** No provider was touched.

## Starting state
Git repo with no commits; all work untracked. Prior results (historical until rerun): 97 tests, 123 HTTP checks, clean lint/typecheck, build OK. One known bug: scripts loaded `.env.local` on import.

## Commands and actual results (this session)
| Command | Result |
|---|---|
| `npm run db:reset && npm run db:seed` | 3 migrations applied, fixtures seeded (2 orgs, 12 employees, 3 clients, 4 vendors, 5 vehicles, 5 rate lines) |
| `npm run lint` / `npm run typecheck` | clean |
| `npm test` | **104 / 104 passed, 7 files** (97 before + 7 new: 4 env-isolation, 3 closeout gaps) |
| `npm run build` | succeeded |
| `npm run smoke` (six roles, fresh dev DB) | **123 PASS, 0 FAIL** |
| Hostile env: shell `DATABASE_URL` set to the dev database, then `npm test` | refused to start ("must end in _test"); dev DB unchanged (client count 4 before and after) |
| CI equivalent: clean copy without `.env.local`, `npm ci`, `CI=true` lint, typecheck, test, build | all green (104/104) against the local cluster |
| Browser journeys (Playwright) | see `docs/handoff/browser-journeys.md`: 8 journeys pass; no keyboard-only/screen-reader run |

## Fixed or added in closeout
- Test database guard + `DATABASE_URL` pinned to `transit_desk_test` in the test config; regression tests for the `.env.local` import bug.
- Tests for invite expiry, rejected/pending diesel availability, submitter self-review.
- Scoped users no longer see an enabled new-client form.
- Import preview reports New / Duplicate / Blocked counts and offers a row-error CSV download (formula-neutralised).
- Visual refresh to the revamp tokens, focus ring, scope chip, narrow-screen layout.
- `.gitignore` now covers browser traces and `.claude/`.

## Gaps and limits (see traceability for IDs)
G-01 import has no Update outcome · G-02 dated charge rules not modelled · G-03 vendor KYC and GST history · G-04 petrol-pump discount is not dated · G-05 original import file not retained · G-06 list filters are not kept on the detail back-link. Local invite adapter only; no SMTP, Supabase, bucket or backup test. Company workbooks were not available, so **no live master data was loaded**; fixtures prove behaviour, not the company's data.

## Git checkpoint (not created — not authorised)
Working tree is uncommitted. Proposed contents: everything except `Transit_Desk_Starter_Pack.zip`, `.env.local`, `.pgdata*`, `.storage*`, `.playwright-mcp/`, `node_modules/`, `.next/` (ignored already, except the zip, which should stay out). Reviewed command when you approve:
`git add -A && git reset Transit_Desk_Starter_Pack.zip && git commit -m "Phase 1: foundation, access and master data"`

## Pass / fail / blocked
| Area | Status |
|---|---|
| Migrations, seed, lint, typecheck, unit/integration tests, build, smoke | PASS |
| Env isolation regression and dev-DB refusal | PASS |
| Browser journeys 1–8 | PASS (gaps above) |
| Hosted CI run | BLOCKED — no remote, no run URL |
| Supabase Auth, SMTP delivery, private bucket + backups, hosting/TLS, jobs/monitoring | BLOCKED — need provider access |
| Live master import from company workbooks | BLOCKED — no approved source data |
| Owner decisions D-02 (approver), D-04, D-07 for real contracts, D-20 | OPEN |

## Recommendation
Phase 2 may begin **locally with synthetic data** after the owner reviews D-01/D-02/D-04 and the gaps above. Production stays gated by the blocked provider checks. Owners: business owner (decisions), whoever holds the hosting/identity/SMTP/storage accounts (provider checks), Finance (workbook data).


---
# Addendum — revamp alignment (2026-12-21, after closeout)
Everything in the revamp brief that belongs to Phase 1 was built or consciously deferred; see `docs/traceability.md` ("Revamp alignment") and decisions D-21 to D-27.

| Command | Result |
|---|---|
| `npm run db:reset && npm run db:seed` | 4 migrations applied (new: `004_revamp_phase1.sql`), fixtures seeded |
| `npm run lint` / `npm run typecheck` | clean |
| `npm test` | **112 / 112 passed, 8 files** (104 + 8 new in `tests/revamp.test.ts`) |
| `npm run build` | succeeded |
| `npm run smoke` | **151 PASS, 0 FAIL** (was 123; new routes, export, search, old-address redirect) |
| Browser journeys R1–R8 | all pass (`docs/handoff/browser-journeys.md`) |

**Closed gaps:** G-01 (import update), G-02 (dated charge policy storage/lookup), G-03 (vendor KYC/contacts/GST history), G-04 (dated pump discount), G-05 (source file kept), G-06 (filters on drill-down).
**Still open / deliberately not built:** import of diesel rates and staff rights (D-23); dated rules and KYC are not importable; Excel export; consumption of `chargeRulesOn` and `pumpDiscountOn` by trips and advances (Phase 2); company workbook data; hosted CI; all provider checks. Remaining owner questions: D-01 (document read scope), D-02 (approver), D-04 (rate approval), D-20 (identity provider), D-07 (fixture-specific expiry only).
Still uncommitted (not authorised to create a baseline commit). The `.gitignore` covers traces and secrets; review `git status` before committing.

---
# Addendum — final Phase 1 verification (2026-12-21)
- **Migrations & seed:** `001`–`005` applied (`005_owner_decisions.sql` included), synthetic fixtures seeded.
- **Checks:** `npm run lint` clean, `npm run typecheck` clean, `npm test` **123 / 123 passed (9 files)** (aligned `permissions.test.ts`, `rates.test.ts`, `revamp.test.ts` with `005_owner_decisions.sql` and added expired/revoked invite tests in `files-auth-work.test.ts`), `npm run build` succeeded, `npm run smoke` **151 PASS, 0 FAIL**.
- **Browser & a11y verification:**
  - Reused and revoked invites rejected in Chrome (`/sign-in?invalid=1`).
  - `G-06` filter restoration verified in Chrome (`/masters/vendor?q=Road&status=all` → detail → `← Back to list`).
  - `G-02`, `G-03`, `G-04` dated UI panels verified in Chrome.
  - Keyboard-only & accessibility tree walkthrough passed on `/sign-in`, `/`, `/masters/client`, `/masters/vendor/...`, `/fuel`, `/imports` (minor findings: `/sign-in` & `/auth/accept` use `<h2>` without `<h1>`/`<main>`; `<header>` sits inside `<main>`; `/imports` returned 500 once in browser for `finch@example.test` during walkthrough despite `200` in `smoke`).
  - Browser file-upload on `/imports` blocked by `chrome_devtools` MCP `upload_file` workspace-root restriction (covered by `tests/imports.test.ts` and `tests/revamp.test.ts`).
- **Pending / blocked for Phase 2 / release:** `D-01`, `D-02`, `D-04`, `D-20` open for owner sign-off (`D-07` fixture-specific); company master loading, hosted CI, and provider checks pending access/approval. Phase 2 begins under a separate instruction.
