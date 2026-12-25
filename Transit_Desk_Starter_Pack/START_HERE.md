# Start Transit Desk in an empty workspace

This pack contains the operating manual, the external integration guide, four build prompts and a reference permission matrix from the earlier prototype. It contains no application repository, production data or credentials.

1. Extract the ZIP and put the Transit_Desk_Starter_Pack folder inside /Users/advay/TMS - Pops.
2. Open /Users/advay/TMS - Pops as the Sonnet coding workspace. A local Git repository can be created by the agent. You do not need a remote repository or provider account to start.
3. Paste the message below. Reuse the same workspace for later phases and pass in the preceding phase's handoff.

## Message to paste

> Build Transit Desk as a greenfield application in this workspace. The reference files are under Transit_Desk_Starter_Pack/. Read Transit_Desk_Operating_Manual.md, Transit_Desk_External_Integration_Guide.md, PHASE_01_PERMISSIONS_BASELINE.md and Transit_Desk_Phase_01_Foundation_and_Masters.md. The Markdown manual reproduces the text and tables in the included Word manual. Use the Word manual to resolve formatting or transcription questions.
>
> An absent repository or existing app is expected. Record the baseline as greenfield, initialise local Git if needed, scaffold locally and begin Phase 1. Follow the manual for fields and workflow rules. Reproduce and test only the documented prototype permissions in local/staging. Deny unspecified writes and log unresolved rights in docs/decisions.md. A missing permission decision blocks that grant only. Continue with schema, master forms, confirmed permissions, synthetic fixtures and other independent tests.
>
> Run the Phase 1 acceptance tests and record actual results. Identify any provider-specific checks still blocked and write docs/handoff/phase-01.md. Stop at the Phase 1 handoff. Do not publish to production or start Phase 2.

## Where to look up the rules

| Question | Source |
|---|---|
| Client, rate and vendor field lists | Operating Manual §§2, 3 and 5, mapped to build tasks in Phase 1. |
| Credit-start choices | Manual §§2 and 10. The options are Invoice date, Invoice submission and Customer acceptance. The documented due-date calculation uses actual submission date plus saved credit days. |
| Master write permissions | Permission baseline in this pack. Record requested changes as decisions and deny new permissions until specified. |
| Approval and escalation | Manual §§6–8 and 10, exercised by the Phase 2 and Phase 3 acceptance cases. |
| External services | Integration guide. Start locally with synthetic fixtures. Connect live services only once the relevant access and authorisation are supplied. |

If you later want to migrate an existing app, inventory that code and any authorised data export separately. This kickoff assumes a new app and no live data import.
