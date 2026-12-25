# Phase 4A handoff — monthly vendor settlement (2026-12-22)

Status: **local-verified, owner sign-off pending.** Staging not assessed. Nothing committed, pushed or deployed. Synthetic data only. No real payment, bank API, GST-portal call or outside message exists: UTRs are typed in by Finance. Phase 2 and Phase 3 sign-offs are unchanged (pending).

## What was built (migration 010, `src/lib/settlements.ts`, `/settlements`)
1. **Preview** (Billing, Finance, Admin view). Vendor + month → eligible LRs and a reason for every excluded LR: pending POD, late POD moved to the next month, day-46 forfeiture, month closed so moved to the next open month, eligible in an earlier month, and already settled (with the settlement number).
2. **Vendor balance.** Approved vendor cost (Finance-approved amount on fixed LRs, else the quote) + approved extras (Admin-approved where the client does not reimburse) − recoveries − advance paid (**bank** and **diesel** separate) − extras already paid = *balance before deductions*. Then vendor **TDS** at the Vendor Master rate and **onboarding advance recovery**. The result is the **non-GST payable**. **GST** is a separate amount at the Settings vendor GST % on a GST-billing vendor. The GST-billing vendor and the Finance-selected beneficiary are separate columns; the beneficiary defaults to the LRs' advance payee, and Finance picks one at approval when LRs differ. Maintenance and performance bonuses are deferred (stated on screen).
3. **Approval and payment.** Billing (Invoicing role) prepares; a different Finance user approves. Approval recomputes from live facts and must match the prepared hash, then freezes the calculation (a database trigger blocks any later change except the hold fields). One live settlement per LR (partial unique index) and one prepared draft per vendor and month. Payments are full-amount only, one per part, with a UTR unique across settlement and advance payments. Finance can record the **non-GST payment first**. The **GST payment is refused until Finance records the vendor invoice as verified in GSTR-2B** (invoice no., date, GSTIN equal to the Vendor Master, period, amount equal to the settlement GST), then paid with its own UTR. Finance can place and release a hold, which blocks payment.
4. **Ledger, margin, overdue.** Approval posts vendor ledger entries once (cost, advance applied, TDS, onboarding recovery); verification posts GST; each payment posts a debit. Source keys make a repost impossible. Approval writes `settlement_finalisations` (cost + extras − recoveries) so gross margin includes the LR. `GET /api/settlements/overdue` and the `/settlements` banner list approved settlements past due with money payable (unverified GST is not yet payable, so not overdue), with any hold. The popup itself is Phase 4B.
5. **Month close.** Finance closes an ended settlement month; accepted unsettled LRs and later PODs roll to the next open month.

## Acceptance, reproduced in `tests/settlement.test.ts` (and the browser journey)
- **RECONUTR0001**: ₹7,000 advance (bank, beneficiary FixedFleet, GST-billing vendor RoadFleet); ₹10,000 + ₹300 − ₹500 − ₹7,000 − ₹100 = **₹2,700 balance before other deductions** (`270000`), the same figure the trip view shows. With the fixture vendor TDS 2% (₹196) and a ₹500 onboarding recovery the non-GST payable is ₹2,004.00 and GST at 18% is ₹1,764.00.
- Duplicate approval, duplicate settlement, a second live line for one LR, frozen calculation, stale inputs, several LRs for one vendor, POD day 45 versus day 46, closed-month rollover, GST payment before verification, hold, overdue, role and scope denials.

## Assumptions and flags for the owner
- TDS applies to the pre-GST gross (cost + extras − recoveries) at the Vendor Master rate; preparation is refused if the rate is blank (0 is a valid entry). No threshold or no-PAN rate logic.
- Vendor GST % and the due days (default **7**, an assumption) live in Settings; a blank GST % refuses preparation for a GST-billing vendor.
- A day-46 forfeited LR is excluded and any advance already paid on it is **not** recovered here.
- GSTR-2B verification is a typed attestation; nothing is fetched from the GST portal.
- Settlements need an unscoped role (a client- or region-scoped role is refused), because a partial settlement would be wrong.
- Onboarding advances are recorded by Finance; the Vendor Master "terms" text is not parsed. Recovery is capped at the outstanding advance.
- Administrator can view but not prepare, approve or pay. "Billing" is the Invoicing role (proposed mapping, needs sign-off).

## Not done
Dashboard popup UI, Old FY flag, retention/archive, GSTR-2B import, HDFC file, Tally export, bonus settlement, real payouts, deployment, hosted scheduler choice.
