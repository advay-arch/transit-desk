# Phase 1 of 4 — Foundation, access and master data

Paste the instructions in this file into Claude Sonnet 5.5 in the Transit Desk coding workspace. Attach the [Transit Desk operating manual](https://chatgpt.com/library?file_id=libfile_e4383ed509348191871a3d5878381fec&account_id=personal) and [External Integration Guide](https://chatgpt.com/library?file_id=libfile_17cf8115236881918c842c0d2c0bc214&account_id=personal). For phases 2–4, use the same repository and provide the preceding phase’s committed handoff if it is unavailable in the workspace.

## Instructions for the agent

You own implementation and verification of this phase of **Transit Desk**, Advay Corporation’s private transport management system. Read the relevant manual sections and inspect the actual repository before changing it. The manual governs existing product behaviour. Where this prompt adds a design choice, test case, or extension, label it in the requirements matrix. If a financial, approval, or access rule is ambiguous, record the conflict and continue independent work without enabling the disputed behaviour.

Write working code, migrations, repeatable synthetic fixtures, tests, and operator instructions. Reuse existing architecture if viable. Greenfield reference stack is TypeScript, Next.js, PostgreSQL, Supabase Auth and private Storage, and Vercel. Use IST for business dates and effective times, UTC for stored instants, and integer paise or exact decimal calculations. Apply role, organisation and client scope server-side, including exports and object access. Preserve issued records and post adjustments as traceable events. Use transactional state guards, constraints, audit records, and stable request IDs for retries. Work in local/staging until production authorisation arrives. Never activate live messaging, payouts, tax filing or GL posting on mock evidence.

At phase close, update `docs/traceability.md` and create/update `docs/handoff/phase-0N.md` with completed rules, commit or branch, migrations, commands and actual outcomes, fixtures, known limitations, pending decisions, and external dependencies. Identify commands others can run to reproduce the results. Report blocked items with the precise missing input and working fallback. Do not mark a phase passed if a required acceptance case fails. Stop after handing off this phase. Move to the next prompt only when instructed.

## Outcome and scope

Use manual §§1–6. Deliver a private, navigable workspace where authorised staff can configure every prerequisite for a trip, enter revisions safely and import clean master data. Establish interfaces for later phases; actual trip, payment and invoice production actions belong in those phases.

### 1. Baseline and data model

1. Run the existing app and tests. Inventory schema, routes, hosting, permissions, live records and current workflow parity. Identify migration approach and preserve legacy IDs. Never overwrite a production workspace from an import.
2. Create versioned migrations, setup commands, role seeds, CI, local and staging environments and a secrets template. Define organisations, employees, assignments, masters, effective revisions, audit events, attachment metadata and import batches. Document keys, dependency order, status choices and historical references.
3. Establish permissions with server checks, database isolation and private attachments. Design the audit trail to record actor, transition, reason, time, scope, record and revision. Show field-level validation, safe archived records, loading and failure states. Disable future menu actions or show clear availability rather than fake success.

### 2. Roles and access operations

| Role | Operating capability to model and test |
|---|---|
| Administrator | Manages employee/access policies and workflow settings, receives escalations, reviews allowed financial/operational actions. |
| Operations Executive | Prepares assigned trips and related work. |
| Operations Manager | Reviews within effective All, Client, Region or Location scope. |
| Operations Head | Reviews operations and is first approver on missing trips. |
| Finance Head | Handles beneficiary setup, authorised advance/statement/receipt/settlement actions and permitted independent approvals. |
| Invoicing | Maintains assigned commercial records per verified matrix and prepares invoices/submission actions. |

Implement invite-only verified identity. Employee form: unique code, work email, full name, mobile, department, designation, role, status, access effective date/time, assigned clients, manager scope/value and Finance direct acceptance limit. Work email is read-only on existing employee form. Keep explicit client scope separate from the role. Determine exact current write permissions from the repository/manual and test denials. Allocate individual items for readings, milestones, POD and invoice submission. Capture edit request, reason, separate approver, time and applicable one-use authorisation. Revocation and effective dates must apply to backend actions, not just the menu.

### 3. Master screens to implement

| Screen | Inputs and operating rules |
|---|---|
| Client | Name, GSTIN, address, type, billing/POD contact, WhatsApp number, whole credit days, credit-start choice, soft/hard POD mode, days, default advance %, vendor cost mode and vendor share %. Keep visible credit-start choices documented, while current invoice due-date behaviour uses actual submission plus saved credit days. Round-trip all values and flag invalid percentages. |
| Client charge rules | Loading, unloading, FASTag, detention, driver bhatta, other. Each accepts No / Record only / Add to revenue. Other amount needs remarks when used on trip. |
| Client mandatory field switches | Driver, consignor name/address/GSTIN, consignee address/GSTIN, shipment, portal LR, goods invoice number/date, e-way bill number, container, seal, gate-in and gate-out. Later submission validates switches on the server. |
| Rate Master | Unique rate line ref, signed agreement ref, client, route, dedicated vehicle, vendor, model, order type, category, applicable from/to trip dates, separate IST activation, per-trip revenue and vendor payable overrides, advance override and invoice preparation days. |
| Model-specific rates | Monthly: customer/vendor rent, customer/vendor maintenance per km, customer performance bonus per tonne, Calendar days or Contracted days proration and onboarding advance recovery terms. Flexible: customer/vendor rates per tonne. Fixed term: customer billing basis, customer rate and vendor per-trip rate. Store unsupported automated bases/terms for reference and route to a verified per-trip input or workflow. |
| Place and route | Place name, state and Origin/Destination/Both. Route name/code, valid endpoints, default consignee, approval region and location, distance, transit days, POD days and hard-copy flag. Validate endpoint direction while preparing a route. |
| Vendor | Name, unique supplier code when supplied, state, address, mobile, email, contact person. GST registered flag, GSTIN, registration date, trade name, GST billing flag, effective GST timestamp and TDS % in records. Validate conditional fields. Placement status is a separate Pending / Approved / Suspended action with authorised actor and reason where applicable. |
| Vendor bank | Vendor, account holder, account number, IFSC, bank and account type. Account number is a string. Mask in lists/logs and reveal only to authorised Finance staff. Record revisions for later advance-sheet snapshots. |
| Driver and vehicle | Driver name, phone, optional vendor. Vehicle number, primary vendor, type, rated tonnes, insurance/permit/fitness expiry, allocating-vendor flag and selection for unregistered primary vendor, default driver, fixed flag. Display the effective billing vendor without changing historical LR snapshots. |
| Fuel masters | Diesel date/location/state, price per litre and Finance review status. Petrol pump name/location/state and discount per litre. Capture separate submission and approval actors, and rejection reason. |
| Workflow settings | LR prefix, continuous or calendar-year sequence, digits, starting sequence, Cement/Non-cement defaults 70%/90%, scheduled policy changes, default POD days and effective default client GST calculation. GST assumptions are product configuration. |

Provide client registration → **Save and set client rates**, per-client rate listing and scoped searches. Show whether a client lacks a current configured rate. Support archive/restore according to existing permissions. Preserve older price revisions: activation is an IST clock condition and applicability is a trip-date window.

### 4. Master import and preflight

Build template download and dry-run for applicable masters as an extension. Import parents before dependants. Validate unknown references, duplicate keys, date/percentage formats, inactive parties, row permissions and unsafe workbook content. Maintain preview, problem rows, batch ID, author, source hash and idempotent commit. Keep vendor approval, rate approval and role grants in their authorised channels even when rows came from Excel. Report obligations and eligibility before loading without generating an LR in this phase.

### 5. Worked setup — fixtures for all four phases

Use fake identities and non-personal bank placeholders. Use stable fixture IDs across later phases.

- **Client BuildCo**: hard POD, 3-day POD deadline, 30 credit days, 75% client default advance, per-trip contracted costs. Unloading adds to revenue. FASTag is record only. **Vendor RoadFleet**: approved and GST registered for the fixture, TDS policy example 2%. **Route R1**: approved endpoints selected from Place Master. **Vehicle V1**: linked to RoadFleet with documents valid through 31 Jan 2027, inclusive. Create separate expired and suspended fixtures.
- **Rate R1-A**: BuildCo/RoadFleet/R1, applies 1 Jan 2027, ₹12,000 freight, ₹10,000 vendor cost and 70% advance override. Create replacement **R1-B**, applies 1 Feb and activates at 09:00 IST that day, ₹13,000 freight. Verify a January selection stays at ₹12,000, and a February selection uses the active February rate; before 09:00 the scheduled revision must not apply. Preserve old rows and report “no eligible rate” where date/activation leave a gap.
- **Client B**: soft POD, 30 credit days, flexible ₹800/tonne customer and ₹600/tonne vendor at 10 tonnes, Non-cement default 90%. For a second BuildCo LR in phase 3, configure a **separate BuildCo rate/route line** with ₹8,000 freight and ₹6,000 vendor cost, plus an explicit 90% override. Two different clients must never share one invoice.
- **Fixed vendor and V-FIX**: distinct from RoadFleet. February 2027 calendar-day rental ₹28,000/month, maintenance ₹5/km, active service span 1–14 February. Add an approved fixed vehicle contract and date/rate references. Keep monthly costing for phase 4.
- **Finance limits**: Finch (Finance) ₹6,000, Casey (Finance checker) separately assigned. Manager North has effective client/region scope. A direct action for ₹6,000 is eligible, ₹6,000.01 is above the cap, and no configured limit routes positive amounts for escalation. Implement the actual approval state machine in phase 2.

### Gate and phase 2 handoff

Prove a new user can sign in, create each permitted master, link a rate after client creation, upload proof securely and reload persistent data. Show cross-org/out-of-scope denial, deactivation, exact IST/date boundaries and a duplicate import replay. Hand off the fixture IDs, lookup functions/interfaces for vendor, route, eligibility and rates, ability names, master values by role, upload API and migration steps. No real mail, payments or externally visible site changes are needed to pass.
