import type { Ability } from './access';

/** The Access Control Levels grid: one row per function, one switch per cell. Every grantable permission sits in exactly one cell (a test checks). */
export type Col = 'view' | 'add' | 'edit' | 'approve' | 'del';
export const COLUMNS: [Col, string][] = [['view', 'View'], ['add', 'Add'], ['edit', 'Edit'], ['approve', 'Approve'], ['del', 'Delete']];
export type MatrixRow = { label: string; other?: [Ability, string][] } & Partial<Record<Col, Ability>>;

const master = (label: string, p: 'client' | 'vendor' | 'place' | 'vehicle' | 'driver' | 'petrol_pump', extra: Partial<MatrixRow> = {}): MatrixRow =>
  ({ label, add: `${p}.add`, edit: `${p}.write`, del: `${p}.delete`, ...extra });

export const MATRIX: { area: string; rows: MatrixRow[] }[] = [
  { area: 'Masters', rows: [
    { label: 'All master records', view: 'master.read' },
    master('Clients', 'client', { other: [['client.gst.set', 'Set GST']] }),
    { label: 'Client rates', add: 'rate.add', edit: 'rate.write', approve: 'rate.approve', del: 'rate.delete' },
    master('Vendors', 'vendor', { approve: 'vendor.placement.set', other: [['vendor.kyc.set', 'Verify KYC']] }),
    { label: 'Vendor bank details', view: 'vendor.bank.reveal', edit: 'vendor.bank.write' },
    master('Places', 'place'),
    master('Vehicles and truck types', 'vehicle'),
    master('Drivers', 'driver'),
    master('Petrol pumps', 'petrol_pump'),
    { label: 'Diesel rates', add: 'diesel.submit', approve: 'diesel.review' },
  ] },
  { area: 'Trips', rows: [
    { label: 'Requisitions', add: 'trip.create', approve: 'trip.review', other: [['trip.submit', 'Submit'], ['trip.evidence', 'Add evidence'], ['trip.financials.view', 'See price and cost']] },
    { label: 'Missing trips', approve: 'trip.missing.head', other: [['trip.missing.final', 'Final approval']] },
    { label: 'Cost above the limit', approve: 'trip.cap.exception' },
    { label: 'Fixed-price LR amount', approve: 'fixed.amount' },
    { label: 'Vehicle kilometres', view: 'reading.view', add: 'reading.record' },
    { label: 'Delivery', add: 'delivery.record' },
    { label: 'Proof of delivery', add: 'pod.record', approve: 'pod.review' },
    { label: 'Delivery and POD corrections', add: 'correction.request', approve: 'correction.decide' },
  ] },
  { area: 'Advances', rows: [
    { label: 'Advances', view: 'advance.view', add: 'advance.request', approve: 'advance.finance', other: [['advance.manager', 'Manager step'], ['advance.admin', 'Admin step'], ['advance.payee', 'Choose payee']] },
    { label: 'Advance payment sheets', add: 'advance.prepare', approve: 'advance.verify', other: [['advance.utr', 'Record UTR']] },
  ] },
  { area: 'Billing and collections', rows: [
    { label: 'Client invoices', view: 'invoice.view', add: 'invoice.create', edit: 'invoice.duedate', approve: 'invoice.approve', other: [['invoice.submit', 'Mark as sent']] },
    { label: 'Extra charges', add: 'adjustment.propose', approve: 'adjustment.review', other: [['adjustment.admin', 'Approve unreimbursed'], ['adjustment.pay', 'Pay']] },
    { label: 'Client payments', add: 'receipt.record' },
    { label: 'Payment reversals', add: 'receipt.reverse.request', approve: 'receipt.reverse.approve' },
    { label: 'Credit and debit notes', add: 'note.propose', approve: 'note.review' },
    { label: 'Client follow-ups', add: 'followup.write' },
    { label: 'Overdue settlements', add: 'resolution.propose', approve: 'resolution.approve', other: [['overdue.acknowledge', 'Acknowledge']] },
  ] },
  { area: 'Vendor payments and bank', rows: [
    { label: 'Vendor settlements', view: 'settlement.view', add: 'settlement.prepare', approve: 'settlement.approve', other: [['settlement.pay', 'Pay'], ['settlement.hold', 'Hold'], ['settlement.month_close', 'Close month']] },
    { label: 'Vendor onboarding advance', add: 'vendor.onboarding_advance' },
    { label: 'Overdue vendor payments', view: 'overdue.vendor' },
    { label: 'Bank payment batches', view: 'bank.view', add: 'bank.prepare', approve: 'bank.approve', other: [['bank.download', 'Download file']] },
    { label: 'Tally exports', view: 'tally.view', add: 'tally.export' },
  ] },
  { area: 'Reports and admin', rows: [
    { label: 'Counts and queues', view: 'report.counts' },
    { label: 'Money reports', view: 'report.money', other: [['report.export', 'Download Excel']] },
    { label: 'Vendor payment reports', view: 'report.vendor_payments' },
    { label: 'Margins', view: 'report.margin' },
    { label: 'Old trip imports', add: 'import.history', approve: 'import.approve' },
    { label: 'Edit requests', add: 'editrequest.create', approve: 'editrequest.decide' },
    { label: 'Work allocation', edit: 'work.assign' },
    { label: 'Business settings', edit: 'workflow.write' },
    { label: 'Financial year', other: [['fy.close', 'Close year']] },
    { label: 'Year archive', add: 'archive.prepare', approve: 'archive.approve_removal', other: [['archive.verify', 'Verify']] },
  ] },
];

export const rowKeys = (r: MatrixRow): Ability[] => [...COLUMNS.flatMap(([c]) => (r[c] ? [r[c]!] : [])), ...(r.other ?? []).map(([k]) => k)];
export const matrixKeys = (): Ability[] => MATRIX.flatMap((g) => g.rows.flatMap(rowKeys));

/** The same permissions as a flat list, one real permission per entry: "Clients" + "Add". Nothing is blank because an entry exists only where a permission does. */
export interface Permission { key: Ability; area: string; fn: string; action: string }
export const PERMISSIONS: Permission[] = MATRIX.flatMap((g) => g.rows.flatMap((r) => [
  ...COLUMNS.flatMap(([c, l]) => (r[c] ? [{ key: r[c]!, area: g.area, fn: r.label, action: l }] : [])),
  ...(r.other ?? []).map(([key, l]) => ({ key, area: g.area, fn: r.label, action: l })),
]));
