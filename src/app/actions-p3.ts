'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { run, toState, type FormState } from '@/lib/server';
import { recordDelivery, recordPod, reviewPod, requestCorrection, decideCorrection, POD_LABEL } from '@/lib/delivery';
import { saveAttachment } from '@/lib/files';
import { AppError, invalid } from '@/lib/errors';
import { clearDeliveryException, proposeAdjustment, reviewAdjustment, resubmitAdjustment, reconcileAdjustment, approveExtra, payExtra } from '@/lib/adjustments';
import { billEdits } from '@/lib/bill';
import { closeFinancialYear, createIncentiveInvoice, createInvoice, updateBill, fillGmiBlanks, approveInvoice, rejectInvoice, submitInvoice, recordClientDate, setBillingGstin, setClientGst } from '@/lib/invoices';
import { recordReceipt, requestReceiptReversal, decideReceiptReversal, proposeNote, reviewNote, postAdjustmentCredit, leaveUnbilled, addFollowUp } from '@/lib/collections';

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const plain = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === 'string')) as Record<string, string>;
const done = (paths: string[], message: string): FormState => { for (const p of paths) revalidatePath(p); return { ok: true, message }; };
const trip = (id: string) => [`/trips/${id}`, '/billing', '/approvals'];

export async function deliveryAction(tripId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => recordDelivery(db, a, tripId, { delivered_at: str(fd, 'delivered_at'), outcome: str(fd, 'outcome'), delivered_tonnes: str(fd, 'delivered_tonnes'), exception_kind: str(fd, 'exception_kind'), exception_note: str(fd, 'exception_note') })); return done(trip(tripId), 'Delivery recorded'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function podAction(tripId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    const pod = await run(async (db, a) => { // one step: a refused POD keeps no proof either
      const file = fd.get('proof');
      if (file instanceof File && file.size) {
        try { await saveAttachment(db, a, { ownerType: 'trip', ownerId: tripId, kind: 'pod', filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) }); }
        catch (e) { if (!(e instanceof AppError)) console.error('POD proof not stored', e); throw invalid({ proof: `POD proof: ${e instanceof AppError ? Object.values(e.fields)[0] ?? e.message : 'file storage is not working'}` }, 'The proof could not be saved, so nothing was saved.'); }
      }
      const has = !!(await db.query(`select 1 from attachments where owner_type='trip' and owner_id=$1 and kind='pod' limit 1`, [tripId])).rowCount;
      return recordPod(db, a, tripId, { reference: str(fd, 'reference'), received_date: str(fd, 'received_date'), soft_copy: has, physical_received_date: str(fd, 'physical_received_date'), follow_up_comment: str(fd, 'follow_up_comment'), next_action: str(fd, 'next_action'), next_action_date: str(fd, 'next_action_date'), ...(fd.has('exception_kind') ? { exception_kind: str(fd, 'exception_kind'), exception_note: str(fd, 'exception_note') } : {}) });
    });
    return done(trip(tripId), pod.status === 'submitted' ? 'POD saved. It now waits for “Accept POD”.'
      : `POD saved, but it is still ${POD_LABEL[pod.status]}: ${pod.mode === 'hard' ? 'this client needs the reference and the date the hard copy arrived' : 'this client needs the reference, the soft copy date and the proof file'}.`);
  } catch (e) { return toState(e, plain(fd)); }
}
export async function podReviewAction(tripId: string, decision: 'accept' | 'reject' | 'insufficient' | 'clear', _p: FormState, fd: FormData): Promise<FormState> {
  try {
    let credit = false;
    await run(async (db, a) => { if (decision === 'clear') credit = !!(await clearDeliveryException(db, a, tripId, str(fd, 'reason'), { deducting: str(fd, 'client_deducting'), amount: str(fd, 'client_amount') })); else await reviewPod(db, a, tripId, decision, str(fd, 'reason'), { acceptedDate: str(fd, 'accepted_date') || undefined }); });
    return done(trip(tripId), decision === 'accept' ? 'POD accepted' : credit ? 'Cleared. The client credit is with Finance to verify' : 'Saved');
  } catch (e) { return toState(e, plain(fd)); }
}
export async function correctionRequestAction(tripId: string, target: 'delivery' | 'pod', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => requestCorrection(db, a, tripId, target, target === 'delivery' ? { delivered_at: str(fd, 'delivered_at'), ...(fd.has('outcome') ? { outcome: str(fd, 'outcome'), delivered_tonnes: str(fd, 'delivered_tonnes'), exception_kind: str(fd, 'exception_kind'), exception_note: str(fd, 'exception_note') } : {}) } : {}, str(fd, 'reason'))); return done(trip(tripId), 'Correction requested; a different person decides'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function correctionDecideAction(tripId: string, id: string, decision: 'approve' | 'reject', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => decideCorrection(db, a, id, decision, str(fd, 'reason'))); return done(trip(tripId), 'Decision recorded'); }
  catch (e) { return toState(e, plain(fd)); }
}

export async function adjustmentProposeAction(tripId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run((db, a) => proposeAdjustment(db, a, tripId, { category: str(fd, 'category'), client_effect: str(fd, 'client_effect'), client_amount: str(fd, 'client_amount'), vendor_effect: str(fd, 'vendor_effect'), vendor_amount: str(fd, 'vendor_amount'), payer: str(fd, 'payer'), liable: str(fd, 'liable'), actual: str(fd, 'actual'), reason: str(fd, 'reason'), evidence_ref: str(fd, 'evidence_ref'), is_additional: fd.get('is_additional') === 'on', advance_linked: fd.get('advance_linked') === 'on', request_key: str(fd, 'request_key') || undefined }));
    return done(trip(tripId), 'Adjustment proposed for Finance review');
  } catch (e) { return toState(e, plain(fd)); }
}
export async function adjustmentStepAction(tripId: string, id: string, step: 'approve' | 'reject' | 'return' | 'reconcile' | 'credit' | 'unbilled' | 'admin' | 'pay', _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      if (step === 'reconcile') await reconcileAdjustment(db, a, id, str(fd, 'recovered'));
      else if (step === 'credit') await postAdjustmentCredit(db, a, id, { note_date: str(fd, 'note_date') });
      else if (step === 'unbilled') await leaveUnbilled(db, a, id, str(fd, 'reason'));
      else if (step === 'admin') await approveExtra(db, a, id, str(fd, 'reason'));
      else if (step === 'pay') await payExtra(db, a, id, { amount: str(fd, 'amount'), channel: str(fd, 'channel'), reference: str(fd, 'reference'), request_key: str(fd, 'request_key') });
      else await reviewAdjustment(db, a, id, step, str(fd, 'reason'), { basis: str(fd, 'basis'), ref: str(fd, 'ref') });
    });
    return done([...trip(tripId), '/invoices', '/collections'], 'Saved');
  } catch (e) { return toState(e, plain(fd)); }
}
export async function billingGstinAction(tripId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => setBillingGstin(db, a, tripId, str(fd, 'billing_gstin'), str(fd, 'reason'))); return done(trip(tripId), 'Billing GSTIN saved'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function clientGstAction(clientId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => setClientGst(db, a, clientId, str(fd, 'gst_pct'), str(fd, 'reason'))); return done([`/masters/client/${clientId}`], 'GST treatment saved'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function adjustmentReviseAction(tripId: string, id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => resubmitAdjustment(db, a, id, { category: str(fd, 'category'), client_effect: str(fd, 'client_effect'), client_amount: str(fd, 'client_amount'), vendor_effect: str(fd, 'vendor_effect'), vendor_amount: str(fd, 'vendor_amount'), payer: str(fd, 'payer'), liable: str(fd, 'liable'), actual: str(fd, 'actual'), reason: str(fd, 'reason'), evidence_ref: str(fd, 'evidence_ref'), is_additional: fd.get('is_additional') === 'on', advance_linked: fd.get('advance_linked') === 'on' })); return done(trip(tripId), 'Resubmitted'); }
  catch (e) { return toState(e, plain(fd)); }
}

export async function invoiceCreateAction(_p: FormState, fd: FormData): Promise<FormState> {
  let id: string;
  try {
    id = await run(async (db, a) => (await createInvoice(db, a, { client_id: str(fd, 'client_id'), invoice_date: str(fd, 'invoice_date'), trip_ids: fd.getAll('trip_ids').map(String), format: str(fd, 'format') })).id as string);
  } catch (e) { return toState(e, { ...plain(fd), trip_ids: fd.getAll('trip_ids').join(',') }); }
  revalidatePath('/invoices'); revalidatePath('/billing'); redirect(`/invoices/${id}`);
}
export async function incentiveInvoiceAction(clientId: string, month: string, _p: FormState, _fd: FormData): Promise<FormState> {
  let id: string;
  try { id = await run(async (db, a) => (await createIncentiveInvoice(db, a, clientId, month)).id as string); }
  catch (e) { return toState(e, {}); }
  revalidatePath('/invoices'); redirect(`/invoices/${id}`);
}
export async function invoiceBillAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  const edits = billEdits(fd);
  try { await run((db, a) => updateBill(db, a, id, edits)); return done([`/invoices/${id}`, '/invoices', '/billing', '/approvals'], 'Bill saved'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function invoiceFillAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => fillGmiBlanks(db, a, id, Object.fromEntries([...fd].map(([k, v]) => [k, String(v)])))); return done([`/invoices/${id}`, `/invoices/${id}/print`, '/invoices', '/approvals'], 'Details saved'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function invoiceStepAction(id: string, step: 'approve' | 'reject', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => step === 'approve' ? approveInvoice(db, a, id) : rejectInvoice(db, a, id, str(fd, 'reason'))); return done([`/invoices/${id}`, '/invoices', '/billing', '/approvals'], step === 'approve' ? 'Invoice approved' : 'Invoice rejected; its LRs are free again'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function invoiceSubmitAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => submitInvoice(db, a, id, { submitted_on: str(fd, 'submitted_on'), channel: str(fd, 'channel'), reference: str(fd, 'reference'), reason: str(fd, 'reason') })); return done([`/invoices/${id}`, '/billing', '/approvals'], 'Submission recorded'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function clientDateAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => recordClientDate(db, a, id, str(fd, 'client_recorded_on'), str(fd, 'reason'))); return done([`/invoices/${id}`, '/billing', '/approvals', '/collections'], 'Client-recorded date saved; the due date is now set'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function noteProposeAction(invoiceId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => proposeNote(db, a, { kind: str(fd, 'kind'), invoice_id: invoiceId, amount: str(fd, 'amount'), note_date: str(fd, 'note_date'), reason: str(fd, 'reason'), adjustment_id: str(fd, 'adjustment_id') || undefined })); return done([`/invoices/${invoiceId}`, '/collections'], 'Note proposed; a different person decides'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function noteReviewAction(invoiceId: string, id: string, decision: 'approve' | 'reject', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => reviewNote(db, a, id, decision, str(fd, 'reason'))); return done([`/invoices/${invoiceId}`, '/collections', '/reports'], 'Decision recorded'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function invoiceFollowUpAction(invoiceId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => addFollowUp(db, a, invoiceId, { comment: str(fd, 'comment'), next_action: str(fd, 'next_action'), next_date: str(fd, 'next_date') })); return done([`/invoices/${invoiceId}`, '/billing'], 'Follow-up saved'); }
  catch (e) { return toState(e, plain(fd)); }
}
/** Receipt form: allocations are alloc.<invoiceId>.bank / .tds. The request key is generated with the form so a retry cannot double-record. */
export async function receiptAction(_p: FormState, fd: FormData): Promise<FormState> {
  const allocations: { invoice_id: string; bank: string; tds: string }[] = [];
  for (const [k, v] of fd.entries()) { const m = /^alloc\.([0-9a-f-]{36})\.bank$/.exec(k); if (m && typeof v === 'string') allocations.push({ invoice_id: m[1], bank: v, tds: str(fd, `alloc.${m[1]}.tds`) }); }
  try {
    const r = await run((db, a) => recordReceipt(db, a, { client_id: str(fd, 'client_id'), received_date: str(fd, 'received_date'), bank: str(fd, 'bank'), tds: str(fd, 'tds'), bank_ref: str(fd, 'bank_ref'), tds_ref: str(fd, 'tds_ref'), request_key: str(fd, 'request_key'), allocations: allocations.filter((x) => x.bank.trim() || x.tds.trim()) }));
    return done(['/collections', '/billing', '/reports', '/invoices'], r.replayed ? 'Already recorded: nothing changed' : 'Receipt recorded');
  } catch (e) { return toState(e, plain(fd)); }
}
export async function receiptReversalAction(id: string, step: 'request' | 'approve' | 'reject', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => step === 'request' ? requestReceiptReversal(db, a, id, str(fd, 'reason')) : decideReceiptReversal(db, a, id, step, str(fd, 'reason'))); return done(['/collections', '/billing', '/invoices'], 'Saved'); }
  catch (e) { return toState(e, plain(fd)); }
}

export async function closeFyAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { const fy = String(fd.get('fy') ?? ''); await run((db, a) => closeFinancialYear(db, a, fy, String(fd.get('note') ?? ''))); revalidatePath('/invoices'); return { ok: true, message: `Financial year ${fy} closed; the next invoice and note start the new series` }; } catch (e) { return toState(e); }
}
