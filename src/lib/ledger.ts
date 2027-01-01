// Ledger facts for Phase 4. Entries are signed, linked to their source, and unique per source key, so nothing posts twice. Nothing is sent outside.
import type { Db } from './db';
import type { Actor } from './access';
import { conflict } from './errors';

export interface LedgerInput { party: 'client' | 'vendor'; partyId: string | null; type: 'credit_note' | 'debit_note' | 'vendor_charge' | 'vendor_recovery' | 'extra_payment' | 'vendor_settlement' | 'vendor_advance_applied' | 'vendor_tds' | 'vendor_onboarding_recovery' | 'vendor_gst' | 'vendor_payment' | 'vendor_refund' | 'balance_adjustment' | 'invoice' | 'receipt'; amount: bigint; key: string; invoiceId?: string | null; tripId?: string | null; adjustmentId?: string | null; noteId?: string | null; settlementId?: string | null }
export async function postLedger(db: Db, actor: Actor, l: LedgerInput) {
  if (!l.partyId) throw conflict('The LR has no vendor to post this to; resolve the vendor first');
  const r = await db.query(`insert into ledger_entries (org_id, party_type, party_id, entry_type, amount_paise, source_key, invoice_id, trip_id, adjustment_id, note_id, posted_by, settlement_id)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict (org_id, source_key) do nothing returning id`,
    [actor.orgId, l.party, l.partyId, l.type, l.amount, l.key, l.invoiceId ?? null, l.tripId ?? null, l.adjustmentId ?? null, l.noteId ?? null, actor.employeeId, l.settlementId ?? null]);
  return r.rowCount === 1;
}
export async function listLedger(db: Db, party: 'client' | 'vendor', partyId: string) {
  return (await db.query(`select entry_type, amount_paise::text amount, source_key, invoice_id, trip_id, adjustment_id, note_id, posted_at from ledger_entries where party_type=$1 and party_id=$2 order by posted_at, id`, [party, partyId])).rows;
}
