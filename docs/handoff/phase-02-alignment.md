# Phase 2 alignment handoff (2026-12-22)

Status: **local-verified, owner sign-off pending** for Phase 2 and Phase 3. Staging not assessed. Nothing committed, pushed or deployed. Synthetic data only. This file reports the Phase 2 alignment; the Phase 3 closeout is in `phase-03.md`.

## Rules aligned (migration 009; evidence in `docs/decisions.md` register and `tests/alignment.test.ts`)
Contract-type advance percentages; per-trip cumulative limit in Settings; full advance payment only; Finance-chosen payee separate from the GST-billing vendor; base-freight cap with Admin-only exception; Finance-approved vendor amount for fixed trips; existing-UTR link for missing trips; reporting-manager routing with escalation; Head and Admin create trips; daily pump-rate gate; LR series `ADV/FY/0001` restarting 1 April.

## Invoice numbering (corrected)
Invoice and note numbers restart **only after Finance closes the financial year** (`/invoices`, ability `fy.close`; the year must have ended and have no pending invoices or notes). If 1 April arrives first, the old series continues (closeout.test). **LR numbering** restarts on 1 April. An earlier handoff said invoices restart each April; that was wrong and is corrected.

## Reminders without opening any page
`npm run reminders [-- --date YYYY-MM-DD]` runs the job for every organisation. Verified locally on the test database: day 0 created 3, a same-day replay created 0, day 4 escalated 3 to the Operations Head; per-org errors are isolated (alignment.test). For the CLI point both `DATABASE_URL` and `DATABASE_OWNER_URL` at the same database (otherwise it mixes the `.env.local` pool with `TD_DB`). **The hosted scheduler is not chosen or installed.** Options for the owner: system cron on the app host, or the host platform's scheduled-job feature calling this command once a day (IST date is used).

## Access Levels
Report viewing, export (`report.export`), margin (`report.margin`) and vendor payments (`report.vendor_payments`) are separate role grants, and assigned data scope applies server-side to exports too (alignment.test, smoke). Role-level only; **individual overrides are a separate decision**. "Billing Executive" is mapped to the **Invoicing** role (proposed; **needs sign-off**). Side effect: Managers lose queue export and the Operations Head views reports without exporting.

## Complete-trip reconciliation (alignment.test, reproducible)
Beneficiary fixedFleet (billing vendor roadFleet), vendor amount ₹10,000, advance paid ₹7,000 (UTR RECONUTR0001), approved extra payable ₹300, recovery ₹500, extras paid ₹100: expected vendor balance before other deductions ₹2,700 (`270000` paise). This is an input to settlement, not a settlement.

## Assumptions and flags
Contract-type mapping (fixed vehicle or monthly rental = Fixed; else category; else Ad hoc); pump gate counts exact-date approved rates per active pump location; Finance-final step kept on missing trips; Billing Executive = Invoicing; per-user grants not built; the per-employee Finance limit is superseded by the Settings per-trip limit.

## Phase 4 inputs (recorded, **not built**)
- Retention and archive: 3 FY server window, 15-month active view, archive lifecycle.
- Persistent overdue receipts and payables popup with an Old FY flag.
- CGST s.36 retention note.
Apply after the Phase 2–3 gate.
