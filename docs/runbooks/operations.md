# Transit Desk operations runbooks (staging first; production only on the owner's explicit authority)

Nothing here has been executed against a hosted service yet: no Supabase, Netlify, Resend or BookMyHost credentials existed during the build. Every step marked **[unverified hosted]** is written from the code and the provider's documented behaviour and must be run once on staging before it is trusted. Values never go in this file, in Git, in logs or in chat.

## 1. Secrets and settings
| Name | Where it lives | Notes |
|---|---|---|
| `DATABASE_URL` | Netlify scoped setting (runtime) | App role (`td_app`), Supabase pooler transaction mode (port 6543), `sslmode=require`. Not the owner. |
| `DATABASE_OWNER_URL` | CI / company runner only. **Never** in the Netlify runtime scope | Direct or session connection (5432). Used for migrations and the reminder job's organisation list. |
| `APP_SECRET`, `BANK_ENC_KEY`, `ARCHIVE_ENC_KEY` | Netlify scoped (secret) and the company runner | 32+ random chars; 64 hex; 64 hex. Rotating `BANK_ENC_KEY` or `ARCHIVE_ENC_KEY` needs a re-encryption step that is **not built**. Back the keys up separately from the data. |
| `APP_BASE_URL` | Netlify per context | Exact https URL of that environment. Staging and production differ. |
| `SMTP_*`, `MAIL_FROM` | Netlify scoped (secret) | Resend SMTP; the sender must be the verified company-domain address. |
| `S3_*` | Netlify scoped (secret); production values never in deploy previews | Private bucket, path-style. |
| `SHOW_DEV_LINKS` | must be unset/false when hosted | `npm run preflight` fails if true. |

Setup order **[unverified hosted]**: create the blank Supabase project (staging) → create the `td_app` role (`create role td_app login password '…' nosuperuser nobypassrls;`) and the owner connection → set the env names above in the correct scope → `npm run preflight` → `npm run db:migrate` from the runner → `npm run db:seed` (synthetic only) → deploy the reviewed branch → `npm run preflight` again against the live settings.

## 2. Deploy (staging)
1. Branch reviewed and the clean-copy suite green (`docs/handoff/final-closeout.md`). 2. Netlify builds the branch with `next build`; deploy previews get **no** production secrets. 3. Run `npm run preflight`; every line must PASS. 4. Smoke the sign-in email, one upload and download, one Excel export. 5. Automatic production release stays off; production needs the owner's written go-ahead and a separate site/context.

## 3. Database backup, rollback and recovery **[unverified hosted]**
- Supabase backups are the provider's; also take a logical dump from the runner before every migration: `pg_dump "$DATABASE_OWNER_URL" -Fc -f backup-<date>.dump`; keep it on company storage, off the server.
- Migrations are ordered, run once (`schema_migrations`) and each runs in its own transaction. A failed migration rolls back and stops the run; fix forward. **There are no down-migrations.** Rollback = restore the pre-migration dump into a fresh project and repoint `DATABASE_URL`.
- `--reset` is refused on any non-local host.
- Verify recovery by restoring the dump into a scratch project and running `npm run preflight` (schema version must equal the migration count) and one reconciliation (section 6).

## 4. Backups of files and the archive
- Attachments, bank files and Tally files live in the private bucket under `private/`, `bank/`, `tally/`. Enable bucket versioning/replication on the BookMyHost side **[unverified hosted]**.
- The year archive is built and verified on the **company-controlled runner** (not Netlify): `/archive` packages to local disk encrypted (AES-256-GCM); Finance verifies it **and** an independent copy (`backup_dir`) by checksum; the Administrator approves removal. Real removal is **not built**. Restore from the archive is read-only (`retrieveLr`, `retrieveLedger`); restore into the live database is **not built**.

## 5. Payment-file review (HDFC) — synthetic until Finance supplies the template
Finance A prepares (frozen snapshot) → Finance B approves (re-validated) → Finance B or A downloads (re-validated again; file written once, checksum stored) → Finance **reviews the file against the batch page** (count, total, beneficiaries, IFSC last digits, LR detail) → uploads to the bank by the existing process → records each UTR in Vendor settlement / the advance sheet (a separate step) → the batch page shows paid, awaiting or mismatch. If a hold, cancellation or bank-detail change appears after release, the batch page shows a warning: **do not upload; cancel the batch** and prepare a new one. Never open a batch file on a shared screen: it holds full account numbers.

## 6. Tally acknowledgement — synthetic until Finance supplies the format
Generate the export for a period → import into the Tally **test company** → on `/tally/<export>` record the company name, the import-log reference, and per voucher `accepted` (with Tally's identifier) or `rejected` (with the reason). Rejected vouchers return to the next preview; accepted ones never do. An export with an accepted voucher cannot be cancelled: corrections need the approved reversal path (**not built**; needs the Tally version and voucher format). Compare a closed month's accepted count and total with the approved sample (`validateMonthAgainstSample`).

## 7. Import (masters now; open items and history later)
Masters: `/imports` previews every row (New / Duplicate / Blocked), downloads row errors, keeps the source file, and creates only (no update policy yet). Open items (unpaid invoices, unpaid vendor balances, advances) and historical transactions have **no importer**: the source layout is unknown. Procedure once files exist: dry run → reconcile counts and unpaid amounts to the source totals → clarify duplicates with the owner → commit on staging → compare → repeat on production only with authority. Completed history outside the server window is archived locally, not imported.

## 8. Role onboarding and offboarding
Employee Master is the authority. Administrator creates the employee, assigns the role and any client/manager scope with an effective date, then **Invite** (email link, single use, 72 h). First login creates a server session (12 h). Offboarding: set the employee inactive or end the access row; the next request fails closed (no session survives deactivation). Registration is not public: there is no sign-up page.

## 9. Scheduled jobs
Reminders (`npm run reminders`) once a day at 09:30 IST on the runner or a Netlify scheduled function **[unverified hosted]**; it refuses to run if `DATABASE_URL` and `DATABASE_OWNER_URL` point at different databases. Archive prompts need no job: the dashboard computes them from 1 March. Record each run's output in the operations log.

## Sign-in and the first Administrator
- Two ways in: Google (Neon Auth; needs the Google provider switched on in the Neon console and this site's URL trusted there) and an emailed 6-digit code (15 minutes, 5 guesses, 5 codes per 15 minutes). Both only admit an **active employee whose work email matches**. A Google account that is not an employee lands on "not linked" — that is by design.
- An empty database has **nobody who can sign in**. Create the first Administrator with the owner connection:
  `DATABASE_OWNER_URL=… npm run admin:bootstrap -- vibhay@advaycorp.in "Full Name" [--retire asha@example.test]`
  It creates the organisation (code `ADV`) if none exists, grants Administrator, and with `--retire` switches off the old login and revokes its sessions. Safe to run twice.
- Codes are emailed only when `SMTP_HOST` and `MAIL_FROM` are set. Without them the page says so (or shows the code when `SHOW_DEV_LINKS=true`, staging only).
- Signing out ends only that browser's session. Deactivating a person ends all of theirs.
