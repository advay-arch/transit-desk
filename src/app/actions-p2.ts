'use server';
import { setPartialBill } from '@/lib/invoices';
import { requestLrCancel, decideLrCancel, setEwayValidity } from '@/lib/trips';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { run, toState, type FormState } from '@/lib/server';
import { setReportingManager, escalateReview, approveCapException, approveFixedAmount, createMissingTrip, reviewMissingTrip, reviewRequisition, reviewTrip, saveRequisition, submitRequisition, submitTrip, cancelDraft, recallTrip, tripDateRuleOn } from '@/lib/trips';
import { setAdvancePayee, linkExistingUtr, adminDecide, createBatch, financeDecide, managerDecide, recordPayment, returnPayment, decideReturn, reviewReimbursable, saveAdvance, submitAdvance, verifyBatch } from '@/lib/advances';
import { correctReading, recordReading } from '@/lib/readings';
import { closeTrip, confirmZeroAdvance } from '@/lib/trips';

import { istDate, tripDateProblem } from '@/lib/time';
import { invalid } from '@/lib/errors';
const str = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const file = async (fd: FormData, k: string) => { const f = fd.get(k); return f instanceof File && f.size > 0 ? { filename: f.name, bytes: Buffer.from(await f.arrayBuffer()) } : undefined; };
const plain = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === 'string')) as Record<string, string>;

/** FormData -> trip input. Goods lines are goods.N.field, client fields extra.key, charges charges.key. */
function tripInput(fd: FormData) {
  const goods = [0, 1, 2, 3, 4].map((i) => ({ description: str(fd, `goods.${i}.description`), packages: str(fd, `goods.${i}.packages`), gross_kg: str(fd, `goods.${i}.gross_kg`), net_kg: str(fd, `goods.${i}.net_kg`) }));
  const raw: Record<string, any> = { goods, extra: {}, charges: {} };
  for (const [k, v] of fd.entries()) {
    if (typeof v !== 'string') continue;
    if (k.startsWith('extra.')) raw.extra[k.slice(6)] = v; else if (k.startsWith('charges.')) raw.charges[k.slice(8)] = v; else if (!k.startsWith('goods.') && !k.startsWith('$')) raw[k] = v;
  }
  return raw;
}
export async function tripFormAction(_p: FormState, fd: FormData): Promise<FormState> {
  const intent = str(fd, '_intent'); const id = str(fd, '_id') || undefined;
  let tripId: string;
  try {
    tripId = await run(async (db, a) => {
      const raw = tripInput(fd);
      if (tripDateRuleOn()) {
        const old = id ? (await db.query('select trip_date::text d, missing_reason from trips where id=$1', [id])).rows[0] : null;
        const late = tripDateProblem(str(fd, 'trip_date'), istDate(new Date()), intent === 'missing' || !!old?.missing_reason, old?.d);
        if (late) throw invalid({ trip_date: late });
      }
      if (intent === 'missing') return (await createMissingTrip(db, a, raw, str(fd, 'missing_reason'))).id;
      const t = await saveRequisition(db, a, raw, { id });
      if (intent === 'submit') await submitRequisition(db, a, t.id, new Date(), str(fd, 'manager_id') || null);
      return t.id as string;
    });
  } catch (e) { return toState(e, plain(fd)); }
  revalidatePath('/trips'); redirect(`/trips/${tripId}`);
}

/** The cost boxes on a non-cement approval; absent on every other form. */
const costs = (fd: FormData) => fd.has('vendor_cost') ? { vendorCost: str(fd, 'vendor_cost'), dieselLitres: str(fd, 'diesel_litres'), pumpId: str(fd, 'pump_id'), noAdvance: fd.get('no_advance') === '1', charges: Object.fromEntries([...fd.entries()].filter(([k]) => k.startsWith('charges.')).map(([k, v]) => [k.slice(8), String(v)])) } : {};

export async function tripStep(id: string, step: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      const reason = str(fd, 'reason'); const quoteHash = str(fd, 'quote_hash') || null; const rateLineId = str(fd, 'rate_line_id') || null;
      switch (step) {
        case 'close_trip': return closeTrip(db, a, id);
        case 'zero_advance': return confirmZeroAdvance(db, a, id, reason);
        case 'submit_requisition': return submitRequisition(db, a, id, new Date(), str(fd, 'manager_id') || null, str(fd, 'vehicle_busy_reason'));
        case 'request_cancel': return requestLrCancel(db, a, id, reason);
        case 'cancel_approve': return decideLrCancel(db, a, id, 'approve');
        case 'cancel_reject': return decideLrCancel(db, a, id, 'reject', reason);
        case 'eway': return setEwayValidity(db, a, id, str(fd, 'eway_valid_date'));
        case 'partial_bill': return setPartialBill(db, a, id, str(fd, 'amount'), str(fd, 'note'));
        case 'escalate_review': return escalateReview(db, a, id, reason);
        case 'cap_exception': return approveCapException(db, a, id, reason);
        case 'fixed_amount': return approveFixedAmount(db, a, id, str(fd, 'amount'), str(fd, 'note'));
        case 'approve_requisition': return reviewRequisition(db, a, id, 'approve', reason, new Date(), costs(fd));
        case 'return_requisition': return reviewRequisition(db, a, id, 'return', reason);
        case 'submit_trip': return submitTrip(db, a, id);
        case 'approve_trip': return reviewTrip(db, a, id, 'approve', { quoteHash, rateLineId, costs: costs(fd) });
        case 'return_trip': return reviewTrip(db, a, id, 'return', { reason });
        case 'missing_approve': return reviewMissingTrip(db, a, id, 'approve', { quoteHash, rateLineId, costs: costs(fd) });
        case 'missing_return': return reviewMissingTrip(db, a, id, 'return', { reason });
        case 'cancel': return cancelDraft(db, a, id);
        case 'recall': return recallTrip(db, a, id, reason);
        default: throw new Error('Unknown step');
      }
    });
    revalidatePath(`/trips/${id}`); revalidatePath('/trips'); revalidatePath('/approvals');
    return { ok: true, message: 'Done' };
  } catch (e) { return toState(e, plain(fd)); }
}

export async function advanceSaveAction(tripId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      const pct = ['cash_trf', 'fastag', 'loading', 'unloading', 'bhatta', 'other'].filter((k) => str(fd, `pct_${k}`).trim());
      const advance = await saveAdvance(db, a, tripId, {
        basis: str(fd, 'basis') === 'actual' ? 'actual' : 'quote', basis_amount: str(fd, 'basis_amount'), basis_reason: str(fd, 'basis_reason'),
        cash_trf: str(fd, 'cash_trf'), fastag: str(fd, 'fastag'), loading: str(fd, 'loading'), unloading: str(fd, 'unloading'), bhatta: str(fd, 'bhatta'), other: str(fd, 'other'),
        split_pct: pct.length ? Object.fromEntries(pct.map((k) => [k, str(fd, `pct_${k}`)])) : undefined,
        diesel_litres: str(fd, 'diesel_litres'), pump_id: str(fd, 'pump_id'), reimbursable_toll: str(fd, 'reimbursable_toll'), reimbursable_unloading: str(fd, 'reimbursable_unloading'),
      });
      if (str(fd, '_intent') === 'submit') await submitAdvance(db, a, advance.id);
    });
    revalidatePath(`/trips/${tripId}`);
    return { ok: true, message: str(fd, '_intent') === 'submit' ? 'Advance submitted to Finance' : 'Advance saved' };
  } catch (e) { return toState(e, plain(fd)); }
}
export async function advanceStep(id: string, tripId: string, step: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      const reason = str(fd, 'reason');
      switch (step) {
        case 'submit': return submitAdvance(db, a, id);
        case 'finance_accept': return financeDecide(db, a, id, 'accept', reason);
        case 'finance_escalate': return financeDecide(db, a, id, 'escalate', reason);
        case 'finance_return': return financeDecide(db, a, id, 'return', reason);
        case 'manager_approve': return managerDecide(db, a, id, 'approve', reason);
        case 'manager_return': return managerDecide(db, a, id, 'return', reason);
        case 'admin_approve': return adminDecide(db, a, id, 'approve', reason);
        case 'admin_return': return adminDecide(db, a, id, 'return', reason);
        case 'set_payee': return setAdvancePayee(db, a, id, str(fd, 'payee_id'), reason);
        case 'link_utr': return linkExistingUtr(db, a, id, { utr: str(fd, 'utr'), paidOn: str(fd, 'paid_on'), amount: str(fd, 'amount') });
        default: throw new Error('Unknown step');
      }
    });
    revalidatePath(`/trips/${tripId}`); revalidatePath('/advances');
    return { ok: true, message: 'Done' };
  } catch (e) { return toState(e); }
}
export async function reimbursableAction(id: string, tripId: string, decision: 'accepted' | 'rejected', _p: FormState): Promise<FormState> {
  try { await run((db, a) => reviewReimbursable(db, a, id, decision)); revalidatePath(`/trips/${tripId}`); return { ok: true, message: 'Recorded' }; } catch (e) { return toState(e); }
}

export async function batchCreateAction(_p: FormState, fd: FormData): Promise<FormState> {
  let id: string;
  try { id = await run(async (db, a) => (await createBatch(db, a, { sheetDate: str(fd, 'sheet_date') || undefined, advanceIds: fd.getAll('advance').map(String) })).id); } catch (e) { return toState(e); }
  revalidatePath('/advances'); redirect(`/advances/${id}`);
}
export async function batchStep(id: string, step: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      if (step === 'verify') return verifyBatch(db, a, id, 'verify');
      if (step === 'return') return verifyBatch(db, a, id, 'return', str(fd, 'reason'));
      throw new Error('Unknown step');
    });
    revalidatePath(`/advances/${id}`); return { ok: true, message: 'Done' };
  } catch (e) { return toState(e); }
}
export async function paymentAction(batchId: string, vendorId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => recordPayment(db, a, batchId, { vendorId, utr: str(fd, 'utr'), paidOn: str(fd, 'paid_on'), amount: str(fd, 'amount'), shortTreatment: str(fd, 'short_treatment') })); revalidatePath(`/advances/${batchId}`); return { ok: true, message: 'Payment recorded (synthetic; no money moved)' }; } catch (e) { return toState(e, plain(fd)); }
}
export async function paymentReturnAction(batchId: string, paymentId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => returnPayment(db, a, paymentId, str(fd, 'reason'))); revalidatePath(`/advances/${batchId}`); return { ok: true, message: 'Return saved' }; } catch (e) { return toState(e); }
}

export async function readingAction(_p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => recordReading(db, a, { vehicleId: str(fd, 'vehicle_id'), date: str(fd, 'date'), openingKm: str(fd, 'opening_km'), closingKm: str(fd, 'closing_km'), openingProof: await file(fd, 'opening_proof'), closingProof: await file(fd, 'closing_proof') }));
    revalidatePath('/fleet/readings'); return { ok: true, message: 'Reading saved with both proofs' };
  } catch (e) { return toState(e, plain(fd)); }
}
export async function readingCorrectAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => correctReading(db, a, id, { openingKm: str(fd, 'opening_km'), closingKm: str(fd, 'closing_km'), reason: str(fd, 'reason'), openingProof: await file(fd, 'opening_proof'), closingProof: await file(fd, 'closing_proof') }));
    revalidatePath('/fleet/readings'); return { ok: true, message: 'Correction saved; the earlier reading is kept in history' };
  } catch (e) { return toState(e, plain(fd)); }
}

export async function reportingManagerAction(add: boolean, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => setReportingManager(db, a, str(fd, 'employee_id'), str(fd, 'manager_id'), add)); revalidatePath('/admin/access'); return { ok: true, message: add ? 'Reporting manager added' : 'Reporting manager removed' }; } catch (e) { return toState(e, plain(fd)); }
}

export async function returnDecisionAction(batchId: string, paymentId: string, decision: 'approve' | 'reject', _p: FormState, _fd: FormData): Promise<FormState> {
  try { await run((db, a) => decideReturn(db, a, paymentId, decision)); revalidatePath(`/advances/${batchId}`); return { ok: true, message: decision === 'approve' ? 'Return approved: record the payment again' : 'Kept as paid' }; } catch (e) { return toState(e); }
}
