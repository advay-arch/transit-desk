// Plain-language names for every setting, used for the "Now" summaries and the change log.
import { DEFAULTS } from './workflow';

type Kind = 'pct' | 'inr' | 'days' | 'text' | 'num' | 'choice' | 'types';
export interface Meta { label: string; kind: Kind; choices?: Record<string, string> }
export const TABS = [['trips', 'LR numbers'], ['advances', 'Advances and margin'], ['billing', 'Billing'], ['history', 'Change log']] as const;

export const SETTINGS: Record<string, Record<string, Meta>> = {
  lr_numbering: {
    lr_prefix: { label: 'Prefix', kind: 'text' },
    sequence_mode: { label: 'Numbering restarts', kind: 'choice', choices: { fy: 'every financial year', calendar_year: 'every calendar year', continuous: 'never' } },
    digits: { label: 'Digits', kind: 'num' }, start_seq: { label: 'First number', kind: 'num' },
  },
  advance_policy: {
    cement_pct: { label: 'Advance, cement', kind: 'pct' }, non_cement_pct: { label: 'Advance, non-cement', kind: 'pct' },
    fixed_pct: { label: 'Advance, fixed vehicles', kind: 'pct' }, adhoc_pct: { label: 'Advance, ad hoc', kind: 'pct' },
    trip_limit: { label: 'Per-trip approval limit', kind: 'inr' },
    diesel_types: { label: 'Business type rule (diesel)', kind: 'types' },
    pump_rate_gate: { label: 'Diesel rule', kind: 'choice', choices: { all: "trips wait until today's rates are approved", off: 'none' } },
    // the cost limits are gone (one 100% rule instead); their labels stay for the change history
    cap_cement: { label: 'Vendor cost limit, cement', kind: 'pct' }, cap_non_cement: { label: 'Vendor cost limit, non-cement', kind: 'pct' }, cap_ad_hoc: { label: 'Vendor cost limit, ad hoc', kind: 'pct' },
    min_margin_fixed_pct: { label: 'Minimum margin, fixed vehicles', kind: 'pct' },
    vendor_gst_pct: { label: 'Vendor GST', kind: 'pct' }, settlement_due_days: { label: 'Settlement due after approval', kind: 'days' },
  },
  pod_invoicing: { default_pod_days: { label: 'Default POD days', kind: 'days' }, default_client_gst_pct: { label: 'Default client invoice GST', kind: 'pct' } },
  billing: {
    invoice_prefix: { label: 'Invoice prefix', kind: 'text' }, invoice_start: { label: 'First invoice number', kind: 'num' },
    credit_prefix: { label: 'Credit-note prefix', kind: 'text' }, debit_prefix: { label: 'Debit-note prefix', kind: 'text' }, note_start: { label: 'First note number', kind: 'num' },
  },
  letterhead: { company_name: { label: 'Company name', kind: 'text' }, address: { label: 'Address', kind: 'text' }, phone: { label: 'Mobile', kind: 'text' }, email: { label: 'E-mail', kind: 'text' }, gstin: { label: 'Our GSTIN', kind: 'text' }, pan: { label: 'PAN', kind: 'text' }, sac: { label: 'SAC', kind: 'text' }, bank_account_name: { label: 'Bank account name', kind: 'text' }, bank_name: { label: 'Bank', kind: 'text' }, bank_account_no: { label: 'Bank account number', kind: 'text' }, bank_ifsc: { label: 'IFSC', kind: 'text' }, bank_branch: { label: 'Branch', kind: 'text' }, terms: { label: 'Invoice terms', kind: 'text' } },
  p3_policy: { mixed_invoice_receipts: { label: 'One receipt across several invoices', kind: 'choice', choices: { yes: 'enabled', no: 'not enabled' } } },
};
export const GROUP_LABEL: Record<string, string> = { lr_numbering: 'LR numbers', advance_policy: 'Advances and margin', pod_invoicing: 'POD and invoices', billing: 'Invoice and note numbers', letterhead: 'Company details on bills', p3_policy: 'Options awaiting owner approval' };

export function show(m: Meta, v: unknown): string {
  if (m.kind === 'types') return Array.isArray(v) ? v.join(', ') || 'no business type' : 'cement types';
  if (v === null || v === undefined || v === '') return m.kind === 'pct' || m.kind === 'inr' ? 'off / not set' : 'not set';
  const s = String(v);
  if (m.kind === 'pct') return `${s}%`;
  if (m.kind === 'inr') return `₹${s}`;
  if (m.kind === 'days') return `${s} day${s === '1' ? '' : 's'}`;
  if (m.kind === 'choice') return m.choices?.[s] ?? s;
  return s;
}
export const summary = (group: string, vals: Record<string, unknown>) => Object.entries(SETTINGS[group]).map(([k, m]) => `${m.label}: ${show(m, vals[k])}`);

export type Rev = { setting_group: string; seq: number; effective_from: Date | string; values: Record<string, unknown>; reason: string | null; who: string | null };
/** What each revision changed against the one before it (the first against the built-in default). */
export function changeLog(rows: Rev[]) {
  const by: Record<string, Rev[]> = {};
  for (const r of [...rows].sort((a, b) => a.seq - b.seq)) (by[r.setting_group] ??= []).push(r);
  const out = [];
  for (const [g, list] of Object.entries(by)) {
    let prev: Record<string, unknown> = { ...(DEFAULTS as Record<string, any>)[g] };
    for (const r of list) {
      const changes = Object.entries(SETTINGS[g] ?? {}).filter(([k]) => String(prev[k] ?? '') !== String(r.values[k] ?? '') && (k in r.values))
        .map(([k, m]) => `${m.label}: ${show(m, prev[k])} → ${show(m, r.values[k])}`);
      out.push({ ...r, changes });
      prev = { ...prev, ...r.values };
    }
  }
  return out.sort((a, b) => new Date(b.effective_from).getTime() - new Date(a.effective_from).getTime() || b.seq - a.seq);
}
