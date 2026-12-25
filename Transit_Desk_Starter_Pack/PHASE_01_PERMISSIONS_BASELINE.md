# Phase 1 permission baseline

These are observed permissions from the earlier Transit Desk prototype, supplied as a testable starting point for a greenfield implementation.

| Action | Allowed roles in the prototype |
|---|---|
| Create, edit, archive, restore clients, vendor registration and contract rates | Invoicing. Client and contract writes also use applicable client scope. Vendor placement is separate. |
| Create, edit, archive, restore places, routes, drivers and vehicles | Operations Head. |
| Create, edit, archive, restore petrol pumps | Finance Head. |
| Set vendor placement Pending, Approved or Suspended | Operations Head, Finance Head or Administrator, using the separate placement action. |
| Maintain vendor beneficiary bank details | Finance Head. Keep bank details restricted and preserve the verified snapshot on each advance batch. |
| Manage employees and employee rights, maintain Workflow Settings | Administrator. Administrator is managed separately from selectable staff roles. |
| Assign scoped work | Operations Head or Administrator. Keep a separate approver for restricted edit requests and test one-use authorisation as specified. |
| Submit and review diesel rates | Operations Manager or Operations Head submits. Finance Head independently reviews. |

## Rules used by later phases

- Operations Executive enters requisitions and submits approved trip drafts for final approval. Regular reviews follow role and assigned scope. The missing-trip workflow uses Operations Head first and Finance final.
- Finance may accept an advance within its direct limit. Above-limit advances and positive advances with a blank limit require Manager and then Administrator before returning to Finance. Advance sheet verification is a separate Finance action.
- Invoicing prepares invoices. An independent Finance or Administrator reviewer approves or rejects. The due date is actual submission date plus the saved credit days.

Source is the prior prototype checkout at commit f266d3e. Master write rules are in worker/access.mjs. Related rules are in worker/operations.mjs, worker/close.mjs, worker/dispatch.mjs and worker/workflow.mjs. Test each grant and at least one denial. An undefined action stays denied. Treat any proposed new grant as a decision for review.
