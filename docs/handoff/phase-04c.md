# Phase 4C handoff — HDFC batch and Tally export, synthetic templates (2026-12-22)

**Status: built and tested locally on synthetic data. Staging not assessed. Owner sign-off pending. Nothing deployed, no bank or Tally contact.**
Both files are **labelled synthetic placeholders** ("NOT FOR BANK UPLOAD", "NOT FOR IMPORT"). They exist to prove the preview, validation, reconciliation, duplicate control and audit trail. They must be replaced when Finance supplies the redacted HDFC template, the Tally import format and the ledger mapping.

## HDFC payment batch (`src/lib/bank.ts`, `/bank`, `/bank/[id]`, `/api/bank/[id]/download`) — closeout version
- **Flow:** prepare (Finance maker; freezes) → approve (a **different** Finance user; the database also refuses approver = preparer) → release on first download (file written from the frozen snapshot, checksum stored) → later downloads re-verify the checksum. Admin sees `/bank`, previews and reconciles; Admin cannot prepare, approve or download (full account numbers).
- **Lines:** (1) settlement base leg, (2) settlement GST leg (only after the GSTR-2B verification), (3) **advance-sheet lines**: a verified sheet's bank allocation per vendor with no recorded payment. **Diesel is never in an amount** (shown as information only). Held, cancelled, paid, returned, or already-settled LRs are blocked.
- **Frozen at prepare:** source amounts, the beneficiary bank snapshot (holder, account number copy encrypted, IFSC, hash), LR detail rows, totals and a hash over all of it.
- **Revalidated at approval and again at release** against live data: hold added after preparation, settlement no longer approved, payment recorded, amount changed, beneficiary bank details changed, frozen content altered. Any problem refuses the step and names the item. After release a hold or cancellation shows as a warning on the batch page (the file cannot be recalled: do not upload it, cancel the batch).
- **Duplicates:** one live batch per settlement leg and per (advance sheet, vendor), enforced by partial unique indexes; an advance LR on an approved settlement is blocked; cancelled batches free their lines; paid lines drop out of the preview.
- **LR detail:** every grouped line keeps one row per LR. Advance rows carry the LR's bank part (sum equals the line). **Settlement rows carry each LR's gross vendor cost as a reference only**: the net payable is per settlement (after advances, TDS, recoveries), so no per-LR split of the net is invented.
- **Payment recording is separate.** Prepare, approve, release and download insert no payment and post no ledger entry. UTRs are recorded in Vendor settlement or on the advance sheet; `reconcileBatch` shows awaiting, paid or mismatch per line.
- **Evidence logging:** the audit trail holds batch number, line counts, totals and hashes, never account numbers (tested).

## Tally export (`src/lib/tally.ts`, `/tally`, `/tally/[id]`, `/api/tally/[id]/download`)
- **Outcomes (closeout):** each voucher is exported, accepted (with Tally's identifier, unique per company) or rejected (with a reason). Finance records the test-company name and the import-log reference with the result. A replay of the same result is a no-op; a different identifier for an accepted voucher, or rejecting an accepted voucher, is refused; a rejected voucher goes back to the preview (its live flag is released) while accepted ones never do; a retry or partial rejection cannot duplicate an accepted voucher (partial unique index). **An export with any accepted voucher cannot be cancelled**; the reversal/correction path is not built (it needs the Tally version and voucher format). `validateMonthAgainstSample` compares a closed month's accepted vouchers with Finance's approved sample (count and total).
- **Preview** (Finance, Admin) for an IST period: each posted ledger entry becomes one balanced voucher (Dr/Cr pair) through a **synthetic mapping** (`SYNTHETIC_MAP`): client positive debits the client, vendor positive credits the vendor, negative flips; payments are Payment vouchers, credit and debit notes keep their types.
- **Validation**: an entry type with no mapping, a missing party, or an entry on a cancelled settlement blocks the whole period (listed). Zero amounts are skipped.
- **No duplicate export**: entries already in a live export are left out; the database refuses a second live export of the same entry (partial unique index). Cancelling an export (Finance, with reason) frees its entries. Nothing is sent to Tally.
- Generate and cancel are Finance only; download re-verifies the checksum; every step is audited and shown on the export page.

## Permissions (new)
`bank.view`, `tally.view`: Finance, Administrator. `bank.prepare`, `bank.approve`, `bank.download`, `tally.export`: Finance. Everyone else denied (permissions test, smoke).

## Tests (`tests/phase4c.test.ts`, 4)
Preview, role denials, GST gating, total reconciliation, duplicate-batch refusal, no payment recorded on generation, paid/awaiting/mismatch reconciliation, cancel rules, tampered file refused, audit trail; bad IFSC blocks a line; Tally mapping and totals, no double export (service and database), cancel frees entries, unmapped type blocks, audit trail.

## Waiting on Finance (not guessed)
Redacted HDFC bulk-upload template and field rules (column order, narration length, beneficiary limits, payment mode NEFT/RTGS/IMPS thresholds); Tally import format (XML vs other), company name, voucher types and numbering, ledger names and the entry-type to ledger mapping, GST ledgers, whether party ledgers are created on import.

## Not done / risks
- No bank acknowledgement or statement import and no automatic matching of UTRs from a bank file (blocked on Finance's acknowledgement and statement samples).
- No Tally reversal/correction path for accepted vouchers.
- Vendor payment vouchers use a placeholder bank ledger name.

## Verification log (clean copy: no `.env*`, data directories or `node_modules`; migration 013 applied from scratch)
Lint and typecheck clean. Vitest 16 files, **281 of 281**. Smoke: all checks pass (new: `/bank`, `/tally` role access; bank and Tally download 401/403/404). Browser 36 of 36. The working tree also passed `scripts/e2e.sh all` (12 of 12 browser). Not run: screen-reader pass, staging.
