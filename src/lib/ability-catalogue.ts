import { ABILITIES, type Ability } from './access';

/** Plain sentences for every permission, grouped in the order a trip moves. The Administrator edits access in these words. */
export const GROUPS = ['Setup and masters', 'Request a trip', 'Approve and issue LR', 'Advances', 'Delivery and POD', 'Billing', 'Collections', 'Vendor payments', 'Bank and Tally', 'Reports', 'Year-end and exceptions'] as const;
type Group = (typeof GROUPS)[number];

export const CATALOGUE: Record<Exclude<Ability, 'employee.manage'>, [Group, string]> = {
  'master.read': ['Setup and masters', 'See clients, vendors, vehicles and other masters'],
  'client.write': ['Setup and masters', 'Add and edit clients'],
  'vendor.write': ['Setup and masters', 'Add and edit vendors'],
  'rate.write': ['Setup and masters', 'Enter client rates'],
  'rate.approve': ['Setup and masters', 'Approve client rates (someone else enters them)'],
  'place.write': ['Setup and masters', 'Add and edit places'],
  'route.write': ['Setup and masters', 'Add and edit routes'],
  'driver.write': ['Setup and masters', 'Add and edit drivers'],
  'vehicle.write': ['Setup and masters', 'Add and edit vehicles'],
  'petrol_pump.write': ['Setup and masters', 'Add and edit petrol pumps'],
  'vendor.placement.set': ['Setup and masters', 'Approve a vendor to be given trips'],
  'vendor.bank.write': ['Setup and masters', 'Enter vendor bank details'],
  'vendor.bank.reveal': ['Setup and masters', 'See full vendor bank account numbers'],
  'vendor.kyc.set': ['Setup and masters', 'Mark a vendor’s KYC as verified'],
  'client.gst.set': ['Setup and masters', 'Set a client’s GST treatment'],
  'diesel.submit': ['Setup and masters', 'Submit diesel prices'],
  'diesel.review': ['Setup and masters', 'Review and approve diesel prices'],
  'import.history': ['Setup and masters', 'Import old trips and opening balances'],
  'import.approve': ['Setup and masters', 'Approve CSV uploads made by Invoicing'],
  'workflow.write': ['Setup and masters', 'Change business settings'],
  'work.assign': ['Setup and masters', 'Give tasks to people and set who approves them'],
  'editrequest.create': ['Setup and masters', 'Ask for a locked record to be edited'],
  'editrequest.decide': ['Setup and masters', 'Decide edit requests'],

  'trip.create': ['Request a trip', 'Create a requisition (and edit your own drafts)'],
  'trip.submit': ['Request a trip', 'Submit a requisition and trip for review'],
  'trip.evidence': ['Request a trip', 'Add vehicle and trip evidence'],
  'reading.view': ['Request a trip', 'See fixed vehicle kilometre readings'],
  'reading.record': ['Request a trip', 'Record fixed vehicle kilometre readings'],

  'trip.review': ['Approve and issue LR', 'Review a requisition and approve a trip, then issue the LR'],
  'trip.missing.head': ['Approve and issue LR', 'Approve a missing trip (first approval)'],
  'trip.missing.final': ['Approve and issue LR', 'Approve a missing trip (final approval)'],
  'trip.financials.view': ['Approve and issue LR', 'See the price and vendor cost on a trip'],
  'fixed.amount': ['Approve and issue LR', 'Approve the vendor amount of a fixed-price LR'],
  'trip.cap.exception': ['Approve and issue LR', 'Allow vendor cost above the base-freight limit'],

  'advance.request': ['Advances', 'Request an advance for an LR'],
  'advance.view': ['Advances', 'See advances'],
  'advance.finance': ['Advances', 'Decide an advance (Finance step)'],
  'advance.manager': ['Advances', 'Decide an advance (Operations Manager step)'],
  'advance.admin': ['Advances', 'Decide an advance (Administrator step)'],
  'advance.payee': ['Advances', 'Choose who an advance is paid to'],
  'advance.prepare': ['Advances', 'Put approved advances on a payment sheet'],
  'advance.verify': ['Advances', 'Check a payment sheet prepared by someone else'],
  'advance.utr': ['Advances', 'Record the bank reference (UTR) of an advance payment'],

  'delivery.record': ['Delivery and POD', 'Record the actual delivery'],
  'pod.record': ['Delivery and POD', 'Upload proof of delivery (POD)'],
  'pod.review': ['Delivery and POD', 'Accept or reject a POD'],
  'correction.request': ['Delivery and POD', 'Ask to correct a delivery or POD record'],
  'correction.decide': ['Delivery and POD', 'Decide corrections to delivery or POD records'],

  'invoice.view': ['Billing', 'See client invoices'],
  'invoice.create': ['Billing', 'Prepare a client invoice'],
  'invoice.approve': ['Billing', 'Approve a client invoice (someone else prepares it)'],
  'invoice.submit': ['Billing', 'Record that an invoice was sent to the client'],
  'invoice.duedate': ['Billing', 'Set the client-booked date and due date'],
  'adjustment.propose': ['Billing', 'Propose an extra charge or deduction'],
  'adjustment.review': ['Billing', 'Verify extra charges and deductions'],
  'adjustment.admin': ['Billing', 'Approve extras the client will not reimburse'],
  'adjustment.pay': ['Billing', 'Pay an approved extra'],

  'receipt.record': ['Collections', 'Record a client payment (with TDS)'],
  'receipt.reverse.request': ['Collections', 'Ask to reverse a recorded payment'],
  'receipt.reverse.approve': ['Collections', 'Approve reversing a recorded payment'],
  'note.propose': ['Collections', 'Propose a credit or debit note'],
  'note.review': ['Collections', 'Approve a credit or debit note'],
  'followup.write': ['Collections', 'Log follow-ups with clients'],
  'overdue.acknowledge': ['Collections', 'Acknowledge overdue items'],
  'resolution.propose': ['Collections', 'Propose settling an overdue item another way'],
  'resolution.approve': ['Collections', 'Approve settling an overdue item another way'],

  'settlement.view': ['Vendor payments', 'See vendor final settlements'],
  'settlement.prepare': ['Vendor payments', 'Prepare a vendor’s monthly settlement'],
  'settlement.approve': ['Vendor payments', 'Approve a vendor settlement'],
  'settlement.pay': ['Vendor payments', 'Record vendor payments and verify GST'],
  'settlement.hold': ['Vendor payments', 'Put a vendor payment on hold'],
  'settlement.month_close': ['Vendor payments', 'Close a settlement month'],
  'vendor.onboarding_advance': ['Vendor payments', 'Pay a vendor’s onboarding advance'],
  'overdue.vendor': ['Vendor payments', 'See overdue vendor payments'],

  'bank.view': ['Bank and Tally', 'See bank payment batches'],
  'bank.prepare': ['Bank and Tally', 'Prepare a bank payment batch'],
  'bank.approve': ['Bank and Tally', 'Approve a bank payment batch'],
  'bank.download': ['Bank and Tally', 'Download the bank file'],
  'tally.view': ['Bank and Tally', 'See Tally exports'],
  'tally.export': ['Bank and Tally', 'Generate a Tally export'],

  'report.counts': ['Reports', 'See counts and queues (POD, billing)'],
  'report.money': ['Reports', 'See money reports (sales, ledgers, collections)'],
  'report.export': ['Reports', 'Download reports as Excel'],
  'report.vendor_payments': ['Reports', 'See vendor payment reports and the vendor ledger'],
  'report.margin': ['Reports', 'See margins'],

  'fy.close': ['Year-end and exceptions', 'Close the financial year (numbers restart)'],
  'archive.prepare': ['Year-end and exceptions', 'Prepare the year archive'],
  'archive.verify': ['Year-end and exceptions', 'Verify the year archive and backup'],
  'archive.approve_removal': ['Year-end and exceptions', 'Approve removing archived data'],
};

export const catalogued = (): Ability[] => Object.keys(CATALOGUE) as Ability[];
/** Abilities with no sentence (the test keeps this empty apart from the one that is never grantable). */
export const missing = (): string[] => Object.keys(ABILITIES).filter((k) => k !== 'employee.manage' && !(k in CATALOGUE));
