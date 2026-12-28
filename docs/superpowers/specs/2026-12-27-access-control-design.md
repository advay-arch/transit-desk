# Access control revamp: design (approved by the owner in conversation, 2026-12-27)

## Intent
The Administrator must be able to decide exactly what each person can do, see who reports to whom, and change both after saving. Today the permission grid is read-only (about 90 internal codes, written into the code), and a reporting manager cannot be changed from the person's own page. Everything about access is Administrator-only: nobody else sees these screens, their menu entries or their search results.

## Goals
- A new job type, **Finance Executive**: prepares and records, does not approve or pay.
- Roles stay as starting points (seven job types). Each has an editable **preset**. Each person has an **Access** section: the preset, plus individual ticks/unticks.
- Permissions are shown as plain sentences grouped in the order a trip moves (Request, Approve and LR, Advance, Delivery and POD, Billing, Collections, Vendor, Bank and Tally, Reports, Setup).
- Anyone can report to anyone active (no loops). The person's page has a "Reports to" editor; the Managers page becomes a who-reports-to-whom tree.
- Changes apply on the next request, are audited with who and why, and can be reset to the preset.

## Non-goals
- Custom-named roles (68 places in the code act on a role name: manager scope, the review chain). Not now.
- Time-dated permission changes. Role presets and exceptions apply immediately; role and access *revisions* keep their dates as today.

## Anti-goals
- Locking the Administrator out: the Administrator always has every ability.
- Letting anyone but the Administrator manage access: `employee.manage` can never be granted to anyone else.
- Weakening person-level separation: nobody approves their own work, whatever they are granted.

## Approaches considered
A. Roles as starting points plus per-person access (chosen). B. Fully custom roles: biggest rewrite, risky. C. Per-person only: ~90 ticks per new person.

## Design
- Tables `role_abilities (org, role, ability, allowed)` and `employee_abilities (org, employee, ability, allowed, set_by, reason)`. A row exists only where it differs from the default: code default < role preset change < person exception.
- `loadActor` merges them into `Actor.overrides`; `can()` reads defaults, then overrides. The Administrator is always allowed; `employee.manage` is allowed for the Administrator only.
- `src/lib/ability-catalogue.ts` gives every ability a plain sentence and a group; a test fails if an ability has no sentence.
- Screens (Administrator only): People & access → person page (Access, Reports to), Role presets, Reporting tree.
- A reporting manager must be able to review trips (`trip.review`), because requisition routing needs a reviewer. Otherwise the Administrator is told what to grant first.
- The review-chain check uses `trip.review` instead of the role name for the chosen manager.
- Finance Executive defaults: view ledgers, reports, bank and settlements; prepare advance sheets and bank batches; record receipts and follow-ups. No approval, payment, KYC or rate approval.

## Decisions to record
- Reverses D-ADM "roles are fixed by release": presets and exceptions are now editable by the Administrator, with audit.
