import type { Db } from './db';
import { type Actor, requireAbility } from './access';
import { audit } from './audit';
import { invalid } from './errors';
import { istLocalToUtc } from './time';
import { rupeesToPaise } from './money';

export type SettingGroup = 'lr_numbering' | 'advance_policy' | 'pod_invoicing' | 'p3_policy' | 'billing' | 'letterhead';
export const DEFAULTS = {
  // Q9: ADV/FY/sequence, from 0001 on 1 April. 'continuous' and 'calendar_year' remain for older configurations.
  lr_numbering: { lr_prefix: 'ADV', sequence_mode: 'fy', digits: 4, start_seq: 1 },
  // Contract-type advance rates (Cement 70, Non-cement 90, Fixed 75, Ad hoc 75). trip_limit: cumulative approved advance per trip in rupees (blank = unset, so every advance goes to Manager then Admin).
  // cap_*: vendor cost as % of base freight above which only an Administrator exception lets the LR issue (blank = cap off). pump_rate_gate: all|off.
  advance_policy: { cement_pct: '70', non_cement_pct: '90', fixed_pct: '75', adhoc_pct: '75', trip_limit: '', cap_cement: '95', cap_non_cement: '95', cap_ad_hoc: '95', pump_rate_gate: 'all',
    // Phase 4A: GST % on a GST-billing vendor's invoice (blank = refuse to prepare), and days from approval to the settlement due date.
    vendor_gst_pct: '', settlement_due_days: '7',
    // Minimum margin (% of revenue) a fixed vehicle must earn; below it the requisition cannot go forward. Administrator-only, like every setting.
    min_margin_fixed_pct: '5' },
  pod_invoicing: { default_pod_days: 7 as number | null, default_client_gst_pct: null as string | null },
  // owner-gated treatments: absent means NOT enabled and the workflow refuses visibly
  p3_policy: { mixed_invoice_receipts: null as string | null },
  // P3-07: invoice and note series (prefix/FY/sequence). Numbering is refused until a prefix is configured.
  billing: { invoice_prefix: null as string | null, invoice_start: 1, credit_prefix: null as string | null, debit_prefix: null as string | null, note_start: 1 },
  // our own details printed at the head of a client's freight bill
  letterhead: { company_name: '', address: '', phone: '', email: '', gstin: '', pan: '', sac: '', bank_account_name: '', bank_name: '', bank_account_no: '', bank_ifsc: '', bank_branch: '', terms: '1. Interest @12% p.a. will be charged if the payment is not credited as per credit terms.\n2. Any change or discrepancy in invoice is to be notified to us within 7 days of the receipt of invoice.' },
};
/** The details on the company's printed consignment note: what the LR shows, and what Settings starts from, until they are saved. */
export const OWN_DETAILS = { company_name: 'Advay Corporation', address: 'Registered Office: Raheja Vihar, C-1813, Maple Leaf,\nChandivali Farm Road, Powai, Mumbai - 400072.', phone: '9004648037', email: 'operations@advaycorp.in', gstin: '27AAFHV3053B1ZD', pan: 'AAFHV3053B' };
export interface EffectiveSettings {
  lr_numbering: typeof DEFAULTS.lr_numbering;
  advance_policy: typeof DEFAULTS.advance_policy;
  pod_invoicing: typeof DEFAULTS.pod_invoicing;
  p3_policy: typeof DEFAULTS.p3_policy;
  billing: typeof DEFAULTS.billing;
  letterhead: typeof DEFAULTS.letterhead;
}

function validate(group: SettingGroup, raw: Record<string, any>): { values: Record<string, any>; errors: Record<string, string> } {
  const e: Record<string, string> = {}; const v: Record<string, any> = {};
  const pct = (k: string) => { const s = String(raw[k] ?? '').trim(); if (!/^\d+(\.\d{1,2})?$/.test(s) || Number(s) > 100) e[k] = 'Enter a percentage from 0 to 100 (max 2 decimals)'; else v[k] = s; };
  const int = (k: string, min: number, max: number) => { const s = String(raw[k] ?? '').trim(); if (!/^\d+$/.test(s) || Number(s) < min || Number(s) > max) e[k] = `Enter a whole number from ${min} to ${max}`; else v[k] = Number(s); };
  if (group === 'lr_numbering') {
    const p = String(raw.lr_prefix ?? '').trim().toUpperCase();
    if (!/^[A-Z0-9/-]{1,12}$/.test(p)) e.lr_prefix = '1–12 characters: letters, digits, - or /'; else v.lr_prefix = p;
    if (!['continuous', 'calendar_year', 'fy'].includes(raw.sequence_mode)) e.sequence_mode = 'Choose Financial year, Calendar year or Continuous'; else v.sequence_mode = raw.sequence_mode;
    int('digits', 3, 10); int('start_seq', 1, 2_000_000_000);
  } else if (group === 'advance_policy') {
    pct('cement_pct'); pct('non_cement_pct');
    for (const k of ['fixed_pct', 'adhoc_pct']) if (raw[k] !== undefined) pct(k);
    for (const k of ['cap_cement', 'cap_non_cement', 'cap_ad_hoc']) if (raw[k] !== undefined) { if (String(raw[k]).trim() === '') v[k] = ''; else pct(k); }
    if (raw.trip_limit !== undefined) { const x = String(raw.trip_limit).trim(); if (x === '') v.trip_limit = ''; else if (rupeesToPaise(x) === null || rupeesToPaise(x)! <= 0n) e.trip_limit = 'Enter rupees above zero, or leave blank to send every advance to the Manager and Administrator'; else v.trip_limit = x; }
    if (raw.vendor_gst_pct !== undefined) { if (String(raw.vendor_gst_pct).trim() === '') v.vendor_gst_pct = ''; else pct('vendor_gst_pct'); }
    if (raw.min_margin_fixed_pct !== undefined) pct('min_margin_fixed_pct');
    if (raw.settlement_due_days !== undefined) int('settlement_due_days', 0, 365);
    if (raw.pump_rate_gate !== undefined) { if (!['all', 'off'].includes(raw.pump_rate_gate)) e.pump_rate_gate = 'Choose all or off'; else v.pump_rate_gate = raw.pump_rate_gate; }
  }
  else if (group === 'p3_policy') { for (const k of ['mixed_invoice_receipts']) { const x = String(raw[k] ?? '').trim(); if (!['yes', 'no'].includes(x)) e[k] = 'Choose yes or no'; else v[k] = x; } }
  else if (group === 'billing') {
    for (const k of ['invoice_prefix', 'credit_prefix', 'debit_prefix']) { const x = String(raw[k] ?? '').trim().toUpperCase(); if (!/^[A-Z0-9-]{1,12}$/.test(x)) e[k] = '1–12 characters: letters, digits or -'; else v[k] = x; }
    int('invoice_start', 1, 2_000_000_000); int('note_start', 1, 2_000_000_000);
    if (!e.invoice_prefix && !e.credit_prefix && !e.debit_prefix && new Set([v.invoice_prefix, v.credit_prefix, v.debit_prefix]).size < 3) e.credit_prefix = 'Invoice, credit-note and debit-note series need three different prefixes';
  }
  else if (group === 'letterhead') {
    for (const k of ['company_name', 'address', 'phone', 'email', 'gstin', 'pan', 'sac', 'bank_account_name', 'bank_name', 'bank_account_no', 'bank_ifsc', 'bank_branch', 'terms']) v[k] = String(raw[k] ?? '').replace(/\r/g, '').trim();
    v.gstin = v.gstin.toUpperCase(); v.pan = v.pan.toUpperCase();
    if (v.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(v.pan)) e.pan = 'Enter a valid 10-character PAN';
    v.bank_ifsc = v.bank_ifsc.toUpperCase();
    if (v.bank_ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v.bank_ifsc)) e.bank_ifsc = 'Enter a valid 11-character IFSC';
    if (v.bank_account_no && !/^\d{6,20}$/.test(v.bank_account_no)) e.bank_account_no = 'Digits only';
    if (!v.company_name) e.company_name = 'Enter the company name';
    if (!v.address) e.address = 'Enter the address';
    if (v.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v.gstin)) e.gstin = 'Enter a valid 15-character GSTIN';
    for (const k of Object.keys(v)) if (v[k].length > 300) e[k] = 'Use up to 300 characters';
  }
  else { int('default_pod_days', 0, 7); pct('default_client_gst_pct'); }
  return { values: v, errors: e };
}

/** Admin only. Appends a revision; `effectiveFromIst` (YYYY-MM-DDTHH:mm, IST) schedules a future change. */
export async function saveSettings(db: Db, actor: Actor, group: SettingGroup, raw: Record<string, any>, opts: { effectiveFromIst?: string; reason?: string } = {}) {
  requireAbility(actor, 'workflow.write');
  const { values, errors } = validate(group, raw);
  let eff: Date | null = null; // null = database clock
  if (opts.effectiveFromIst) { try { eff = istLocalToUtc(opts.effectiveFromIst); } catch { errors.effective_from = 'Use IST date and time'; } }
  if (Object.keys(errors).length) throw invalid(errors);
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,1))', [`${actor.orgId}:${group}`]);
  const seq = Number((await db.query('select coalesce(max(seq),0)+1 n from workflow_setting_revisions where org_id=$1 and setting_group=$2', [actor.orgId, group])).rows[0].n);
  const r = await db.query(
    `insert into workflow_setting_revisions (org_id, setting_group, seq, effective_from, values, reason, changed_by) values ($1,$2,$3,coalesce($4::timestamptz, clock_timestamp()),$5,$6,$7) returning id`,
    [actor.orgId, group, seq, eff, JSON.stringify(values), opts.reason ?? null, actor.employeeId]);
  await audit(db, actor, { entityType: 'workflow_settings', entityId: `${group}#${seq}`, action: 'save', revision: seq, reason: opts.reason, detail: { values, effectiveFrom: eff ? eff.toISOString() : 'now' } });
  return { id: r.rows[0].id as string, seq, effectiveFrom: eff };
}

/** Settings in force at `at`. Each group resolves independently by its own effective time. */
export async function effectiveSettings(db: Db, at?: Date): Promise<EffectiveSettings> {
  const out: any = { lr_numbering: { ...DEFAULTS.lr_numbering }, advance_policy: { ...DEFAULTS.advance_policy }, pod_invoicing: { ...DEFAULTS.pod_invoicing }, p3_policy: { ...DEFAULTS.p3_policy }, billing: { ...DEFAULTS.billing }, letterhead: { ...DEFAULTS.letterhead } };
  const r = await db.query(
    `select distinct on (setting_group) setting_group, values from workflow_setting_revisions where effective_from <= coalesce($1::timestamptz, clock_timestamp()) order by setting_group, effective_from desc, seq desc`, [at ?? null]);
  for (const row of r.rows) out[row.setting_group] = { ...out[row.setting_group], ...row.values };
  out.pod_invoicing.default_pod_days ??= DEFAULTS.pod_invoicing.default_pod_days; // a saved blank still means the standard 7 days
  return out;
}

export async function settingsHistory(db: Db) {
  return (await db.query('select r.setting_group, r.seq, r.effective_from, r.values, r.reason, r.created_at, e.full_name who from workflow_setting_revisions r left join employees e on e.id = r.changed_by order by r.setting_group, r.seq desc')).rows;
}

export type ContractType = 'cement' | 'non_cement' | 'fixed' | 'ad_hoc';
/** Fixed = a fixed-vehicle or monthly-rental LR; cement / non-cement from the trip or rate category; otherwise ad hoc. (Mapping is a local assumption until the owner confirms.) */
export function contractTypeOf(p: { category?: 'cement' | 'non_cement' | null; fixedVehicle?: boolean; businessModel?: string | null }): ContractType {
  if (p.fixedVehicle || p.businessModel === 'monthly_rental') return 'fixed';
  return p.category ?? 'ad_hoc';
}
export function resolveAdvancePercent(p: { rateOverride?: string | null; clientDefault?: string | null; category?: 'cement' | 'non_cement' | null; contractType?: ContractType | null; settings: EffectiveSettings }): { pct: string | null; source: 'rate_override' | 'client_default' | 'category_default' | 'none' } {
  if (p.rateOverride != null) return { pct: String(p.rateOverride), source: 'rate_override' };
  if (p.clientDefault != null) return { pct: String(p.clientDefault), source: 'client_default' };
  const t = p.contractType ?? p.category; const a = p.settings.advance_policy;
  if (t) return { pct: { cement: a.cement_pct, non_cement: a.non_cement_pct, fixed: a.fixed_pct, ad_hoc: a.adhoc_pct }[t], source: 'category_default' };
  return { pct: null, source: 'none' };
}
