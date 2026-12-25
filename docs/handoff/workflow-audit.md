# Workflow audit and revamp plan: status (local worktree)

Baseline measured on this worktree (git has no commits; everything is untracked): typecheck and lint clean, **299/299 tests**, smoke passes, **14/14 browser journeys**. The earlier 281/36 figures are superseded. Synthetic database and storage only. The clean-copy rehearsal has not been rerun since this turn's changes.

## Inventory (from the tree)
- 39 pages, 10 API routes (health, attachments, imports template, masters export, reports, advances export, bank/tally download, settlements overdue), 67 server actions in 5 files, 1 scheduled job (`scripts/run-reminders.ts`, dry unless enabled), **1 outbound sender** (`mailer.ts`: sign-in and invite links only).
- Staff navigation is grouped; Admin menu now is Overview, People & access, Work allocation, Settings, Imports, Audit & archive.

## Done this round
| Item | Status | Evidence |
|---|---|---|
| Admin Overview (`/admin`): setup progress, approvals waiting, failed imports, recent access/settings/import changes, direct links | built, owner-requested | smoke: Administrator sees it, Finance does not |
| Admin menu regrouped; staff groups renamed (Trips & POD; Billing, Finance & Reports); existing deep links unchanged | built | no route removed |
| CSV import across masters, old trips, opening balances | built earlier this session | tests/history-import.test.ts, browser journey 14 |

| People & access simplified: one list (name, role, On/Off, search), Add person with only name, email and role (code auto-numbered, advanced options folded away), one-click Switch off/on (ends open sessions), reporting managers and access history folded away; the Administrator cannot be switched off here | built | tests/admin-people.test.ts, browser journey 15 |

## Not built yet (owner-requested), with what blocks or sizes each
| Item | Status | Note |
|---|---|---|
| Admin-managed username/password, Admin reset with re-authentication, session revocation | **not built; needs owner choice** | The app uses emailed single-use links today (D-FIN-03). Plan says do not switch login before the owner confirms password vs optional Google. Session revocation on deactivation already exists (`auth_revoke_sessions`; test "deactivated user with an open session is cut off"). |
| Last active Admin protection, "Contact Admin" path, strong authentication for privileged accounts | needs verification / not built | The Administrator role cannot be changed in the form; deactivating the last Admin is not proved blocked. |
| Notification inbox, unread counter, toast, sound, mute, durable outbox, Admin queue view, event-to-email allowlist (trip creation, recorded payment, full and final settlement only) | **not built** | Nothing but sign-in links is sent today. Needs two owner confirmations: which event counts as "trip creation" and as "full and final settlement". |
| Import: employees/scopes staging, vendor KYC and bank change review, rates by period with overlap checks, diesel by pump and day, daily trip batches through the normal create service, fixed readings with proofs, advances/extra charges, delivery/POD, receipts and UTR matching, settlement and GSTR-2B evidence | **not built** | Only masters, old trips and opening balances exist. Daily trip CSV must go through the live approval flow and hard-copy LR rules, so it needs its own design and the real daily sheet layout. |
| Import Centre catalogue, per-module "Import CSV" buttons, error-CSV formula protection, restricted source download for KYC/bank CSVs, stable-ID matching instead of name | partial | One central `/imports` page exists; matching is by exact name or legacy key; the import error download is not formula-escaped beyond a leading-quote guard. |
| Controlled correction/reversal paths for approved invoices, ledger, UTRs, released batches | partial | Receipt and note reversal and balance resolutions exist; no Tally reversal path; no released-batch reopening. |
| Full per-workflow audit table (route, role, expected, actual, severity, evidence, fix, test) | not written | Needs a role-by-role walk; this file records only what was verified. |

## Walked and proved this round
Admin Overview and the staff/Admin menus render for all six roles in smoke; Operations/Finance cannot open the Admin overview. No other workflow was re-walked beyond the existing journeys.
