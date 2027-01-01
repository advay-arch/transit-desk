'use server';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { run, toState, type FormState } from '@/lib/server';
import { acknowledgeOverdueItem } from '@/lib/overdue';
import { proposeResolution, decideResolution, reverseResolution } from '@/lib/resolutions';
import { prepareArchive, verifyArchive, approveRemoval, cleanupDryRun, retrieveLr } from '@/lib/archive';
import { prepareSettlement, approveSettlement, cancelSettlement, recordBasePayment, reportPaymentReturn, decidePaymentReturn, postponeCarry, recordCarryCollected, decideCarryCollected, verifyVendorGst, recordGstPayment, placeHold, releaseHold, closeSettlementMonth, decideOnboardingAdvance, recordOnboardingAdvance } from '@/lib/settlements';

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const plain = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === 'string')) as Record<string, string>;
const ok = (message: string): FormState => { revalidatePath('/settlements'); return { ok: true, message }; };

export async function prepareAction(_p: FormState, fd: FormData): Promise<FormState> {
  let id: string;
  try { id = (await run((db, a) => prepareSettlement(db, a, { vendor_id: str(fd, 'vendor_id'), month: str(fd, 'month'), onboarding_recovery: str(fd, 'onboarding_recovery'), shortages: Object.fromEntries([...fd.keys()].filter((k) => k.startsWith('shortage.')).map((k) => [k.slice(9), str(fd, k)])) }))).id; } catch (e) { return toState(e, plain(fd)); }
  redirect(`/settlements/${id}`);
}
export async function settlementStep(id: string, step: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      if (step === 'approve') return approveSettlement(db, a, id, { beneficiary_id: str(fd, 'beneficiary_id') || undefined, reason: str(fd, 'reason') });
      if (step === 'cancel') return cancelSettlement(db, a, id, str(fd, 'reason'));
      if (step === 'pay_base') return recordBasePayment(db, a, id, { utr: str(fd, 'utr'), paidOn: str(fd, 'paid_on'), amount: str(fd, 'amount') });
      if (step === 'pay_gst') return recordGstPayment(db, a, id, { utr: str(fd, 'utr'), paidOn: str(fd, 'paid_on'), amount: str(fd, 'amount') });
      if (step === 'verify_gst') return verifyVendorGst(db, a, id, plain(fd));
      if (step === 'hold') return placeHold(db, a, id, str(fd, 'reason'));
      if (step === 'release') return releaseHold(db, a, id);
      throw new Error('Unknown step');
    });
    revalidatePath(`/settlements/${id}`); return ok('Saved');
  } catch (e) { return toState(e, plain(fd)); }
}
export async function paymentReturnStep(settlementId: string, paymentId: string, step: 'report' | 'approve' | 'reject', _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run((db, a) => step === 'report' ? reportPaymentReturn(db, a, paymentId, str(fd, 'reason')) : decidePaymentReturn(db, a, paymentId, step));
    revalidatePath(`/settlements/${settlementId}`); revalidatePath('/approvals'); revalidatePath('/bank');
    return ok(step === 'report' ? 'Reported. A different person confirms it' : step === 'approve' ? 'Return confirmed: pay it again with a new UTR' : 'Kept as paid');
  } catch (e) { return toState(e, plain(fd)); }
}
export async function postponeAction(tripId: string, kind: string, resume: boolean, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => postponeCarry(db, a, tripId, kind, resume ? null : str(fd, 'until'), str(fd, 'reason'))); return ok(resume ? 'It will be deducted from the next F&F' : 'Deduction postponed'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function paidBackAction(tripId: string, kind: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => recordCarryCollected(db, a, tripId, kind, { amount: str(fd, 'amount'), received_on: str(fd, 'received_on'), reference: str(fd, 'reference') })); revalidatePath('/settlements'); revalidatePath('/approvals'); return ok('Recorded. A different person confirms it'); }
  catch (e) { return toState(e, plain(fd)); }
}
export async function paidBackDecision(id: string, decision: 'approve' | 'reject', _p: FormState, _fd: FormData): Promise<FormState> {
  try { await run((db, a) => decideCarryCollected(db, a, id, decision)); revalidatePath('/settlements'); revalidatePath('/approvals'); return ok(decision === 'approve' ? 'Confirmed: it will not be deducted' : 'Turned down: it will be deducted from the next F&F'); } catch (e) { return toState(e); }
}
export async function closeMonthAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { const r = await run((db, a) => closeSettlementMonth(db, a, str(fd, 'month'))); return ok(`Month ${r.month} closed; ${r.moved} LR(s) moved to ${r.next}`); } catch (e) { return toState(e, plain(fd)); }
}
export async function onboardingAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => recordOnboardingAdvance(db, a, str(fd, 'vendor_id'), str(fd, 'amount'), str(fd, 'reference'))); return ok('Onboarding advance recorded'); } catch (e) { return toState(e, plain(fd)); }
}

export async function acknowledgeAction(type: 'invoice' | 'settlement', id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => acknowledgeOverdueItem(db, a, type, id, str(fd, 'note'))); revalidatePath('/overdue'); revalidatePath('/'); return { ok: true, message: 'Acknowledged: the item stays visible as overdue until it is resolved' }; } catch (e) { return toState(e, plain(fd)); }
}
export async function resolutionAction(step: string, id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      if (step === 'propose') return proposeResolution(db, a, id || str(fd, 'invoice_id'), { kind: str(fd, 'kind'), amount: str(fd, 'amount'), reason: str(fd, 'reason'), evidence_ref: str(fd, 'evidence_ref') });
      if (step === 'approve' || step === 'reject') return decideResolution(db, a, id, step, str(fd, 'reason'));
      if (step === 'reverse') return reverseResolution(db, a, id, str(fd, 'reason'));
      throw new Error('Unknown step');
    });
    revalidatePath('/overdue'); revalidatePath('/'); return { ok: true, message: 'Saved' };
  } catch (e) { return toState(e, plain(fd)); }
}
export async function archiveStep(id: string, step: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => {
      if (step === 'prepare') return prepareArchive(db, a, str(fd, 'fy'));
      if (step === 'verify') return verifyArchive(db, a, id, { backup_ref: str(fd, 'backup_ref'), backup_dir: str(fd, 'backup_dir'), backup_confirmed: fd.get('backup_confirmed') === 'on', note: str(fd, 'note') });
      if (step === 'approve') return approveRemoval(db, a, id, { note: str(fd, 'note'), confirm: str(fd, 'confirm') });
      if (step === 'dryrun') return cleanupDryRun(db, a, id);
      throw new Error('Unknown step');
    });
    revalidatePath('/archive'); return { ok: true, message: 'Saved' };
  } catch (e) { return toState(e, plain(fd)); }
}

/** Read-only retrieval of one LR from the archive or its backup copy. Shows what was found; scope rules live in retrieveLr. */
export async function archiveRetrieveAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    const which = str(fd, 'source') === 'backup' ? 'backup' : 'archive';
    const r = await run((db, a) => retrieveLr(db, a, id, str(fd, 'lr'), which));
    return { ok: true, message: `Found LR ${r.trip.lr_no} (FY ${r.archive.fy}) in the ${which} copy: ${r.proofs.length} proof file(s), POD ${r.pod ? 'on file' : 'not on file'}. Nothing was changed.` };
  } catch (e) { return toState(e, plain(fd)); }
}
export async function onboardingDecisionAction(id: string, decision: 'approve' | 'reject', _p: FormState, _fd: FormData): Promise<FormState> {
  try { await run((db, a) => decideOnboardingAdvance(db, a, id, decision)); revalidatePath('/settlements'); return ok('Saved'); }
  catch (e) { return toState(e); }
}
