// Single source of truth for master fields: drives validation, forms, list columns, import templates and DB column checks.
import { ABILITIES, type Ability } from '../access';
import { isValidDate, istLocalToUtc, utcToIstParts } from '../time';
import { rupeesToPaise, paiseToRupees } from '../money';
import type { FieldErrors } from '../errors';
import { STATES } from './standard-lists';
import { BILL_FORMATS } from '../bill';

export type FieldType = 'text' | 'longtext' | 'int' | 'pct' | 'decimal' | 'money' | 'date' | 'datetime' | 'bool' | 'enum' | 'lookup' | 'ref' | 'idlist' | 'group';

export interface Field {
  key: string;                // DB column and input key
  label: string;
  type: FieldType;
  required?: boolean;
  /** A document that can be attached beside this field; `kind` is the stored attachment kind. */
  attach?: { kind: string; label: string; required?: boolean };
  options?: { value: string; label: string }[]; // enum
  refEntity?: string;         // ref
  lookupEntity?: string;      // lookup: stored as the list entry's name (spelled as in the list), picked from a managed list
  group?: { key: string; label: string }[];     // group of yes/no sub-keys
  pattern?: RegExp; patternMsg?: string;
  maxLen?: number;
  readOnlyOnEdit?: boolean;
  help?: string;
  section?: string;            // form heading; a field without one stays in the section above it
  na?: boolean;               // empty means NA (not applicable): the blank choice reads "NA" and the list shows NA
  suggest?: 'city' | 'district'; // text box that offers the cities or districts of the chosen State (any other text is still allowed)
  list?: boolean;             // show in list
  import?: boolean;           // allowed in import template (default true)
  hidden?: boolean;           // not rendered by generic form (handled by dedicated action)
  sensitive?: boolean;
}

export interface MasterDef {
  entity: string;
  table: string;
  label: string;
  plural: string;
  writeAbility: Ability;
  /** Background record with no screen of its own. */
  internal?: boolean;
  fields: Field[];
  nameField: string;          // natural key used by import references / display
  clientScoped?: 'self' | 'client_id';
  importable: boolean;
  /** cross-field validation; receives parsed values (DB-typed) and the merged state */
  validate?: (v: Record<string, any>, ctx: { editing: boolean }) => FieldErrors;
}

const o = (...vals: string[]) => vals.map((v) => ({ value: v, label: v.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) }));
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const PHONE_RE = /^(?:\+91)?[6-9]\d{9}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const gstin = (key = 'gstin', label = 'GSTIN'): Field => ({ key, label, type: 'text', pattern: GSTIN_RE, patternMsg: 'Enter a valid 15-character GSTIN', maxLen: 15 });
const phone = (key: string, label: string, required = false): Field => ({ key, label, type: 'text', required, pattern: PHONE_RE, patternMsg: 'Enter a valid 10-digit Indian mobile number' });

export const CHARGES = [
  { key: 'loading', label: 'Loading' }, { key: 'unloading', label: 'Unloading' }, { key: 'fastag', label: 'FASTag' },
  { key: 'detention', label: 'Detention' }, { key: 'driver_bhatta', label: 'Driver bhatta' }, { key: 'other', label: 'Other' },
];
export const MANDATORY = [
  ['driver', 'Driver'], ['consignor_address', 'Consignor address'], ['consignor_gstin', 'Consignor GSTIN'],
  ['consignee_address', 'Consignee address'], ['consignee_gstin', 'Consignee GSTIN'], ['shipment_ref', 'Shipment reference'], 
  ['goods_invoice_number', 'Goods invoice number'], ['goods_invoice_date', 'Goods invoice date'], ['eway_bill', 'E-way bill number'], ['eway_valid_date', 'E-way bill valid until'],
  ['container_number', 'Container number'], ['seal_number', 'Seal number'], ['gate_in', 'Gate-in time'], ['gate_out', 'Gate-out time'],
].map(([key, label]) => ({ key, label }));
/** Always optional on a requisition: no client can be set to require these. */
export const NEVER_REQUIRED = ['shipment_ref', 'eway_valid_date', 'consignee_gstin'];
/** Fields that no longer exist; old client records and files may still name them, so they are passed over. */
const RETIRED_TRIP_FIELDS = ['portal_lr_ref'];
/** Printed on the LR and compulsory on every requisition, whatever the client's switches say. */
export const LR_REQUIRED = ['gate_in', 'gate_out'];
/** Shown together in the requisition's container and gate box. */
export const LR_GATE_BOX = ['container_number', 'seal_number', 'gate_in', 'gate_out'];

const rateMoney = (key: string, label: string, list?: boolean): Field => ({ key, label, type: 'money', ...(list ? { list } : {}) });

export const MASTERS: Record<string, MasterDef> = {
  client: {
    entity: 'client', table: 'clients', label: 'Client', plural: 'Clients', writeAbility: 'client.write', nameField: 'name', clientScoped: 'self', importable: true,
    validate: (v) => { const e: FieldErrors = {}; if (v.incentive_basis && v.incentive_amount_paise === null) e.incentive_amount_paise = 'Enter the incentive amount'; return e; },
    fields: [
      { key: 'name', section: 'Client details', label: 'Client name', type: 'text', required: true, maxLen: 200, list: true },
      gstin(),
      { key: 'address', label: 'Address', type: 'longtext' },
      { key: 'client_type', label: 'Type', type: 'text', maxLen: 80, hidden: true },
      { key: 'billing_contact', label: 'Billing / POD contact', type: 'text', maxLen: 200 },
      phone('whatsapp_number', 'WhatsApp number'),
      { key: 'credit_days', section: 'Billing and proof of delivery', label: 'Credit days', type: 'int', required: true, list: true, help: 'Whole calendar days. Due date = the date the client records the invoice + these days (owner decision P3-09).' },
      { key: 'credit_start', label: 'Credit period starts from', type: 'enum', hidden: true, options: o('invoice_date', 'invoice_submission', 'customer_acceptance'),
        help: 'Kept for history only. The owner decision (P3-09) counts credit days from the date the client records the invoice, whatever is chosen here.' },
      { key: 'pod_mode', label: 'POD required for billing', type: 'enum', required: true, options: [{ value: 'soft', label: 'Soft accepted' }, { value: 'hard', label: 'Hard copy required' }], list: true },
      { key: 'pod_days', label: 'POD turnaround (days)', type: 'int', help: 'Days after actual delivery to receive the POD. Blank means 7. The maximum is 7.' },
      { key: 'gst_pct', label: 'GST treatment (%)', type: 'pct', hidden: true, import: false, help: 'Blank = default 18%. Set only by Finance, on the client page.' },
      { key: 'default_advance_pct', label: 'Default advance (%)', type: 'pct' },
      { key: 'bill_format', label: 'Bill format', type: 'enum', options: BILL_FORMATS, list: true, help: 'The layout this client is billed in. Empty means the General Mills layout.' },
      { key: 'vendor_code', label: 'Our transporter code at this client', type: 'text', maxLen: 30, help: 'Printed on the freight bill.' },
      { key: 'site_code', label: 'Site code', type: 'text', maxLen: 30, help: 'Printed on the General Mills invoice.' },
      { key: 'bill_prefix', label: 'Own bill-number prefix', type: 'text', pattern: /^[A-Za-z0-9 /-]+$/, patternMsg: 'Letters, digits, spaces, - or / only', help: 'JSW gives numbers like JSW/0001/26-27. Empty uses the company series.' },
      { key: 'bill_start', label: 'Next bill number in that series', type: 'int', help: 'Used for the first bill of the series in a year. For example 264.' },
      { key: 'hold_limit_paise', label: 'New-trip hold limit (₹, blank = 25,00,000)', type: 'money' },
      { key: 'revenue_mode', section: 'Pricing and charges', label: 'Client revenue method', type: 'enum', options: [{ value: 'contract_rate', label: 'Contract rate' }, { value: 'adhoc_rate', label: 'Adhoc rate' }], list: true,
        help: 'Contract rate: the price comes from this client\u2019s rate rows. Adhoc rate: the executive types the client price on each requisition.' },
      { key: 'vendor_cost_mode', label: 'Vendor cost method (retired)', type: 'enum', options: [{ value: 'contract_rate', label: 'Contract rate' }, { value: 'percent_of_revenue', label: 'Percent of revenue' }, { value: 'manual', label: 'Manual' }], hidden: true, import: false },
      { key: 'vendor_share_pct', label: 'Vendor share of revenue (%)', type: 'pct', hidden: true, import: false },
      { key: 'incentive_basis', section: 'Incentive', label: 'Incentive based on', type: 'enum', options: [{ value: 'fixed', label: 'Fixed amount per month' }, { value: 'tonnage', label: 'Tonnage delivered in the month' }], help: 'Empty means no incentive.' },
      { key: 'incentive_amount_paise', label: 'Incentive amount (₹)', type: 'money', help: 'Fixed: the amount for a month. Tonnage: rupees per tonne above the level below.' },
      { key: 'incentive_min_tonnes', label: 'Tonnes a month to cross', type: 'decimal', help: 'Tonnage pays only on tonnes above this. Fixed pays once it is reached. Empty means from the first tonne.' },
      { key: 'mandatory_fields', section: 'Required trip fields', label: 'Required trip fields', type: 'group', group: MANDATORY.filter((m) => !['container_number', 'seal_number', 'gate_in', 'gate_out', ...NEVER_REQUIRED].includes(m.key)) },
    ],
  },
  place: {
    entity: 'place', table: 'places', label: 'Place', plural: 'Places', writeAbility: 'place.write', nameField: 'name', importable: true,
    fields: [
      { key: 'name', label: 'Place name', type: 'text', required: true, maxLen: 120, list: true },
      { key: 'state', label: 'State', type: 'enum', required: true, options: STATES.map((s) => ({ value: s, label: s })), list: true },
      { key: 'city_code', label: 'City code (printed on freight bills)', type: 'text', maxLen: 20 },
      { key: 'district', label: 'District', type: 'text', maxLen: 80, suggest: 'district', list: true, help: 'Pick from the list for the state, or type one that is missing.' },
      { key: 'kind', label: 'Type', type: 'enum', options: o('city', 'district', 'taluka'), list: true, help: 'Use Taluka for a client-specific origin or destination below district level.' },
      { key: 'client_id', label: 'Only for this client', type: 'ref', refEntity: 'client', help: 'Leave empty for a place anyone can use. A client-specific taluka shows up only for that client.' },
      { key: 'allowed_as', label: 'Allowed on LRs as', type: 'enum', required: true, options: o('origin', 'destination', 'both'), list: true },
    ],
  },
  truck_type: {
    entity: 'truck_type', table: 'truck_types', label: 'Vehicle type', plural: 'Vehicle types', writeAbility: 'vehicle.write', nameField: 'name', importable: true,
    fields: [{ key: 'name', label: 'Vehicle type', type: 'text', required: true, maxLen: 80, list: true }],
  },
  business_type: {
    entity: 'business_type', table: 'business_types', label: 'Business type', plural: 'Business types', writeAbility: 'rate.write', nameField: 'name', importable: true,
    fields: [{ key: 'name', label: 'Business type', type: 'text', required: true, maxLen: 80, list: true }],
  },
  business_sub_type: {
    entity: 'business_sub_type', table: 'business_sub_types', label: 'Business sub type', plural: 'Business sub types', writeAbility: 'rate.write', nameField: 'name', importable: true,
    fields: [{ key: 'business_type_id', label: 'Business type', type: 'ref', refEntity: 'business_type', required: true, list: true },
      { key: 'name', label: 'Business sub type', type: 'text', required: true, maxLen: 80, list: true }],
  },
  route: {
    entity: 'route', table: 'routes', label: 'Lane', plural: 'Lanes', writeAbility: 'rate.write', nameField: 'name', importable: false, internal: true, // no screen: kept by rates and trips
    fields: [
      { key: 'name', label: 'Route name / code', type: 'text', required: true, maxLen: 120, list: true },
      { key: 'origin_place_id', label: 'Origin', type: 'ref', refEntity: 'place', required: true, list: true },
      { key: 'destination_place_id', label: 'Destination', type: 'ref', refEntity: 'place', required: true, list: true },
      { key: 'default_consignee', label: 'Default consignee', type: 'text', maxLen: 200 },
      { key: 'approval_region', label: 'Approval region', type: 'text', maxLen: 80 },
      { key: 'approval_location', label: 'Dispatch location for approvals', type: 'text', maxLen: 80 },
      { key: 'distance_km', label: 'Standard distance (km)', type: 'decimal' },
      { key: 'transit_days', label: 'Delivery TAT (days)', type: 'int', help: 'Calendar days from trip date to expected delivery. Drives the forecast dates until actual delivery is recorded.' },
      { key: 'pod_days', label: 'POD turnaround (days)', type: 'int', help: 'Used only when the client has none. Maximum 7.' },
      { key: 'hard_copy_pod', label: 'Hard-copy POD required (not used: the Client Master decides soft or hard)', type: 'bool' },
    ],
  },
  vendor: {
    entity: 'vendor', table: 'vendors', label: 'Vendor', plural: 'Vendors', writeAbility: 'vendor.write', nameField: 'name', importable: true,
    fields: [
      { key: 'name', section: 'Vendor details', label: 'Vendor name', type: 'text', required: true, maxLen: 200, list: true },
      { key: 'supplier_code', label: 'Supplier code', type: 'text', maxLen: 40, list: true },
      { key: 'state', label: 'Vendor state', type: 'enum', options: STATES.map((s) => ({ value: s, label: s })) },
      { key: 'address', label: 'Address', type: 'longtext' },
      { key: 'supply_type', label: 'Vehicles this vendor supplies', type: 'enum', options: [{ value: 'fixed', label: 'Fixed vehicles only' }, { value: 'adhoc', label: 'Ad hoc vehicles only' }, { value: 'both', label: 'Both' }], list: true, help: 'A fixed vehicle is on a contract rate with this vendor; an ad hoc vehicle is hired trip by trip with the cost typed on the requisition.' },
      { key: 'hold_limit_paise', label: 'New-trip hold limit (₹, blank = 1,00,000)', type: 'money' },
      { ...phone('mobile', 'Mobile number'), section: 'Contacts' },
      { key: 'email', label: 'Email address', type: 'text', pattern: EMAIL_RE, patternMsg: 'Enter a valid email address' },
      { key: 'contact_person', label: 'Contact person name', type: 'text', maxLen: 120 },
      { key: 'secondary_contact_name', label: 'Secondary contact name', type: 'text', maxLen: 120 },
      phone('secondary_contact_mobile', 'Secondary contact mobile'),
      { key: 'pan', section: 'Tax', label: 'PAN', type: 'text', attach: { kind: 'kyc_pan', label: 'PAN card copy' }, pattern: /^[A-Z]{5}\d{4}[A-Z]$/, patternMsg: 'Enter a valid PAN (e.g. ABCDE1234F)' },
      { key: 'gst_registered', label: 'GST registered', type: 'bool', list: true },
      { ...gstin('gstin', 'GST registration number'), attach: { kind: 'kyc_gst', label: 'GST certificate' } },
      { key: 'gst_registration_date', label: 'GST registration date', type: 'date' },
      { key: 'trade_name', label: 'Trade name', type: 'text', maxLen: 200 },
      { key: 'gst_billing', label: 'Vendor issues GST bills', type: 'bool', help: 'Tick this alone for a vendor used only for billing: it owns no vehicles.' },
      { key: 'gst_effective_from', label: 'GST applicable from (IST)', type: 'datetime' },
      { key: 'tds_pct', label: 'TDS rate (%)', type: 'pct' },
      { key: 'placement_status', label: 'Vendor approval', type: 'enum', options: o('pending', 'approved', 'suspended'), list: true, hidden: true, import: false },
      { key: 'kyc_status', label: 'KYC status', type: 'enum', options: o('pending', 'verified', 'rejected'), hidden: true, import: false },
    ],
    validate: (v) => {
      const e: FieldErrors = {};
      // "Issues GST bills" without "GST registered" marks a billing-only vendor: its GSTIN is asked for when it is settled.
      if (v.gst_registered) {
        if (!v.gstin) e.gstin = 'Enter the GSTIN, or untick \u201cGST registered\u201d';
        if (!v.gst_registration_date) e.gst_registration_date = 'Enter the registration date, or untick \u201cGST registered\u201d';
      } else if (v.gstin && !v.gst_billing) e.gstin = 'Tick \u201cGST registered\u201d to save a GSTIN, or clear this box';
      return e;
    },
  },
  vendor_bank: {
    entity: 'vendor_bank', table: 'vendor_banks', label: 'Vendor bank', plural: 'Vendor banks', writeAbility: 'vendor.bank.write', nameField: 'vendor_id', importable: false,
    fields: [
      { key: 'vendor_id', label: 'Vendor', type: 'ref', refEntity: 'vendor', required: true, readOnlyOnEdit: true, list: true },
      { key: 'account_holder', label: 'Account holder', type: 'text', required: true, maxLen: 200 },
      { key: 'account_number', label: 'Account number', type: 'text', required: true, pattern: /^\d{6,24}$/, patternMsg: 'Digits only (6–24). Stored as text.', sensitive: true },
      { key: 'ifsc', label: 'IFSC code', type: 'text', required: true, pattern: IFSC_RE, patternMsg: 'Enter a valid IFSC (e.g. HDFC0001234)' },
      { key: 'bank_name', label: 'Bank name', type: 'text', required: true, maxLen: 120 },
      { key: 'account_type', label: 'Type of account', type: 'enum', required: true, options: o('current', 'savings', 'cash_credit', 'overdraft', 'other') },
    ],
  },
  driver: {
    entity: 'driver', table: 'drivers', label: 'Driver', plural: 'Drivers', writeAbility: 'driver.write', nameField: 'name', importable: true,
    fields: [
      { key: 'name', label: 'Driver name', type: 'text', required: true, maxLen: 120, list: true },
      phone('phone', 'Driver / WhatsApp number', true),
      { key: 'vendor_id', label: 'Vendor', type: 'ref', refEntity: 'vendor' },
    ],
  },
  vehicle: {
    entity: 'vehicle', table: 'vehicles', label: 'Vehicle', plural: 'Vehicles', writeAbility: 'vehicle.write', nameField: 'number', importable: true,
    fields: [
      { key: 'number', section: 'Vehicle', label: 'Vehicle number', type: 'text', attach: { kind: 'vehicle_rc', label: 'RC copy' }, required: true, maxLen: 20, pattern: /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/, patternMsg: 'Letters/digits without spaces, e.g. MH12AB1234', list: true },
      { key: 'primary_vendor_id', label: 'Primary vendor', type: 'ref', refEntity: 'vendor', required: true, list: true },
      { key: 'vehicle_type', label: 'Vehicle type', type: 'lookup', lookupEntity: 'truck_type', help: 'Pick from the list. A missing type is added under Records, Vehicle Type.' },
      { key: 'rated_tonnes', label: 'Rated capacity (tonnes)', type: 'decimal' },
      { key: 'insurance_valid_to', attach: { kind: 'vehicle_insurance', label: 'Insurance copy' }, section: 'Documents', label: 'Insurance valid up to', type: 'date', required: true, list: true },
      { key: 'permit_valid_to', attach: { kind: 'vehicle_permit', label: 'Permit copy' }, label: 'Permit valid up to', type: 'date', required: true },
      { key: 'fitness_valid_to', attach: { kind: 'vehicle_fitness', label: 'Fitness certificate' }, label: 'Fitness valid up to', type: 'date', required: true },
      { key: 'allocated_by_other', section: 'Allocation', label: 'Vehicle allocated by other vendor', type: 'bool' },
      { key: 'allocating_vendor_id', label: 'Allocating vendor', type: 'ref', refEntity: 'vendor' },
      { key: 'default_driver_id', label: 'Default driver', type: 'ref', refEntity: 'driver' },
      { key: 'fixed_vehicle', label: 'Fixed vehicle (on a contract rate; otherwise ad hoc)', type: 'bool', list: true },
    ],
    validate: (v) => {
      const e: FieldErrors = {};
      if (v.allocated_by_other && !v.allocating_vendor_id) e.allocating_vendor_id = 'Select the allocating vendor';
      if (!v.allocated_by_other && v.allocating_vendor_id) e.allocating_vendor_id = 'Only when allocated by another vendor';
      if (v.allocated_by_other && v.allocating_vendor_id && v.allocating_vendor_id === v.primary_vendor_id) e.allocating_vendor_id = 'Must differ from the primary vendor';
      return e;
    },
  },
  petrol_pump: {
    entity: 'petrol_pump', table: 'petrol_pumps', label: 'Petrol pump', plural: 'Petrol pumps', writeAbility: 'petrol_pump.write', nameField: 'name', importable: true,
    fields: [
      { key: 'name', label: 'Petrol pump name', type: 'text', required: true, maxLen: 160, list: true },
      { key: 'state', label: 'State', type: 'enum', required: true, options: STATES.map((s) => ({ value: s, label: s })) },
      { key: 'location', label: 'City', type: 'text', required: true, maxLen: 120, suggest: 'city', list: true },
      { key: 'discount_paise', label: 'Discount per litre (₹)', type: 'money', required: true, list: true },
    ],
  },
  rate_line: {
    entity: 'rate_line', table: 'rate_lines', label: 'Rate line', plural: 'Rate Master', writeAbility: 'rate.write', nameField: 'line_ref', clientScoped: 'client_id', importable: true,
    fields: [
      { key: 'line_ref', section: 'What the rate covers', label: 'Rate line reference', type: 'text', maxLen: 80, list: true, readOnlyOnEdit: true, help: 'Leave empty to number it automatically.' },
      { key: 'signed_ref', label: 'Signed contract reference', type: 'text', maxLen: 120, attach: { kind: 'contract', label: 'Contract copy', required: true } },
      { key: 'client_id', label: 'Client', type: 'ref', refEntity: 'client', required: true, list: true, readOnlyOnEdit: true },
      { key: 'business_type', label: 'Business type', type: 'lookup', lookupEntity: 'business_type', required: true, list: true, help: 'Add types under Records, Business Type.' },
      { key: 'business_sub_type', label: 'Business sub type', type: 'lookup', lookupEntity: 'business_sub_type', na: true, list: true },
      { key: 'vehicle_type', label: 'Vehicle type', type: 'lookup', lookupEntity: 'truck_type', required: true, list: true },
      { key: 'origin_place_id', label: 'Origin', type: 'ref', refEntity: 'place', na: true, list: true, help: 'NA means any origin.' },
      { key: 'destination_place_id', label: 'Destination', type: 'ref', refEntity: 'place', na: true, list: true, help: 'NA means any destination.' },
      { key: 'origin_address', label: 'Pickup (origin) address', type: 'text', maxLen: 200, help: 'Offered as the Consignor on a requisition.' },
      { key: 'destination_address', label: 'Delivery (destination) address', type: 'text', maxLen: 200, help: 'Offered as the Consignee on a requisition.' },
      { ...gstin('origin_gstin', 'Consignor GSTIN'), help: 'Offered on a requisition from this origin.' },
      { ...gstin('destination_gstin', 'Consignee GSTIN'), help: 'Offered on a requisition to this destination.' },
      { ...rateMoney('customer_rate_per_tonne_paise', 'Revenue per tonne (₹)', true), section: 'Revenue' },
      rateMoney('revenue_paise', 'Revenue per trip (₹)', true),
      { key: 'route_id', label: 'Kept automatically', type: 'ref', refEntity: 'route', hidden: true, import: false },
      // Lane details kept from older rate lines; no longer typed or imported.
      { key: 'transit_days', label: 'Delivery days (TAT)', type: 'int', hidden: true, import: false },
      { key: 'pod_days', label: 'POD turnaround (days)', type: 'int', hidden: true, import: false },
      { key: 'distance_km', label: 'Standard distance (km)', type: 'decimal', hidden: true, import: false },
      { key: 'default_consignee', label: 'Default consignee', type: 'text', hidden: true, import: false },
      { key: 'approval_region', label: 'Approval region', type: 'text', hidden: true, import: false },
      { key: 'approval_location', label: 'Dispatch location for approvals', type: 'text', hidden: true, import: false },
      { key: 'vehicle_id', section: 'Contract terms', label: 'Dedicated vehicle', type: 'ref', refEntity: 'vehicle' },
      { key: 'vendor_id', label: 'Vendor', type: 'ref', refEntity: 'vendor', list: true },
      { key: 'business_model', label: 'Business model', type: 'enum', help: 'Empty: fixed-term if a rate per trip is given, otherwise per tonne.', options: [{ value: 'monthly_rental', label: 'Monthly rental' }, { value: 'flexible_per_tonne', label: 'Flexible per tonne' }, { value: 'fixed_term', label: 'Fixed-term deployment' }], list: true },
      { key: 'order_type', label: 'Order type', type: 'text', maxLen: 80 },
      { key: 'advance_category', label: 'Advance category', type: 'enum', options: o('cement', 'non_cement') },
      { key: 'applicable_from', section: 'Dates', label: 'Applicable from', type: 'date', required: true, list: true },
      { key: 'applicable_to', label: 'Applicable through', type: 'date' },
      { key: 'activation_at', label: 'Rate change applicable from (IST)', type: 'datetime', help: 'Empty: from the start of the Applicable from date.' },
      { ...rateMoney('vendor_payable_paise', 'Vendor payable base per trip (₹)'), section: 'Vendor cost and other rates' },
      { key: 'advance_override_pct', label: 'Advance override (%)', type: 'pct' },
      { key: 'invoice_prep_days', label: 'Invoice preparation turnaround (days)', type: 'int' },
      rateMoney('customer_rent_paise', 'Customer monthly rental (₹)'),
      rateMoney('vendor_rent_paise', 'Vendor monthly rental (₹)'),
      rateMoney('customer_maint_per_km_paise', 'Customer maintenance per km (₹)'),
      rateMoney('vendor_maint_per_km_paise', 'Vendor maintenance per km (₹)'),
      rateMoney('customer_bonus_per_tonne_paise', 'Customer performance bonus per tonne (₹)'),
      { key: 'proration_basis', label: 'Rental proration basis', type: 'enum', options: o('calendar_days', 'contracted_days') },
      { key: 'onboarding_recovery_terms', label: 'Onboarding advance recovery terms', type: 'longtext' },
      rateMoney('vendor_rate_per_tonne_paise', 'Vendor rate per tonne (₹)'),
      { key: 'billing_basis', label: 'Customer billing basis', type: 'enum', options: o('per_trip', 'per_tonne', 'per_month', 'other') },
      rateMoney('customer_rate_paise', 'Customer rate per selected unit (₹)'),
      rateMoney('vendor_rate_per_trip_paise', 'Vendor rate per trip (₹)'),
      { key: 'supersedes_id', label: 'Supersedes', type: 'ref', refEntity: 'rate_line', hidden: true, import: false },
    ],
    validate: (v, o) => {
      const e: FieldErrors = {};
      if (!o.editing || v.business_model === null) {
        v.business_model ||= v.revenue_paise != null ? 'fixed_term' : 'flexible_per_tonne';
        if (v.revenue_paise != null && !v.billing_basis) v.billing_basis = 'per_trip';
      }
      if ((!o.editing || v.activation_at === null) && !v.activation_at && v.applicable_from) v.activation_at = istLocalToUtc(`${v.applicable_from}T00:00`);
      if (v.applicable_from && v.applicable_to && v.applicable_to < v.applicable_from) e.applicable_to = 'Must be on or after Applicable from';
      if (!o.editing && v.business_model !== 'monthly_rental' && RATE_PRICES.every((k) => v[k] == null)) e.customer_rate_per_tonne_paise = 'Enter a price: revenue per tonne or per trip, or what the vendor is paid';
      return e;
    },
  },
};

/** A rate line must carry at least one of these (a monthly rental is priced on the trip). */
const RATE_PRICES = ['customer_rate_per_tonne_paise', 'revenue_paise', 'customer_rate_paise', 'customer_rent_paise', 'vendor_payable_paise', 'vendor_rate_per_tonne_paise', 'vendor_rate_per_trip_paise', 'vendor_rent_paise'];

/** A non-cement rate records only what it covers and its revenue; these sections are not asked for. */
export const NONCEMENT_SKIPS = ['Contract terms', 'Dates', 'Vendor cost and other rates'];
export function nonCementSkipped(def: { fields: { key: string; section?: string; hidden?: boolean }[] }): Set<string> {
  let section = ''; const out = new Set<string>();
  for (const f of def.fields) { section = f.section ?? section; if (NONCEMENT_SKIPS.includes(section) && !f.hidden) out.add(f.key); }
  return out;
}

export const IMPORT_ORDER = ['client', 'place', 'truck_type', 'business_type', 'business_sub_type', 'vendor', 'driver', 'vehicle', 'petrol_pump', 'rate_line'];
/** Add and Delete sit beside the write (Edit) permission; a master without its own uses Edit to add and the Administrator to delete. */
const sibling = (def: MasterDef, verb: 'add' | 'delete') => { const k = def.writeAbility.replace(/\.write$/, `.${verb}`); return k in ABILITIES ? (k as Ability) : undefined; };
export const addAbility = (def: MasterDef): Ability => sibling(def, 'add') ?? def.writeAbility;
export const deleteAbility = (def: MasterDef): Ability | undefined => sibling(def, 'delete');
export const ENTITY_ALIASES: Record<string, string> = Object.fromEntries(Object.values(MASTERS).map((m) => [m.table, m.entity]));
export const masterDef = (e: string): MasterDef => { const d = MASTERS[e]; if (!d) throw new Error(`unknown master ${e}`); return d; };

/** People type codes and numbers with spaces, dashes or small letters; the stored form has none. */
export const tidy = (key: string, s: string): string =>
  /(^|_)(gstin|ifsc|pan)$/.test(key) ? s.toUpperCase().replace(/\s+/g, '')
    : key === 'number' ? s.toUpperCase().replace(/[\s-]+/g, '')
      : /(^|_)(phone|mobile|whatsapp_number)$/.test(key) ? s.replace(/[\s-]+/g, '')
        : key === 'account_number' ? s.replace(/\s+/g, '') : s;
const num = /^\d+(\.\d+)?$/;
const MAX_PCT_DECIMALS = 2;

/** Parse raw (string/JSON) input into DB-typed values. Money is rupees in, paise out; datetime is IST in, UTC Date out. */
export function parseInput(def: MasterDef, raw: Record<string, any>, opts: { editing: boolean; only?: Set<string> }): { values: Record<string, any>; errors: FieldErrors } {
  const values: Record<string, any> = {}; const errors: FieldErrors = {};
  for (const f of def.fields) {
    if (f.hidden) continue;
    if (opts.only && !opts.only.has(f.key)) continue;
    const has = Object.prototype.hasOwnProperty.call(raw, f.key);
    if (opts.editing && !has) continue;
    let v = raw[f.key];
    if (typeof v === 'string') v = v.trim();
    const blank = v === undefined || v === null || v === '' || (f.na && typeof v === 'string' && v.toUpperCase() === 'NA') || (f.type === 'idlist' && Array.isArray(v) && v.length === 0);
    if (f.type === 'bool') {
      if (blank) { values[f.key] = false; continue; }
      const s = String(v).toLowerCase();
      if (['true', 'on', '1', 'yes'].includes(s)) values[f.key] = true;
      else if (['false', 'off', '0', 'no'].includes(s)) values[f.key] = false;
      else errors[f.key] = 'Must be Yes or No';
      continue;
    }
    if (f.type === 'group') {
      const g: Record<string, string | boolean> = {};
      const src = (blank ? {} : v) as Record<string, any>;
      for (const sub of f.group!) {
        const sv = src[sub.key];
        g[sub.key] = sv === true || sv === 'true' || sv === 'on' || sv === 'yes' || sv === 'Yes';
      }
      for (const k of Object.keys(src)) if (!f.group!.some((s) => s.key === k) && ![...NEVER_REQUIRED, ...RETIRED_TRIP_FIELDS].includes(k)) errors[`${f.key}.${k}`] = 'Unknown key';
      values[f.key] = g; continue;
    }
    if (blank) {
      if (f.required) errors[f.key] = 'Required';
      else values[f.key] = f.type === 'idlist' ? [] : null;
      continue;
    }
    switch (f.type) {
      case 'text': case 'longtext': case 'lookup': {
        const s = tidy(f.key, String(v));
        if (typeof raw[f.key] === 'number') { errors[f.key] = 'Enter as text (a numeric value may have lost leading zeros)'; break; }
        if (f.maxLen && s.length > f.maxLen) errors[f.key] = `At most ${f.maxLen} characters`;
        else if (f.pattern && !f.pattern.test(s)) errors[f.key] = f.patternMsg ?? 'Invalid format';
        else values[f.key] = s;
        break;
      }
      case 'int': {
        if (!/^\d+$/.test(String(v))) errors[f.key] = 'Enter a whole number';
        else values[f.key] = Number(v);
        break;
      }
      case 'pct': {
        const s = String(v).replace(/%$/, '');
        if (!num.test(s) || (s.split('.')[1]?.length ?? 0) > MAX_PCT_DECIMALS) errors[f.key] = 'Enter a percentage with up to 2 decimals';
        else if (Number(s) > 100) errors[f.key] = 'Percentage cannot exceed 100';
        else values[f.key] = s;
        break;
      }
      case 'decimal': {
        const s = String(v);
        if (!num.test(s)) errors[f.key] = 'Enter a positive number'; else values[f.key] = s;
        break;
      }
      case 'money': {
        const p = rupeesToPaise(String(v));
        if (p === null) errors[f.key] = 'Enter an amount in rupees (up to 2 decimals)'; else values[f.key] = p.toString();
        break;
      }
      case 'date': {
        const s = String(v);
        if (!isValidDate(s)) errors[f.key] = 'Use a valid date (YYYY-MM-DD)'; else values[f.key] = s;
        break;
      }
      case 'datetime': {
        try { values[f.key] = v instanceof Date ? v : istLocalToUtc(String(v)); } catch { errors[f.key] = 'Use IST date and time (YYYY-MM-DDTHH:mm)'; }
        break;
      }
      case 'enum': {
        const s = String(v);
        const hit = f.options!.find((x) => x.value === s || x.label.toLowerCase() === s.toLowerCase());
        if (!hit) errors[f.key] = `Choose one of: ${f.options!.map((x) => x.label).join(', ')}`; else values[f.key] = hit.value;
        break;
      }
      case 'ref': {
        if (!/^[0-9a-f-]{36}$/i.test(String(v))) errors[f.key] = 'Select a valid record'; else values[f.key] = String(v);
        break;
      }
      case 'idlist': {
        const arr = Array.isArray(v) ? v : [v];
        if (!arr.every((x) => /^[0-9a-f-]{36}$/i.test(String(x)))) errors[f.key] = 'Invalid selection'; else values[f.key] = arr;
        break;
      }
    }
  }
  if (def.entity === 'place' && (opts.editing ? 'kind' in values : true) && !values.kind) values.kind = 'city'; // Type is optional on the form; an empty one means city
  return { values, errors };
}

/** DB row -> form-friendly strings (paise -> rupees, UTC -> IST local). */
export function toFormValues(def: MasterDef, row: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const f of def.fields) {
    const v = row[f.key];
    if (v === null || v === undefined) { out[f.key] = f.type === 'group' ? {} : ''; continue; }
    switch (f.type) {
      case 'money': out[f.key] = paiseToRupees(v); break;
      case 'datetime': { const p = utcToIstParts(new Date(v)); out[f.key] = `${p.date}T${p.time}`; break; }
      case 'date': out[f.key] = v instanceof Date ? utcToIstParts(new Date(v.getTime())).date : String(v).slice(0, 10); break;
      case 'bool': out[f.key] = !!v; break;
      default: out[f.key] = v;
    }
  }
  return out;
}
