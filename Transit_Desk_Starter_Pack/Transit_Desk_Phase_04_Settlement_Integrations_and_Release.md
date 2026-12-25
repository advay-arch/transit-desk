# Phase 4 of 4 — Vendor settlement, month-end, integrations and release

Paste the instructions in this file into Claude Sonnet 5.5 in the Transit Desk coding workspace. Attach the [Transit Desk operating manual](https://chatgpt.com/library?file_id=libfile_e4383ed509348191871a3d5878381fec&account_id=personal) and [External Integration Guide](https://chatgpt.com/library?file_id=libfile_17cf8115236881918c842c0d2c0bc214&account_id=personal). For phases 2–4, use the same repository and provide the preceding phase’s committed handoff if it is unavailable in the workspace.

## Instructions for the agent

You own implementation and verification of this phase of **Transit Desk**, Advay Corporation’s private transport management system. Read the relevant manual sections and inspect the actual repository before changing it. The manual governs existing product behaviour. Where this prompt adds a design choice, test case, or extension, label it in the requirements matrix. If a financial, approval, or access rule is ambiguous, record the conflict and continue independent work without enabling the disputed behaviour.

Write working code, migrations, repeatable synthetic fixtures, tests, and operator instructions. Reuse existing architecture if viable. Greenfield reference stack is TypeScript, Next.js, PostgreSQL, Supabase Auth and private Storage, and Vercel. Use IST for business dates and effective times, UTC for stored instants, and integer paise or exact decimal calculations. Apply role, organisation and client scope server-side, including exports and object access. Preserve issued records and post adjustments as traceable events. Use transactional state guards, constraints, audit records, and stable request IDs for retries. Work in local/staging until production authorisation arrives. Never activate live messaging, payouts, tax filing or GL posting on mock evidence.

At phase close, update `docs/traceability.md` and create/update `docs/handoff/phase-0N.md` with completed rules, commit or branch, migrations, commands and actual outcomes, fixtures, known limitations, pending decisions, and external dependencies. Identify commands others can run to reproduce the results. Report blocked items with the precise missing input and working fallback. Do not mark a phase passed if a required acceptance case fails. Stop after handing off this phase. Move to the next prompt only when instructed.

## Outcome and prerequisites

Use manual §11, earlier financial rules and connector register in the External Integration Guide. Start with Phase 3’s eligible LRs, verified advances, accepted POD dates, invoice and receipt records and bank portions. Complete Finance-led vendor settlement, reconciliation, reporting, file handoffs and end-to-end release evidence. Optional provider integrations go live only when the owner supplies access and authorises that release.

### 1. Monthly vendor settlement

1. In **Vendor Settlement**, select vendor, completed settlement month and unique bill reference. Preview included/excluded LRs and reasons. Fetch accepted POD, eligible month, previous final balances, locked settlement entries, approved adjustments and actual paid advances. Exclude already settled LRs and rows paid through legacy individual final balances. Resolve pending advance/payment exceptions before posting. Never count the same LR, fixed vehicle rent or advance twice.
2. Compute run cost. Trip work starts with approved LR vendor cost plus approved vendor charges less recoveries. Qualifying fixed work uses calendar-prorated rent and recorded eligible km × vendor maintenance rate. Group fixed runs per contract/vehicle/period under the manual’s eligibility policy and keep the underlying Daily Kms evidence. Provide a verified fixed-run override with amount and working reference when supported calculations cannot run. Keep contracted-days, bonus or onboarding recovery separately identified if the manual gives no automated formula.
3. Calculate vendor TDS using the recorded master policy and run-cost basis as specified in the manual. Net payable = eligible run cost − advances actually paid − vendor TDS. Capture review and post with calculation inputs, evidence and source revisions. For net payment, record actual date and UTR. Bank execution stays in the approved banking workflow.
4. Keep eligible vendor GST separate. Snapshot its configured rate and base (18% product setting in the manual). Finance enters GSTR-2B month and matched reference and retains review evidence. Record GST date/UTR only after verification. Validate and explain held GST and mismatches. Do not automate statutory determinations or mark a vendor bill verified from an unreviewed connector response.
5. Preserve posted settlement and POD position. Use traceable approved adjustment/reversal paths for valid later corrections. Use transactional guards on posting and duplicate bill/UTR handling.

### 2. Bank validation and month-end control totals

- **Payment Validation.** Enter statement date, direction, reference and amount manually. Add adapters only from bank-supplied samples after Finance confirms mapping. Stage file hash and line IDs, preview errors, prevent replay, reconcile file totals, and compare direction/date/reference and amount to recorded bank amounts only. Report matched, missing bank line, bank entry without TMS entry and mismatch. Support bank-authorised grouped payments by preserving constituent LR allocations and controls.
- **Month End.** Select reporting month. Export client invoices/receipts, vendor statements/net and GST payments, client margins including notes and pump discounts, toll and unloading reconciliation, POD/approval/submission exceptions, aged receivables and unmatched bank entries. Publish definitions and drill-down keys. Show LR operational revenue separately from invoice-date sales; bank collections and vendor cash are separate measures. Client TDS and diesel-only advances must not appear as bank deposits or outflows. Use month filter and agreed date bases consistently and reconcile report totals.
- **Accounting export.** Map source events to Finance-approved destination accounts and periods, using unique event IDs, amounts, posting dates, document references and control totals. Include manifest, rejected-row feedback and reversing/correction workflows. Keep external posting manual until separately authorised. Trial exports in a test company/ledger and reconcile balances.

### 3. Connector execution plan

| Connector group | What to configure and prove before enablement |
|---|---|
| P1–P5 platform | Confirm environments, private host/domain and callbacks, scoped identity and SMTP, private evidence, job retry/outbox, backup and restore for DB and files. Reuse staging setup from Phase 1. Run sandbox sign-in, access, monitoring and recovery tests. |
| B1 Excel | Verify Phase 1 master templates and preview; finalise bank, invoice, settlements and month-end export formats. Test leading zeroes and formula-neutralisation. Retain source hashes and query filters for reconciliation. |
| B2 bank | Obtain bank payout/statement fixtures. Validate verified sheet totals, synthetic payout file and import acknowledgements/rejections. Keep corporate-bank maker/checker and actual transfer external unless separately authorised. Statement intake must work manually if the bank presents an unsupported file. |
| B3 GST | Run Finance manual GSTR-2B capture and gating. If an approved real sample is supplied, stage parser import and exception review by GSTIN/period/vendor invoice. GSP/IRN/e-way bill stay conditional on legal owner decision, provider access and sandbox tests. |
| B4 accounting | Confirm actual ledger and import formats. Run export preview, test company import, duplicate replay and balancing control totals before Finance accepts a handoff. |
| C1 WhatsApp | Use a business-owned test sender, opted-in sample recipients and approved templates. Test webhook authenticity, delivery state, duplicate callbacks, rate limit/retry and stop switch. Keep manual follow-up and in-app notifications. |
| C2–C6 optional | FASTag issuer, client portals, fuel vendor, GST e-documents and maps/GPS each need named providers, permitted operations, credentials and samples. Use the separate integration guide’s setup steps and manual fallback. Label incomplete live provisioning accurately. |

For each integration store environment, owner, expected data, sample/approval needed, adapter status, logs, alert trigger, failure fallback and flag/rollback actions. Do not block completed core manual workflows if an optional provider is unavailable.

### 4. Worked close — use preceding fixtures

| Check | Expected result |
|---|---|
| LR-A final settlement in February | Accepted hard POD on 8 Feb after the due date moves January service into February. Booked cost ₹10,000 + approved ₹300 vendor charge − approved ₹500 damage recovery = ₹9,800. Already paid advance ₹7,000, including ₹2,850 diesel. At synthetic vendor TDS 2%, deduction ₹196. Net payable ₹2,604. |
| GST on LR-A | At 18% on eligible ₹9,800 run-cost base, GST ₹1,764. Before the matched period/reference record, GST pay action fails even after net pay is recorded. After verification, record a separate synthetic GST UTR for ₹1,764. Separate bank outflows are ₹4,150 original advance bank portion, ₹2,604 net and ₹1,764 GST. |
| Fixed vehicle V-FIX | February 2027 has 28 days. ₹28,000 × 14/28 = ₹14,000 rent. 300 verified km × ₹5 = ₹1,500. Run cost ₹15,500 before approved adjustments, advances and TDS. Test same vehicle/period twice, missing proof, and a supported override with recorded reference. |
| Bank match and mismatch | Compare a ₹4,150 debit for the advance UTR, ₹20,000 credit for the Phase 3 receipt and ₹2,604 net-settlement debit. These match by direction/date/ref. Replaying a file creates no extra rows. A ₹2,600 debit with the net UTR yields a ₹4 mismatch. A statement debit without an in-app entry is an exception. |
| Customer revenue and margin | Reconcile approved BuildCo invoice base ₹21,500 and approved ₹500 client credit to ₹21,000 February sales, excluding GST. Reconcile ₹20,000 + ₹3,870 bank and ₹1,000 client TDS to zero final outstanding. Fixture vendor trip costs for billing are ₹10,000 + ₹6,000, modified by ₹300 cost and ₹500 recovery. If both effects and ₹60 diesel discount are recognised once in the same report period, the example margin is ₹5,260. Do not apply the same cost or recovery twice. |

### 5. Final release gate and owner handoff

- Execute full CI and local/staging synthetic journeys across normal and missing trips, trip-based/fixed/per-tonne pricing, fuel and advances, both POD modes, lateness, charge credits/recoveries, invoice rejection/reissue, TDS and receipts, GST hold, settlement and bank exceptions.
- Reconcile source counts, LR numbers, open advances, invoice totals, client receivables, vendor balances, and historical links for the migration trial. Keep unmapped rows in a signed exception list. Test a clean install and upgrade plus restore of both database and evidence files.
- Provide demo accounts using safe local/staging onboarding, setup commands, deploy and rollback runbook, completed traceability matrix, UAT script, migration report, financial reconciliations, connector readiness register and open decisions. Distinguish implemented/tested, sandbox-proven, manual workflow available, blocked and outside scope.
- Verify application, migration and provider rollback/disable controls before any authorised production switch. Never claim a live connector or completed deployment without actual evidence and owner sign-off.
