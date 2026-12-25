# Transit Desk external integration guide

Use this guide with **Transit_Desk_Sonnet_5_5_Meta_Prompt.md** and the [Transit Desk operating manual](https://chatgpt.com/library?file_id=libfile_e4383ed509348191871a3d5878381fec&account_id=personal). This is a setup and verification guide. No provider accounts have been connected.

## Connector register

| ID | Connector or external boundary | Release requirement | Input owner |
|---|---|---|---|
| P1 | Hosting, domain, TLS, CI/CD | Required for rollout | Technical owner |
| P2 | PostgreSQL and staff identity | Required | Admin and technical owner |
| P3 | Staff invitation / sign-in email via SMTP | Required if using invite links or email sign-in | Admin and IT |
| P4 | Private files, backups and restore | Required for POD / odometer evidence | Operations and IT |
| P5 | Background jobs, alerts and monitoring | Required for production operations. External channels are optional | Technical owner |
| B1 | Excel master migration, invoices and reports | Master import is a build extension. Manual imports/exports need no external API | Operations and Finance |
| B2 | Bank payout files and bank statements | Required as a Finance-operated file/manual workflow. Bank-specific profiles need samples. Live API is conditional | Finance and bank |
| B3 | GST Portal / GSTR-2B match evidence | Required Finance verification. File ingest and live GSP retrieval are extensions | Finance and tax owner |
| B4 | Accounting / general ledger | Required Finance export and posting handoff. Tally or another adapter depends on selected system | Finance |
| C1 | WhatsApp Business | Requested channel. Build behind a flag after business onboarding | Operations and Admin |
| C2 | FASTag / toll issuer or fleet feed | Conditional. Manual LR capture and reconciliation remain available | Operations and issuer |
| C3 | Client bid / dispatch portals | Conditional per named client and API agreement | Client relationship owner |
| C4 | Petrol pump or fleet fuel feed | Conditional. Manual diesel workflow remains available | Finance and pump/fuel vendor |
| C5 | GST e-invoice / e-way bill through authorised provider | Conditional. Implement only after entity-specific applicability and provider approval | Finance and tax owner |
| C6 | Maps, GPS or telematics | Optional extension. Place/Route Master and odometer capture work independently | Operations and fleet provider |

The LR numbering engine, rate calculator, PDF generation, ageing dashboards, XLSX writer and approval engine are application features. They need no external API. Claude Sonnet 5.5 is the development agent. It is not a runtime TMS connector.

## Order of implementation

1. Establish local and staging environments, user identity, DB, private storage and a test email sender. Seed only synthetic records.
2. Build the manual workflows and generic file templates. Collect redacted sample files in parallel. Test pricing, role restrictions and approvals before implementing outbound flows.
3. Add and test the real bank-format parser/exporter and Finance’s accounting mapping. Keep approval and payment execution separate.
4. Enable client-approved channels in sandbox. Validate independently before each production flag is enabled.
5. Have the owners sign off on scope, credentials, allowed data, reconciliation, monitoring, disable switch and rollback. Keep settings disabled where access is missing.

## P1. Hosting, domain, TLS and CI/CD

1. Confirm the existing repository and host. If the current site is a reference or has active records, retain it until migration counts, balances and rollback are verified. For greenfield, connect the private repository to a Vercel project.
2. Create separate development, staging and production environments. Attach matching auth, DB, storage and integration credentials. Disable preview access to production services. Restrict preview and production access according to the business owner’s instructions.
3. Configure the company domain and TLS on the host. Register exact HTTPS sign-in callback and provider webhook URLs per environment. Record ownership and renewal contacts.
4. CI must run lint, types, build, DB migrations on disposable instances, calculation and permissions tests, integration fixtures, and browser workflows. Protect release branches through repository settings and require review before production deploy.
5. Run staged migration and restore rehearsals. Reconcile record counts, identifiers and approved financial totals. Store deployment ID, schema version, cutover sequence and rollback actions. A rollback test must cover data compatibility as well as app version.

[Reference hosting environment configuration](https://vercel.com/docs/environment-variables)

## P2. PostgreSQL and staff identity

1. Reuse the existing provider when viable. Otherwise create separate Supabase projects for staging and production and initialise versioned Postgres migrations.
2. Enable invite-only staff identity. Admin creates an active Employee Master entry tied to the verified work email, then invites the user. Configure accepted site/callback URLs. Store published role, scope and effective date in app tables controlled by Admin.
3. Apply company/client/role scope on all reads, writes, downloads and exports. Enable Row Level Security on exposed tables and storage objects. Keep privileged keys server-only. Implement revocation for inactive employees and use verified server-side sessions.
4. Run the role matrix as Operations Executive, both operations approvers, Invoicing, Finance and Admin. Include unauthenticated, deactivated, out-of-scope client, orphaned session and cross-company access tests. Test maker/checker using distinct users.
5. Verify historical LR and settlement references survive migration, with records traceable to legacy IDs. Use a dry run and exception report before cutover.

[Supabase server-side auth](https://supabase.com/docs/guides/auth/server-side/nextjs) · [Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security)

## P3. Staff email / SMTP

1. IT selects an approved SMTP provider and a company-controlled sender domain. Verify the domain and configure the provider’s required DNS records. Use a sandbox sender or recipient allowlist for staging.
2. Add SMTP host, port, sender, username and a scoped secret in the auth provider configuration. Register the exact client redirect links. Keep secret values out of chat, source and change tickets.
3. Create invite, sign-in and reset templates as applicable. Test delivery, expiry, stale-link reuse, disabled account and bounce handling. Route auth mail independently of operational notification mail where practical.
4. Set alerting for delivery failures and define how Admin reissues a link. App approval actions remain authenticated in Transit Desk.

[Supabase custom SMTP setup](https://supabase.com/docs/guides/auth/auth-smtp)

## P4. Private documents and backup

1. Set up private buckets for POD, odometer proofs and restricted Finance source files, or equivalent separation in the existing object store. Retain generated invoices/LRs as required by the agreed retention policy.
2. Attach each object to its organisation, record, upload actor, type, checksum and capture time. Limit size and media type, quarantine unsafe uploads, sanitise names and authorise each download. Use expiring links. Never put a public link to an uploaded proof on an LR or message by default.
3. Back up the DB and object contents under separate jobs with matching manifests and retention. Record policy for deletion, restoration and access. Database backups in Supabase do not include the object bytes.
4. Upload a valid POD and odometer image in staging. Confirm unauthorised download fails, permitted preview works, and a restore test recovers the file, checksum and link to the trip.

[Private bucket configuration](https://supabase.com/docs/guides/storage/buckets/fundamentals) · [Supabase backup scope](https://supabase.com/docs/guides/platform/backups)

## P5. Jobs, alerts and monitoring

1. Use the selected platform’s scheduler and an outbox/worker backed by durable DB state. Enqueue events after commit with a stable key and bounded retry. Keep vendor-channel outages outside approval transactions.
2. Run reminder generation and ageing evaluation on agreed IST intervals. Preserve the in-app Morning Work queue as the primary workflow. Enable email or WhatsApp delivery only for approved events and recipients.
3. Alert IT and the process owner on failed jobs, stuck events, webhook errors, backlog or backup failures. Redact payment, identity and document contents from logs.
4. In staging run the same job twice, replay a failed notification, simulate downtime, and verify that ageing and approval status remain correct without duplicate sends.

## B1. Excel migration, printable documents and exports

1. Collect the latest approved master workbooks and a redacted sample for each master. Write explicit templates and load parents before dependants. Start with clients, places, vendors and employee mappings, then dependent routes, vehicles, rates and assignment records as applicable.
2. Validate headers, date formats, rates, duplicates, foreign keys and role-controlled fields. Make preview a separate action from commit. Use stable natural/legacy keys and force users to resolve ambiguous links rather than silently merge.
3. Generate printable LR/invoice and XLSX operational/Finance exports inside the application. Require approval before final invoice output and apply the same access restrictions as the source screens.
4. Compare input, accepted and rejected counts and check control totals. Test repeated upload, partial errors, leading zeroes in identifiers, and cell content that spreadsheet apps might interpret as a formula. Keep the source workbook and row error report restricted.

## B2. Bank payout and statement reconciliation

### Bank-specific advance payment file

1. Finance obtains each bank’s official corporate-upload specification, sample input, validation rules and rejection/acknowledgement format. Confirm debit account, mandatory columns, delimiters, naming rules, available payment modes, beneficiary setup and handling of bank holidays/cut-offs with the bank.
2. Map a verified Advance Sheet into one explicit bank profile. Use the saved beneficiary name, account and IFSC, payout amount excluding diesel, and an internal reference. Preserve per-LR allocations even if the bank requires one vendor payment for multiple LRs. Reconcile total rupees and payee count against the verified sheet.
3. Preview and validate the file, persist its format version, export time, hash and the set of payment references, and expose it only to an authorised Finance user. Prevent accidental re-export as a new payment batch.
4. Finance uploads the file through its approved corporate banking channel and completes bank-side maker/checker. Record acknowledgements, applicable rejection reasons and actual UTR/date when execution is confirmed. Finance handles rejected lines as exceptions linked to the original batch.

### Bank statement intake and optional API

1. Obtain redacted statements for every relevant account in the bank’s exported CSV/XLSX or other supported format. Confirm debit/credit direction, booking date, transaction ID, narrative, UTR, currency and amount. Use manual entry for lines without a supported parser.
2. Import to a staged register with file hash, source account, source IDs, preview and row-level issues. Detect duplicates on repeat import. Match against approved records by direction, date, reference and amount. Flag uncertain matches for Finance review. Keep client TDS outside the bank amount.
3. Test bank-only line, book-only line, amount mismatch, repeated statement, same UTR across legitimate LR allocations, batch rejection, diesel-only row and a refund/reversal. Tie the imported debit and credit totals to the source.
4. For an API, request bank-approved sandbox documentation, access, webhook signing or polling specification and limits. Start read-only reconciliation. Introduce payout initiation only after separate approval, a bank-approved maker/checker design and live sign-off. Until then, keep the file / corporate banking route.

## B3. GSTR-2B verification

1. Finance chooses the correct entity GSTIN and return period. In the GST Portal, open the Returns Dashboard and the GSTR-2B tile. Download the available Excel or JSON evidence, or continue with the manual match entry described in the manual.
2. Restrict uploads to Finance. Store the source file, period/GSTIN and checksum. If implementing the file adapter, normalise supplier GSTIN, document number/date, tax amounts and adjustment types without altering the source values.
3. Compare against the vendor bill evidence and route ambiguous, amended, partial or mismatched rows to Finance. Persist the reviewer, period, matched reference and verification time. Keep the GST payment gated until verified. TMS matching records evidence and does not determine statutory eligibility automatically.
4. Test a matched bill, missing bill, wrong GSTIN, mismatch, repeated file, amendment and the pre-verification GST payment block. The net portion remains a separate workflow.
5. For live retrieval, select a GSTN-listed GSP, confirm it supports the required operation for the relevant GSTIN, and follow its authorisation and sandbox process. Do not automate portal login or bypass MFA.

[GST Portal GSTR-2B manual](https://tutorial.gst.gov.in/userguide/returns/Manual_gstr2b.htm) · [GSTN GSP ecosystem](https://www.gstn.org.in/gsp-ecosystem)

## B4. Accounting handoff and optional ledger adapter

1. Finance confirms the actual accounting software, company, version, posting policy, chart of accounts and cost centres. Obtain a redacted export/template from that installation. TallyPrime is one possible destination.
2. Agree event-to-voucher mappings for approved invoices, approved notes, receipts/client TDS, vendor bills/vendor TDS, advances, and net and GST disbursements. Specify dates, ledger codes, external reference, amounts, GST fields, and linkage to the source invoice/LR/settlement. Finance signs off on classification and period handling.
3. Produce a validated period export and a manifest including source event IDs, rows and control totals. Approve the file and trial it in a test company. For TallyPrime, use the supported Excel/XML or other format for the installed release and map fields before importing.
4. Capture imported/rejected status and voucher identifiers. Reconcile sales, GST/TDS, bank, receivables and vendor balances to both systems. Test a re-import, rejected voucher, credit note, correction and closed period.
5. Enable API or automated posting only after Finance approves the mapping and sandbox controls. Keep dry-run and approval gates, idempotency and accounting reversal procedures. Preserve standalone exports when the provider is down.

[TallyPrime import documentation](https://help.tallysolutions.com/tally-prime/data-exchange-tally-prime/import-data-in-tally/)

## C1. WhatsApp Business

1. Confirm the business-owned Meta portfolio, WhatsApp Business Account and sender phone number, or choose an approved Business Solution Provider. Capture recipient consent and preferences and define which sample events can be sent, such as an LR notice or POD reminder.
2. In Meta’s test setup, use approved test recipients. Record business account ID, phone number ID, API version, scoped system credential, app secret and webhook verification settings in the secret store. Configure required production verification and templates with the business owner.
3. Implement a send adapter from the outbox using approved templates where required. Map event ID and recipient to the provider message ID. Configure an HTTPS webhook, verify the callback challenge and validate incoming signatures before processing. Deduplicate deliveries and receipt events.
4. Test opted-in and opted-out recipients, template rejection, callback verification, duplicate webhook, delayed delivery, retry and stop switch. Use authenticated document links for sensitive evidence. Record inbound messages as communication evidence unless and until staff validate the corresponding POD or approval.
5. Enable production sending only for approved audiences, templates and events. Keep in-app follow-up functional if delivery fails.

[Meta WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview)

## Conditional connectors with provider-specific onboarding

| ID | Enrol and obtain | Implement and prove |
|---|---|---|
| C2 FASTag | Identify the fleet’s issuer and corporate account. Request a redacted export and licensed feed/API terms if offered. Confirm tag-to-vehicle mapping, transaction reference, timestamp, crossing, charge and refunds. | Import and deduplicate issuer entries, match by tag or vehicle and time window to the LR, and review ambiguous or reversed charges. Test wrong tag, repeat import and refunds. Preserve manual toll capture. |
| C3 Client portal | List each client’s actual portal. Request a documented API/export and explicit permission for the operations requested. Obtain sandbox credentials and redacted samples. | Start with bid/dispatch import and external references. Assign an owner to resolve duplicate or ambiguous trips. Test a cancelled dispatch, replay and cross-client isolation. Enable bidding or status write-back only after client approval. Use a manual portal reference if access is unavailable. |
| C4 Fuel vendor | Confirm the pump/fleet provider, supported export/API and contract rules. Request receipts with vehicle/LR reference, date, litres, rate, discount and reference. | Import as evidence, reconcile to recorded diesel allocation and send variances for Finance review. Test duplicate receipt, split fill, wrong pump and rate mismatch. Keep Diesel Rate and Petrol Pump Masters authoritative for approved calculations. |
| C5 GST documents | Finance confirms applicability and chooses an authorised provider. Obtain official sandbox specs, authorised credentials and representative invoice or consignment inputs. | Field-map from approved source records. Review validation errors, handle duplicates and cancellations, and retain provider acknowledgements and identifiers. Test issue, rejection, repeat, cancellation and outage. Keep e-way bill references captured manually and keep live generation disabled until signed off. |
| C6 GPS/maps | Confirm a real use case and the company’s mapping/telematics vendor, permissions and retention. Obtain provider test credentials and vehicle IDs if needed. | Keep route names and trip choices in master data. Validate the device mapping and audit incoming coordinates. Test stale signal, mismatched device and offline input. Require approval before distributing tracking links. |

## What to collect before connecting real accounts

- **IT/Admin:** repository and deployment ownership, domain/callback settings, selected identity provider and access rules.
- **Operations:** redacted master and historic LR samples, POD and km proof samples, client portal names and permitted exports, FASTag issuer and fuel provider.
- **Finance:** bank payout and statement samples, approval limits, accounting system/version and approved voucher mappings, GSTIN/period examples and redacted GSTR-2B evidence.
- **Communications owner:** Meta business and sender details, approved recipients/consent process, and templates and events permitted for external sending.

For each connection keep its owner, sandbox and production credential references, environments, version, enabled status, acceptance run, exception owner and disable/rollback procedure. Keep secrets in the environment secret store and real samples in restricted storage.
