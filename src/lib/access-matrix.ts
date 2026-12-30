import type { Ability } from './access';

/** The Access Control screen: one tick box per everyday task. Every grantable permission sits in exactly one box (a test checks).
 * A box only groups permissions that the same job types get by default, so grouping never widens anyone's access by itself. */
export interface Task { label: string; keys: Ability[] }

const t = (label: string, ...keys: Ability[]): Task => ({ label, keys });
const addEdit = (...p: ('client' | 'vendor' | 'rate' | 'place' | 'vehicle' | 'driver' | 'petrol_pump')[]) => p.flatMap((x): Ability[] => [`${x}.add`, `${x}.write`]);

export const TASKS: { area: string; tasks: Task[] }[] = [
  { area: 'Clients, vendors and vehicles', tasks: [
    t('See clients, vendors, vehicles and other records', 'master.read'),
    t('Add and edit clients, vendors and client rates', ...addEdit('client', 'vendor', 'rate')),
    t('Add and edit places, vehicles and drivers', ...addEdit('place', 'vehicle', 'driver')),
    t('Add and edit petrol pumps', ...addEdit('petrol_pump')),
    t('Approve client rates and set client GST', 'rate.approve', 'client.gst.set'),
    t('Approve vendors to be given trips', 'vendor.placement.set'),
    t('Verify vendor KYC documents', 'vendor.kyc.set'),
    t('Enter and see vendor bank details', 'vendor.bank.write', 'vendor.bank.reveal'),
    t('Import old records and approve CSV uploads', 'import.history', 'import.approve'),
    t('Enter diesel prices', 'diesel.submit'),
    t('Approve diesel prices', 'diesel.review'),
  ] },
  { area: 'Trips', tasks: [
    t('Raise requisitions', 'trip.create', 'trip.submit', 'trip.evidence'),
    t('Approve requisitions and issue LRs', 'trip.review'),
    t('See trip price and vendor cost', 'trip.financials.view'),
    t('Approve fixed-price LR amounts', 'fixed.amount'),
    t('Approve missing trips (first approval)', 'trip.missing.head'),
    t('Approve missing trips (final approval)', 'trip.missing.final'),
    t('See vehicle kilometre readings', 'reading.view'),
    t('Record vehicle kilometre readings', 'reading.record'),
  ] },
  { area: 'Delivery and proof of delivery', tasks: [
    t('Record deliveries and upload the POD', 'delivery.record', 'pod.record'),
    t('Accept or reject a POD', 'pod.review'),
    t('Ask to correct a delivery or POD', 'correction.request'),
    t('Approve delivery or POD corrections', 'correction.decide'),
  ] },
  { area: 'Advances', tasks: [
    t('Request advances', 'advance.request'),
    t('See advances', 'advance.view'),
    t('Sign off large advances (Operations Manager)', 'advance.manager'),
    t('Approve advances as Finance', 'advance.finance', 'advance.payee'),
    t('Prepare advance payment sheets', 'advance.prepare'),
    t('Check payment sheets and record bank references', 'advance.verify', 'advance.utr'),
  ] },
  { area: 'Billing and collections', tasks: [
    t('See client invoices', 'invoice.view'),
    t('Prepare and send client invoices', 'invoice.create', 'invoice.submit'),
    t('Approve invoices and set due dates', 'invoice.approve', 'invoice.duedate'),
    t('Propose extra charges and credit or debit notes', 'adjustment.propose', 'note.propose'),
    t('Approve and pay extra charges and notes', 'adjustment.review', 'note.review', 'adjustment.pay'),
    t('Record client payments', 'receipt.record'),
    t('Log client follow-ups', 'followup.write'),
    t('Reverse payments and handle overdue items', 'receipt.reverse.request', 'overdue.acknowledge', 'resolution.propose'),
  ] },
  { area: 'Vendor payments and bank', tasks: [
    t('See vendor settlements', 'settlement.view'),
    t('Prepare vendor settlements', 'settlement.prepare'),
    t('Approve, pay and hold vendor settlements', 'settlement.approve', 'settlement.pay', 'settlement.hold', 'settlement.month_close', 'vendor.onboarding_advance'),
    t('See overdue vendor payments and vendor reports', 'overdue.vendor', 'report.vendor_payments'),
    t('See bank batches and Tally exports', 'bank.view', 'tally.view'),
    t('Prepare bank payment batches', 'bank.prepare'),
    t('Approve bank batches, download files and export to Tally', 'bank.approve', 'bank.download', 'tally.export'),
  ] },
  { area: 'Reports and office', tasks: [
    t('See counts and work queues', 'report.counts'),
    t('See money reports', 'report.money'),
    t('Download reports as Excel', 'report.export'),
    t('See margins', 'report.margin'),
    t('Ask for a locked record to be changed', 'editrequest.create'),
    t('Decide edit requests and give out work', 'editrequest.decide', 'work.assign'),
    t('Close the financial year and manage archives', 'fy.close', 'archive.prepare', 'archive.verify'),
  ] },
  { area: 'Normally only the Administrator', tasks: [
    t('Delete records', 'client.delete', 'vendor.delete', 'rate.delete', 'place.delete', 'vehicle.delete', 'driver.delete', 'petrol_pump.delete'),
    t('Give the Administrator’s approvals', 'advance.admin', 'trip.cap.exception', 'adjustment.admin', 'receipt.reverse.approve', 'resolution.approve', 'archive.approve_removal'),
    t('Change business settings', 'workflow.write'),
  ] },
];
