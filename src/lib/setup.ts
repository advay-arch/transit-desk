import type { Db } from './db';
import { effectiveSettings } from './workflow';

/** Settings that are blank by default and stop the trip-to-payment path later: named up front, each with where to fill it. */
export async function missingSetup(db: Db): Promise<{ label: string; stops: string; href: string }[]> {
  const s = await effectiveSettings(db);
  const out: { label: string; stops: string; href: string }[] = [];
  const need = (missing: unknown, label: string, stops: string, tab: string) => { if (missing) out.push({ label, stops, href: `/admin/settings?tab=${tab}` }); };
  need(!s.pod_invoicing.default_client_gst_pct, 'Default client invoice GST %', 'no invoice can be created', 'billing');
  need(!s.letterhead.bank_account_no || !s.letterhead.bank_ifsc, 'Company bank details', 'no General Mills invoice can be approved', 'billing');
  need(!s.letterhead.sac, 'SAC code', 'invoices print without it', 'billing');
  need(!s.billing.invoice_prefix, 'Invoice number prefix', 'no invoice can be approved', 'billing');
  need(!s.billing.credit_prefix || !s.billing.debit_prefix, 'Credit and debit note prefixes', 'no note can be approved', 'billing');
  need(!s.advance_policy.vendor_gst_pct, 'Vendor GST %', 'a vendor who issues GST bills cannot be settled', 'advances');
  return out;
}
