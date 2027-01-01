// Read-only source facts for ledger entries, in plain language. A link is given only when the viewer holds the ability to open that record.
import type { Db } from './db';
import { formatInr } from './money';

export interface EntryDetail { facts: [string, string][]; href: string | null; linkLabel: string | null }

export async function ledgerEntryDetails(db: Db, entries: Record<string, any>[], can: (ability: string) => boolean): Promise<Map<string, EntryDetail>> {
  const out = new Map<string, EntryDetail>();
  for (const e of entries) {
    const f: [string, string][] = []; let href: string | null = null; let linkLabel: string | null = null;
    if (e.source_key.endsWith(':rev')) f.push(['Reversal', 'Reverses an earlier posting; the original stays on the ledger']);
    if (e.invoice_id) {
      const i = (await db.query('select invoice_no, invoice_date::text d, gross_paise::text g from invoices where id=$1', [e.invoice_id])).rows[0];
      if (i) { f.push(['Invoice', `${i.invoice_no} dated ${i.d}`]); if (e.entry_type === 'invoice') f.push(['Gross billed', formatInr(i.g)]); if (can('invoice.view')) { href = `/invoices/${e.invoice_id}`; linkLabel = `Open invoice ${i.invoice_no}`; } }
    }
    const m = /^rcpt:([0-9a-f-]{36})/.exec(e.source_key);
    if (m) {
      const r = (await db.query(`select r.bank_ref, r.tds_ref, r.received_date::text d, a.bank_paise::text bank, a.tds_paise::text tds from receipt_allocations a join receipts r on r.id=a.receipt_id where a.id=$1`, [m[1]])).rows[0];
      if (r) { f.push(['Received on', r.d], ['Bank part', formatInr(r.bank)], ['Bank reference', r.bank_ref ?? 'not recorded']); if (BigInt(r.tds) > 0n) f.push(['TDS part', formatInr(r.tds)], ['TDS certificate reference', r.tds_ref ?? 'missing']); }
    }
    if (e.settlement_id) {
      const s = (await db.query('select settlement_no, month from vendor_settlements where id=$1', [e.settlement_id])).rows[0];
      if (s) { f.push(['Settlement', `${s.settlement_no} for ${s.month}`]); if (can('settlement.view')) { href = `/settlements/${e.settlement_id}`; linkLabel = `Open settlement ${s.settlement_no}`; } }
    }
    if (e.entry_type === 'vendor_gst') f.push(['GST leg', 'Vendor GST on this settlement; paid separately after GSTR-2B verification']);
    const p = /^stlpay:([0-9a-f-]{36})/.exec(e.source_key);
    if (p) { const x = (await db.query('select leg, utr, paid_on::text d from settlement_payments where id=$1', [p[1]])).rows[0]; if (x && e.source_key.endsWith(':returned')) f.push(['Returned payment', 'The bank returned this payment, so it is payable again']);
      if (x) f.push(['Payment', `${x.leg === 'gst' ? 'GST leg' : 'Freight leg'} paid on ${x.d}`], ['UTR', x.utr]); }
    if (e.adjustment_id) { const a = (await db.query('select category from adjustments where id=$1', [e.adjustment_id])).rows[0]; if (a) f.push(['Adjustment', a.category]); }
    if (e.note_id) { const n = (await db.query('select note_no, kind, reason from notes where id=$1', [e.note_id])).rows[0]; if (n) f.push(['Note', `${n.kind} note ${n.note_no}: ${n.reason}`]); }
    if (e.entry_type === 'balance_adjustment') f.push(['Adjustment', e.source_key.startsWith('opening:') ? 'Opening balance brought in from the history import' : e.source_key.startsWith('res:') ? 'Balance difference resolved and approved by Finance' : 'Balance adjustment']);
    if (e.source_key.endsWith(':forf')) f.push(['Brought forward', 'Advance paid on LRs whose F&F was forfeited, taken from this settlement']);
    if (!f.length) f.push(['Source', e.source_key]);
    out.set(e.id, { facts: f, href, linkLabel });
  }
  return out;
}
