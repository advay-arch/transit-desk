// The shared gates between the stages: one place decides, so manual entry, CSV and every later recheck give the same answer and the same words.
import type { Db } from './db';
import type { Row } from './trips';

const ADVANCE_WORDS: Record<string, string> = { draft: 'a draft', finance_review: 'with Finance', pending_manager: 'awaiting the Operations Manager', pending_admin: 'awaiting the Administrator', pending_finance: 'awaiting Finance final acceptance', approved: 'approved but not on a payment sheet', in_batch: 'on a payment sheet', verified: 'verified but not yet paid' };

/** Why the advance does not yet clear this LR for invoicing. null = cleared: fully paid, or Finance confirmed that no advance is needed. */
export async function advanceBlocker(db: Db, t: Row): Promise<string | null> {
  if (t.status === 'trip_submitted' && t.lr_no) return 'Trip Approval was reopened because the advance was returned; the trip must be re-confirmed first';
  const a = (await db.query('select status from advances where trip_id=$1', [t.id])).rows[0];
  if (a) return a.status === 'paid' ? null : a.status === 'returned' ? 'The advance was returned and has not been revised and paid' : `The advance is ${ADVANCE_WORDS[a.status] ?? a.status}; its payment is not fully recorded`;
  if (t.advance_zero_at) return null;
  return 'No advance has been recorded: request it and have Finance record the payment, or have Finance confirm that no advance is needed';
}

/** The POD must be of the type the client requires: a hard-copy client needs a recorded physical receipt, a soft-copy client a reference, date and uploaded proof. */
export function podTypeBlocker(pod: Row, clientMode: string | null): string | null {
  const need = clientMode === 'hard' ? 'hard' : 'soft';
  if (pod.mode !== need) return `The client requires a ${need}-copy POD, but this POD was accepted as ${pod.mode}-copy`;
  if (need === 'hard' && !pod.physical_received_date) return 'The client requires a hard-copy POD and no physical receipt is recorded';
  if (need === 'soft' && !pod.soft_copy) return 'The client requires a soft-copy POD and no uploaded proof is recorded';
  return null;
}

/** Why a vendor settlement cannot include this LR yet on the client side: an approved, numbered invoice that has posted to the client ledger. null = ready. */
export async function invoiceBlocker(db: Db, tripId: string): Promise<string | null> {
  const r = (await db.query(`select i.invoice_no, i.status, exists(select 1 from ledger_entries l where l.source_key = 'inv:' || i.id) posted from invoice_lrs il join invoices i on i.id = il.invoice_id where il.trip_id=$1 and il.active`, [tripId])).rows[0];
  if (!r) {
    const rejected = (await db.query(`select 1 from invoice_lrs il join invoices i on i.id = il.invoice_id where il.trip_id=$1 and i.status='rejected'`, [tripId])).rowCount;
    return rejected ? 'The last client invoice for this LR was rejected; it needs a new approved invoice' : 'The LR has no client invoice: it needs an approved, issued invoice';
  }
  if (r.status !== 'approved') return `Client invoice is ${r.status === 'pending_approval' ? 'a draft awaiting approval' : r.status}, not issued`;
  if (!r.posted) return `Client invoice ${r.invoice_no} is issued but not posted to the client ledger`;
  return null;
}
