# Phase 3 of 4 — Delivery, POD, invoicing and collections

Paste the instructions in this file into Claude Sonnet 5.5 in the Transit Desk coding workspace. Attach the [Transit Desk operating manual](https://chatgpt.com/library?file_id=libfile_e4383ed509348191871a3d5878381fec&account_id=personal) and [External Integration Guide](https://chatgpt.com/library?file_id=libfile_17cf8115236881918c842c0d2c0bc214&account_id=personal). For phases 2–4, use the same repository and provide the preceding phase’s committed handoff if it is unavailable in the workspace.

## Instructions for the agent

You own implementation and verification of this phase of **Transit Desk**, Advay Corporation’s private transport management system. Read the relevant manual sections and inspect the actual repository before changing it. The manual governs existing product behaviour. Where this prompt adds a design choice, test case, or extension, label it in the requirements matrix. If a financial, approval, or access rule is ambiguous, record the conflict and continue independent work without enabling the disputed behaviour.

Write working code, migrations, repeatable synthetic fixtures, tests, and operator instructions. Reuse existing architecture if viable. Greenfield reference stack is TypeScript, Next.js, PostgreSQL, Supabase Auth and private Storage, and Vercel. Use IST for business dates and effective times, UTC for stored instants, and integer paise or exact decimal calculations. Apply role, organisation and client scope server-side, including exports and object access. Preserve issued records and post adjustments as traceable events. Use transactional state guards, constraints, audit records, and stable request IDs for retries. Work in local/staging until production authorisation arrives. Never activate live messaging, payouts, tax filing or GL posting on mock evidence.

At phase close, update `docs/traceability.md` and create/update `docs/handoff/phase-0N.md` with completed rules, commit or branch, migrations, commands and actual outcomes, fixtures, known limitations, pending decisions, and external dependencies. Identify commands others can run to reproduce the results. Report blocked items with the precise missing input and working fallback. Do not mark a phase passed if a required acceptance case fails. Stop after handing off this phase. Move to the next prompt only when instructed.

## Outcome and prerequisites

Use manual §§9–10. Start from Phase 2’s persisted issued LR-A and LR-B and confirmed advances. Consume saved pricing and authority snapshots. Deliver role-scoped delivery and POD workflows, fixed km evidence, adjustments, client invoicing and approvals, customer collections, and daily backlog reports. Leave vendor final settlement and month-end posting to Phase 4.

### 1. Delivery, fixed kilometres and POD

1. **Trip > Delivery milestone.** Assigned users enter the actual delivery date and applicable milestone evidence. Distinguish delivery TAT from POD TAT. Record request, reason, reviewer and allowed edit where corrections require approval.
2. **Fixed Vehicle Kms.** Enter date, vehicle, opening km, closing km, opening proof and closing proof. Compute recorded km as closing less opening; block closing below opening and duplicate daily readings. Permit an authorised correction with traceable history. Retain photos in verified private storage. Daily readings must be retrievable as settlement inputs without re-reading the images.
3. **Record POD.** Capture reference, received date, soft-copy checkbox, and proof upload when soft. For hard-copy clients, require recorded physical receipt even if a soft proof exists. Determine POD policy from client then route/default per manual. Deadline = delivery date, or trip date when missing, plus TAT. Overdue requires unfinished POD and crossed deadline. Differentiate accepted POD from an uploaded but insufficient document.
4. **Late POD control.** Save service month, accepted POD date, and final-settlement-eligible month explicitly. A late POD moves the LR to its receipt month. When Phase 4 posts settlement, consume its month link as a lock. A controlled correction must preserve the original evidence and enter the proper review path.

### 2. Delivery adjustments and invoice approval

- Support Add post-delivery LR charge with LR, adjustment type (unloading, detention, toll, damage or shortage), client charge/credit, vendor charge/recovery, reason and supporting reference. Show proposed and approved amounts separately. Finance/Admin decides independently. Attribute approved client freight additions once; represent damage/shortage credits and vendor recoveries with linked records and a traceable sign. Preserve vendor-side changes for settlement; do not silently rewrite a posted invoice.
- **Client Invoices > Create invoice.** Choose client, invoice number, invoice date and up to 100 eligible LRs with accepted POD and recorded revenue. Display selected base freight/approved changes, pre-GST base, saved GST policy, GST, gross and links back to the LRs. Revalidate on commit. One active invoice per LR and unique invoice references. No cross-client mixing. Independent Finance/Admin approves or returns/rejects with reason. Reject releases the LRs for reassignment while retaining the audit history. Do not allow submission/receipt on a rejected draft.
- **Print and submit.** Generate the approved invoice. Invoicing sends it to the client through the authorised channel and records actual submission date in TMS. Calculate due date as submission date + saved credit days. Keep actual submission distinct from invoice creation, date and approval. Exports keep stable LR and invoice identifiers.

### 3. Collections, notes and revenue

- **Record receipt.** Enter receipt date, bank amount, reference, client TDS amount and its reference where applicable. Apply bank + TDS only to the approved submitted invoice, with no over-allocation or duplicate recording. Reject an invalid payment date or unsupported reversal. Keep receipt, outstanding balance and audit linked. Phase 4 bank reconciliation uses only the bank portion.
- **Add credit/debit note.** Record party, type, linked invoice/LR, unique reference, date, amount and reason. Manual notes require independent decision. Post once with explicit sign, audit and source linkage. If shortage/damage is represented by a linked system note, prevent the same adjustment from being booked again manually.
- For TMS reporting, approved invoice base enters sales in the invoice-date period. Approved client notes adjust sales in the note-date period. GST is not sales; submission starts collections follow-up; bank and TDS reduce receivable. Backlog LR revenue is an operational value. Prepare accounting export inputs, without silently treating an invoice action as external GL posting.
- Build **Morning Work**, scoped backlog counts/revenue and drill-down: POD pending from delivery or trip date, accepted POD waiting for invoicing from POD receipt, invoice pending submission from preparation date (distinguish waiting approval). Use 0–10, 11–30, 31–45 and >45 days and export underlying LRs. Add client/vendor trip counts, collections and party-wise overdue with separate not-due and 0–10, 11–20, 21–30 and >30 days. Avoid double-counting consolidated invoice LRs. Add tested refresh and actionable references.

### 4. Worked examples continuing the same trip

| Event | Fixture or expected result |
|---|---|
| Hard POD and month change | LR-A trip 29 Jan 2027, delivered 1 Feb, 3-day TAT gives 4 Feb due. Uploading soft proof on 3 Feb does not satisfy BuildCo's hard requirement. Physical POD accepted 8 Feb is late; eligible vendor settlement month becomes February. |
| Soft POD path | Use Client B from Phase 1. With soft-copy mode, record reference/date and attach a valid proof. Accept the POD. A missing upload stays pending. Keep this Client B LR outside the BuildCo invoice. |
| Adjustment and side separation | LR-A already contains ₹500 unloading in ₹12,500. Add a distinct approved extra client charge of ₹1,000 and vendor charge ₹300. Record damage recovery ₹500 against RoadFleet and authorised client damage credit ₹500. The client side is a linked credit; the vendor side reduces run cost. Never count the original ₹500 unloading twice. |
| Consolidated invoice | LR-A ₹12,500 + same-client LR-B ₹8,000 + approved extra client charge ₹1,000 = ₹21,500 taxable base. At configured example GST 18%, tax ₹3,870 and gross ₹25,370. Date 10 Feb 2027, submit 12 Feb, saved terms 30 days → due 14 Mar. |
| Rejection and notes | Reject one draft attempt and verify the LRs become selectable. Create and approve once. A separately approved ₹500 client credit reduces receivable to ₹24,870 and sales by ₹500 on the note date. If both dates are in February, net TMS sales for this fixture are ₹21,000 excluding GST. |
| Receipts | ₹20,000 bank receipt plus ₹1,000 recorded client TDS reduces ₹24,870 to ₹3,870. Replaying the receipt changes nothing. A later ₹3,870 bank receipt closes the balance. Statement reconciliation later sees ₹20,000 and ₹3,870, not an extra ₹1,000 deposit. |
| Odometer | V-FIX opening 10,000 and closing 10,300 with both proofs records 300 km. A second different reading for the same date cannot silently overwrite it. The February service period and proofs flow to Phase 4. |
| Boundaries | With a frozen as-of date evaluate 0, 10, 11, 30, 31, 45, 46 backlog days and due/overdue thresholds. Underlying row IDs must reconcile exactly to counts and LR revenue; submitted invoices leave the submission backlog. |

### Gate and phase 4 handoff

Prove hard/soft POD, late-month routing, km evidence, restricted assignment, approved/rejected charge and note flows, 100-LR boundary, same-client enforcement, maker/checker, duplicate invoice/receipt protection, due-date logic, revenue/receivable controls, and drill-down/Excel. Hand off fixture invoice and receipt IDs, immutable invoice calculations, note signs, delivery/POD dates, settlement eligibility month, vendor charges and recoveries, odometer evidence, receipt bank/TDS split and exports. Where manual rules are contradictory, publish an explicit sign-off item rather than slipping a new accounting rule into reports.
