# Owner check: step by step

Do this on the staging site, signed in as the Administrator (vibhay@advaycorp.in). Use made-up data only. Tick each step. If a step does not behave as written, note the step number and what you saw.

## A. Sign in (real email)
1. Open the site. The first thing on the page is "Email me a code". There is no password box, no Google button and no demo shortcut. ☐
2. Type vibhay@advaycorp.in and press the button. A code arrives in that inbox within a minute. ☐
3. Enter a wrong code. It is refused. Enter the right one. You land on **Dashboard**. ☐
4. Type an email nobody added. You see the same message as before, and no email arrives. ☐

## B. Find your way round
5. The left menu reads, top to bottom: **Home** (Dashboard, Approvals), **Operations**, **Finance**, **Settings** (Masters, Reports). Only one group is open at a time. ☐
6. Open each group and compare it with your index. Operations: New Requisition, Current FY Trips, Import Trips, Fixed Vehicle Kms, POD Register. Finance: Advance Approval, Advance Ledger, Client Invoicing, Client Ledger, Client Overdue, Vendor F&F, Bank Payment. Settings: Employee, Client, Rate, Place, Route, Petrol Pump, Diesel, Vendor (with Vehicle and Driver under it), then Tally Export, POD Pending, Overdue Statement, Trip Report. ☐
7. Under Settings, the short **Also** group holds Receipts, Import other data, Work allocation, Admin overview, Settings, Old trips and Year archive. Say if any should go. ☐
8. Type "ledger" in "Find a page". Matching links appear. ☐
9. On each page you open, the title matches the menu label and one plain sentence under it says what the page is for. Note any page where you still do not know what to do. ☐

## C. Dashboard and Approvals
10. **Dashboard** shows "Where work stands": numbered boxes in the order a trip moves. Each box opens its list. Below it is the calendar. ☐
11. **Approvals** shows "Needs your action" cards, most urgent first. Click a card to see the whole list. Click a line under it to open that record. ☐

## D. Add your team (Settings → Employee)
12. Add one person per role with a real inbox you control: Operations Executive, Operations Manager (give the Executive this manager as reporting manager), Operations Head, Finance Head (two of them), Invoicing. ☐
13. In a private window, sign in as the Executive with an emailed code. They land on their Dashboard and see no Admin links. ☐
14. As Admin, remove that person's access. The private window is signed out at once. Add them back. ☐

## D2. Access control (Administrator only)
12a. **Settings → Employee → Role presets**: seven tabs (Finance Executive is new). Each shows plain sentences with ticks in the order a trip moves. Untick something, save, and it changes for everyone in that job type. "Go back to the built-in permissions" undoes it. ☐
12b. Open any person: **Reports to** lets you add or remove their manager after saving. **What this person can do** starts from their job type; tick an extra, save, and the person sees the change on their next page. A line says "extra for this person". "Back to the job type's permissions" removes the exceptions. ☐
12c. **Who reports to whom** shows the tree. Try making two people report to each other: it refuses. Try a Finance person as a manager: it tells you to give them "Review a requisition…" first. ☐
12d. Sign in as a non-Admin: no Employee link, and opening /admin/access shows "not found". ☐

## E. Load masters from CSV (Settings → Masters, or Operations → Import Trips)
Download each template from the page itself. Upload, read the preview, then confirm. Upload the same file again: nothing should duplicate.
15. Client, Place, Vendor, Route, Driver, Vehicle, Petrol Pump, Rate. Rates start as *pending* and a second Finance person approves each one. ☐
16. Upload a file with one bad row. The page says the whole file imports nothing and names the row and column. ☐
17. Vendor: approve it for placement (Operations Head). Diesel: submit a price, then have Finance review it. ☐

## F. Follow one trip to the end
18. **New Requisition**: create one, save a draft, submit. ☐
19. The manager sees it under Approvals → approves it. The executive turns it into a trip and submits it. The manager approves and the **LR is issued**. ☐
20. **Advance Approval**: request an advance, return it once, then approve it. Same LR, no second advance. ☐
21. Mark delivery and accept the proof of delivery (**POD Register**). ☐
22. **Client Invoicing**: prepare an invoice, have another person approve it. Check the **Client Ledger** shows it. ☐
23. Record a part payment with TDS (**Receipts**). The balance still owed stays in the ledger and in **Client Overdue**. ☐
24. **Vendor F&F**: prepare, approve, pay the non-GST amount. GST payment stays blocked until GSTR-2B is verified. ☐
25. **Bank Payment**: the batch file is for a bank template that is still a placeholder. Nothing is paid by downloading it. ☐
26. **Tally Export**: preview shows balanced vouchers. ☐

## G. Reports
27. **POD Pending**, **Overdue Statement** and **Trip Report** each open and agree with the numbers on the Dashboard. ☐

## H. Still open on my side (do not tick)
- The real bank (HDFC) template and the Tally account mapping are placeholders.
- Whether Settings changes need a second approver.
- A screen-reader pass (VoiceOver or NVDA) has never been done.
- Operations, Finance and Settings screens are simplified in wording and headings. Layout of the long forms (requisition, invoice, rates) is unchanged.
