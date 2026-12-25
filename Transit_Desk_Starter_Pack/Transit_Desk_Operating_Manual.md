> Text and tables from Transit Desk operating manual, Library revision 1.

# Transit Desk Operating Manual

Master fields, trip workflow and financial logic. Open Transit Desk

Use this guide to set up a client and run an LR from requisition through delivery, customer billing, collection and vendor settlement. “Required” identifies a form requirement or a condition the system checks before an action. Other fields apply when relevant.

## 1. Before the first trip

| Step | What the user does |
| --- | --- |
| 1. Admin sets access | Add employees by work email. Set their role, assigned clients and manager scope. Set each Finance employee’s direct advance acceptance limit. Give the employee access to the private site separately. |
| 2. Operations sets routes | Add allowed places, then create active routes with the correct origin and destination. Enter delivery and POD turnaround where agreed. |
| 3. Invoicing sets the client | Register the client with its POD, credit and cost rules. Use Save and set client rates, then enter each contract rate line and its applicable date. |
| 4. Set the vendor and truck | Register the vendor and obtain placement approval. Finance adds the beneficiary account. Operations adds the vehicle, documents and allocating vendor where applicable. |
| 5. Configure fuel | Finance maintains Petrol Pump Master. The Operations Manager or Head enters diesel rates and Finance approves them. |
| 6. Check before loading | Confirm the correct rate is available on the trip date. Check vehicle expiry dates, the vendor’s placement approval, and the GST billing vendor. |

### Where each team works

Operations uses Trip Master, Fixed Vehicle Kms and Advance Sheets. Invoicing uses Clients, Client Rate Master and Client Invoices. Finance works from Morning Work, Advance Sheets, Client Invoices, Vendor Settlement and Payment Validation. Admins use Employee Master, Workflow Settings and Operations Dashboard.

## 2. Client Master field reference

| Fields on screen | What to enter and how Transit Desk uses it |
| --- | --- |
| Client name | Required and unique. This is the name users select when creating trips and invoices. |
| GSTIN, Address, Type | Enter the client registration number when applicable, the registered or billing address, and the client type used internally. |
| Billing / POD contact, WhatsApp number | Enter the person or contact detail used to coordinate billing and POD collection, and the contact’s WhatsApp number if available. |
| Credit days, Credit period starts from | Enter a whole number of credit days before preparing the invoice. The form shows Invoice date, Invoice submission and Customer acceptance as choices. The current invoice due-date calculation uses the recorded submission date plus the saved credit days. |
| POD required for billing, POD turnaround (days) | Select Soft accepted or Hard copy required. Enter the agreed number of days. If the client has no setting, the route rule and workflow default supply the applicable terms. |
| Default advance (%) | Enter the client’s standard percentage. A rate line can override it for the applicable contract or client–vendor relationship. |
| Vendor cost method, Vendor share of revenue (%) | Choose Contract rate, Percent of revenue or Manual. Enter the share for Percent of revenue. Manual allows an amount on the trip. The system caps vendor cost at trip revenue. |
| Loading, Unloading, FASTag, Detention, Driver bhatta and Other charges | For each charge, select No, Record only or Add to revenue. No disables the charge for the client. Record only captures the amount. Add to revenue also increases LR freight revenue. |

### Client switches for required trip fields

Each switch is Yes or No. Use Yes to require the corresponding field on submission: Driver, Consignor name, Consignor address, Consignee address, Consignor GSTIN, Consignee GSTIN, Shipment reference, Portal LR reference, Goods invoice number, Goods invoice date, E-way bill, Container number, Seal number, Gate-in time and Gate-out time.

## 3. Client Rate Master field reference

| Fields on screen | What to enter and how Transit Desk uses it |
| --- | --- |
| Rate line reference, Signed contract reference | The rate line reference is required and unique. Enter the signed agreement reference to tie related route or vehicle lines to the same agreement. |
| Business model, Order type, Advance category | Choose Monthly rental, Flexible per tonne or Fixed-term deployment. Enter Order type where used. Set Cement or Non-cement so the default advance policy can be resolved. |
| Client, Vendor, Route, Dedicated vehicle | Client is required. Use Vendor, Route and Dedicated vehicle to restrict the rate line. A rate can be route-specific, vehicle-specific or limited by several of these fields. |
| Applicable from, Applicable through, Rate change applicable from (IST) | Enter the required first trip date and optional last trip date. Use the separately scheduled IST activation field to control when a revision goes live. |
| Revenue per trip, Vendor payable base per trip, Advance override, Invoice preparation turnaround (days) | Enter agreed per-trip overrides and any advance percentage override. Enter the number of days allowed after POD receipt for invoice preparation. |
| Monthly rental fields | Customer monthly rental, vendor monthly rental, customer maintenance rate per km, vendor maintenance rate per km, customer performance bonus per tonne, rental proration basis (Calendar days or Contracted days), and onboarding advance recovery terms. |
| Flexible per tonne fields | Indicative customer rate per tonne and indicative vendor rate per tonne. |
| Fixed-term deployment fields | Customer billing basis (Per trip, Per tonne, Per month or Other), customer rate per selected unit, and vendor rate per trip. |

### How the trip price is selected

The system checks the client, the trip date and the rate line’s vendor, route and vehicle restrictions. If no rate is selected, it looks for the most specific applicable match. For equivalent coverage it prefers the latest applicable start date. If a choice is still ambiguous, select the correct rate explicitly.

The trip engine calculates freight from a per-trip override or supported per-trip or per-tonne rates. Supply the required per-trip values for a monthly or other billing basis where it cannot produce an LR charge from that basis alone. The issued LR retains its approved rate values.

## 4. Place, Route, Driver and Vehicle Masters

| Fields on screen | What to enter and how Transit Desk uses it |
| --- | --- |
| Place name or unique display label, State, Allowed on LRs as | Required. Use Origin, Destination or Both. Once places are configured, route endpoints must be active places allowed for that direction. |
| Route name or code, Origin, Destination | Required. Name each route distinctly and choose its two permitted endpoints. |
| Default consignee, Approval region, Dispatch location for approvals | Reference fields used to prefill the consignee and determine manager approval scope for the route. |
| Standard distance (km), Transit turnaround (days), POD turnaround (days), Hard-copy POD required | Enter route distance and applicable turnaround. The route’s hard-copy setting applies if the client has no POD type override. |
| Driver name, Driver / WhatsApp number, Vendor | Driver name and valid phone are required. Vendor is optional. A driver selected for a trip must fit the assigned vendor relationship or be unassigned. |
| Vehicle number, Vendor, Truck type, Rated capacity (tonnes) | Vehicle number and primary vendor are required. Add vehicle type and capacity for reference. |
| Insurance valid up to, Permit valid up to, Fitness valid up to | Enter all three expiry dates. The pre-loading check validates all three against the trip date. |
| Vehicle allocated by other vendor, Allocating vendor | These appear where the vehicle’s primary vendor is unregistered. Select Yes and a different active allocating vendor. For normal placement, this billing vendor must be approved and GST registered, with a GSTIN and GST billing enabled. |
| Default driver, Fixed vehicle | An active default driver can prefill the trip. Mark Fixed vehicle where applicable. Vehicles may also qualify for daily readings through a dedicated active monthly or fixed-term contract. |

### Daily fixed-vehicle readings

In Fixed Vehicle Kms, select the reading date and vehicle. Enter opening and closing odometer values and upload proof for both. Closing must be at least opening. The system records the difference as daily kilometres. Operations can assign responsibility for readings in Work Allocation.

## 5. Vendor and fuel master fields

| Fields on screen | What to enter and how Transit Desk uses it |
| --- | --- |
| Vendor name, Supplier code, Vendor state | Vendor name is required. Use a unique supplier code when supplied. Enter the vendor’s state for reference. |
| Address, Mobile number, Email address, Contact person name | Enter the vendor’s contact and correspondence details. |
| GST registered, GST registration number, GST registration date, Trade name | Select Yes or No. Yes requires a valid GSTIN and registration date and displays the trade name field. |
| Vendor issues GST bills, GST applicable from (IST) | Use the billing flag to identify whether the vendor issues GST bills. Schedule changes to vendor GST details with the applicable IST date and time when needed. |
| TDS rate in your records (%) | Enter the vendor rate that Finance has verified for its records. The monthly settlement uses this rate on its run-cost base. |
| Placement approval | Use the separate Placement approval action. The statuses are Pending, Approved and Suspended. Finance, Operations Head or Admin can set it. |
| Bank details | Finance selects Vendor and enters Account holder, Account number, IFSC code, Bank name and Type of account. Account types are Current, Savings, Cash credit, Overdraft and Other. These details support advance-sheet verification. |
| Diesel Master | Enter Date, Rate per litre, Location and State. The Operations Manager or Head submits the rate. Finance chooses Approve or Reject, with a reason when rejecting. |
| Petrol Pump Master | Enter Petrol pump name, Location, State and Discount per litre. Finance selects the pump on diesel payment. The discount is calculated separately for margin reporting. |

The trip uses the approved diesel rate for its date and location. It can use an earlier approved rate for the same location and state when no same-day rate exists. An exact-date pending rate needs Finance approval. If there is no approved rate, Operations can enter the rate manually.

## 6. Employee rights and Workflow Settings

| Fields on screen | What to enter and how Transit Desk uses it |
| --- | --- |
| Employee code, Full name, Work email used for sign-in | Required. Use a unique code and work email. An existing employee’s work email is read-only in this form. |
| Mobile number, Department, Designation | Contact and reference details. The sign-in link uses work email. |
| Role, Status, Access rights applicable from (IST) | Assign Operations Executive, Operations Manager, Operations Head, Finance Head or Invoicing. Set Active or Inactive. A future effective time can control when a change applies. Admin access is managed separately. |
| Assigned clients, Manager scope, Assigned client / region / location | Select one or more clients or leave blank for all within the role’s access. Managers can be scoped by All, Client, Region or Location, with the matching scope value. |
| Accountant direct acceptance limit | Enter the amount Finance can accept directly. A positive advance above the limit goes to the Manager and Admin. A blank limit routes positive advances for approval. |
| Work Allocation fields | Assign the work item to an employee and choose a separate approver. The queue supports daily readings, POD, milestones and invoice submission. Edit requests capture a reason and can receive a one-use approval. |
| LR numbering | Set LR prefix, Calendar year or Continuous sequence, Sequence digits and Starting sequence. Existing LR numbers remain on their trips. |
| Advance policy | Set Cement and Non-cement percentages and, optionally, Advance policy applicable from (IST). The built-in defaults are 70% and 90% respectively. |
| POD and invoicing policy | Set Default POD turnaround (days), Default client invoice GST (%), and Invoice GST applicable from (IST). This is product configuration for future calculations. |

Scheduled changes use IST. After an LR is issued, its approved price and allocation values remain tied to that trip. Controlled actions and permissible corrections are recorded under the relevant record.

## 7. During trip creation and LR approval

In Trip Master, choose New requisition. Enter the dispatch and pricing information, review the calculated figures, then use Save draft or Submit requisition.

| Fields on screen | What to enter and how Transit Desk uses it |
| --- | --- |
| Client, Origin, Destination, Route, Vehicle, Trip date | Select master records. Choose the origin and destination pair and confirm the route. Verify the selected vehicle and trip date. |
| Hard-copy lorry receipt number, Driver, Rate contract, Chargeable tonnes | Enter the unique hard-copy reference and required positive chargeable tonnes. Choose the driver when required. Select the contract if several rates apply. |
| Client / portal LR reference, Shipment number | Enter the client-facing references where required by the client. |
| Consignor name, Consignee name, both addresses and both GSTINs | Consignee is required on submission. Enter party information per the client’s required fields. |
| Goods invoice number, Goods invoice date, E-way bill, Container, Seal, Loading gate-in, Loading gate-out | Enter the goods and dispatch references when applicable or required by Client Master. These are distinct from the later transport invoice. |
| Goods lines | Up to five lines. Each line can hold Boxes / packages, Description of goods, Value, Gross kg and Net kg. Any line used needs a description. Net cannot exceed gross when both are provided. |
| Placement flags and charge fields | Confirm Vehicle checked before loading. Use Missing trip entered after operations and Reason for late entry only for a missing trip. Enter enabled client charges and Other charge remarks where required. Manual vendor cost appears for clients using that method. |

### Approval sequence

The Manager, Operations Head or Admin reviews the regular requisition within their authority. Operations then opens the approved draft and selects Submit trip for approval. Final approval issues the system LR. For a missing trip, the Operations Head gives first approval and Finance gives final approval.

## 8. Trip pricing, advance and release

| Step | What the user does |
| --- | --- |
| 1. Check the quote | Use Calculate advance. The system applies the trip rate, adds charges marked Add to revenue, determines vendor cost and calculates the advance. Use a manual cost only when enabled. |
| 2. Allocate the advance | Enter Amount, Unloading, FASTag, Driver bhatta, Others and Other advance remarks. For fuel, enter Diesel quantity in litres (two decimals), Diesel location, Diesel state and use Find diesel rate or a manual rate when allowed. |
| 3. Balance the allocation | Diesel amount equals litres multiplied by rate. All components together must equal the advance payable. Priority is contract percentage, then client default, then category default. Advance payable equals vendor cost multiplied by that percentage. |
| 4. Review the request | When the LR is issued, Finance reviews the advance in Morning Work. Accept within the limit, reject with a reason, or route to the Manager and then Admin. An escalated request returns to Finance for release. |
| 5. Prepare and verify sheet | Select the sheet date and eligible LRs in Advance Sheets. The export includes vendor totals and one row per LR. Finance verifies or returns the sheet. The verified sheet retains the beneficiary details used. |
| 6. Record payment | Enter Payment date and Bank UTR for the bank portion. Choose the Petrol pump when fuel is supplied and enter a Diesel receipt reference for diesel-only. Bank amount equals advance less diesel. A rejected request returns to the trip owner for correction. |

### Figures to check

Trip revenue before GST = base freight plus enabled revenue charges. Vendor cost = the applicable contract amount, revenue share or permitted manual cost. Trip gross margin = trip revenue less vendor cost. The advance is a vendor payment allocation and is deducted in settlement rather than added to client revenue.

## 9. After delivery and before invoicing

| Step | What the user does |
| --- | --- |
| 1. Update delivery | Open the trip and record the delivery milestone through the assigned workflow. Check whether Client Master requires soft or hard POD. |
| 2. Record POD | Open Record POD. Enter the POD reference and received date. Select the soft-copy checkbox and upload proof if using a soft copy. Leave the checkbox off when recording receipt of the hard copy. |
| 3. Review the deadline | POD due date uses delivery date or trip date when delivery is missing, plus the applicable turnaround. An overdue POD is flagged. A hard-copy client stays blocked for billing until hard-copy receipt is recorded. |
| 4. Record charge changes | Open Add post-delivery LR charge. Select Unloading, Detention, Toll, Damage or Shortage. Enter client charge or credit, vendor charge or recovery, and reason or supporting reference. Finance or Admin reviews the charge. |
| 5. Follow the handoff | Accepted POD moves the LR into the invoicing queue. A late accepted POD moves the LR to the vendor settlement month in which the POD arrives. A posted settlement locks the POD position. |

### Work queues and ageing

| Dashboard queue | Age starts from |
| --- | --- |
| POD pending | Delivery date, or trip date when delivery is unrecorded. |
| POD accepted, invoicing pending | Accepted POD receipt date. |
| Invoice submission pending | Invoice preparation date. The list distinguishes drafts waiting for approval. |

Admin and Manager views show trip counts and LR revenue excluding GST for 0–10, 11–30, 31–45 and over 45 calendar days. Click a band or total to see individual LRs and export them to Excel.

## 10. Client invoicing, revenue and collections

| Step | What the user does |
| --- | --- |
| 1. Raise the invoice | In Client Invoices choose Create invoice. Enter Invoice number, Invoice date and Client. Select up to 100 eligible LRs for that client. Each must have accepted POD and recorded revenue. An LR can be on only one active invoice. |
| 2. Review price and tax | Invoice base equals the sum of LR revenue plus approved non-damage client charges. GST is calculated on the base using the invoice GST setting effective when the invoice is created. Approved damage or shortage credits are handled through linked notes. |
| 3. Obtain approval | An independent Finance or Admin reviewer approves or rejects the draft and records a rejection reason when applicable. Rejected invoices release the LRs for reassignment. |
| 4. Submit to the client | After approval, print or save the invoice and submit it to the client. In Client Invoices record the actual submission date. Payment due date is submission date plus the credit days saved when the invoice was created. |
| 5. Match collections | Enter Receipt date, Receipt reference, Bank amount received, Client TDS and TDS reference when applicable. The invoice is reduced by the bank amount plus client TDS. Over-allocation and duplicate references on the invoice are blocked. |
| 6. Post approved notes | On the invoice select Add credit or debit note. Enter Party, Note type, linked LR, Note reference, Note date, amount and reason. An independent approver must review manual notes. |

### Revenue booking in Transit Desk

Sales reports use the base of approved invoices, excluding GST, by invoice date. Approved client credit and debit notes adjust sales in the note period. Submission starts collections follow-up, and payment changes the receivable balance. LR revenue in the backlog is operational value. Transit Desk provides reports and Excel exports for the accounting team to use when posting to the general ledger.

### Worked example

A trip has base freight of INR 12,000, a billable unloading charge of INR 500 and vendor cost of INR 10,000. LR revenue is INR 12,500 and trip margin is INR 2,500. A 70% advance is INR 7,000. When the transport invoice is approved, INR 12,500 contributes to sales before GST. When Finance records a bank receipt and client TDS, both reduce the balance due on that invoice.

## 11. Vendor final settlement and month end

| Step | What the user does |
| --- | --- |
| 1. Create the monthly bill | In Vendor Settlement choose the vendor and a completed settlement month. Enter a unique vendor bill reference. The system selects eligible LRs with accepted POD, excluding rows already settled or paid as individual final balances. Resolve unpaid advances before posting. |
| 2. Check run cost | For trip-based work, start with approved LR vendor cost, then apply approved charges and recoveries. For fixed vehicles, qualifying runs use calendar-prorated rent and recorded km × vendor maintenance rate. Review the fixed-run override and working reference if the system cannot calculate the amount. |
| 3. Deduct and pay net | Net payable equals run cost less recorded advances and vendor TDS. Enter the net-payment date and UTR. Vendor TDS uses the percentage in Vendor Master and the run cost as its calculation base. |
| 4. Release GST separately | When Finance verifies the GST match, enter the GSTR-2B period and matched reference. Record the GST payment date and UTR after verification. The current settlement calculation applies 18% to its eligible registered-vendor cost base. |
| 5. Validate bank entries | In Payment Validation enter Transaction date, Bank reference or UTR, Direction and Statement amount. Matching compares date, direction, reference and amount. Review bank payments without TMS entries, ledger entries without statement lines, and amount mismatches. |
| 6. Close the month | In Month End choose Reporting month and export client statements and receipts, vendor statements and payments, toll and unloading reconciliation, margin by client, and exceptions. |

### Month-end interpretation

Client margin uses invoice sales less vendor cost, with approved notes, applicable charge adjustments and recorded diesel discounts. Investigate overdue PODs, invoice approvals, short receipts, toll and unloading differences, and GST still awaiting verification. Finance enters bank lines and records its GSTR-2B checks in Transit Desk.
