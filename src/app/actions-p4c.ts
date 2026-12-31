'use server';
import { revalidatePath } from 'next/cache';
import { run, toState, type FormState } from '@/lib/server';
import { prepareBankBatch, approveBankBatch, cancelBankBatch } from '@/lib/bank';
import { generateTally, approveTally, cancelTally, recordTallyOutcome } from '@/lib/tally';

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '');
const plain = (fd: FormData) => Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === 'string')) as Record<string, string>;

export async function bankPrepareAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { const b = await run((db, a) => prepareBankBatch(db, a, fd.getAll('line').map(String))); revalidatePath('/bank'); return { ok: true, message: `Batch ${b.batch_no} prepared and frozen. A different Finance user must approve it. No payment was recorded.` }; } catch (e) { return toState(e, plain(fd)); }
}
export async function bankApproveAction(id: string, _p: FormState, _fd: FormData): Promise<FormState> {
  try { await run((db, a) => approveBankBatch(db, a, id)); revalidatePath('/bank'); revalidatePath(`/bank/${id}`); return { ok: true, message: 'Approved. The file is released on its first download.' }; } catch (e) { return toState(e, {}); }
}
export async function bankCancelAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => cancelBankBatch(db, a, id, str(fd, 'reason'))); revalidatePath('/bank'); revalidatePath(`/bank/${id}`); return { ok: true, message: 'Batch cancelled; its lines are free again' }; } catch (e) { return toState(e, plain(fd)); }
}
export async function tallyGenerateAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { const t = await run((db, a) => generateTally(db, a, str(fd, 'from'), str(fd, 'to'))); revalidatePath('/tally'); return { ok: true, message: `Export ${t.export_no} generated (synthetic file): ${t.voucher_count} voucher(s)` }; } catch (e) { return toState(e, plain(fd)); }
}
export async function tallyApproveAction(id: string, _p: FormState, _fd: FormData): Promise<FormState> {
  try { await run((db, a) => approveTally(db, a, id)); revalidatePath('/tally'); revalidatePath(`/tally/${id}`); return { ok: true, message: 'Approved: the file can be downloaded' }; } catch (e) { return toState(e, {}); }
}
export async function tallyCancelAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => cancelTally(db, a, id, str(fd, 'reason'))); revalidatePath('/tally'); revalidatePath(`/tally/${id}`); return { ok: true, message: 'Export cancelled; its entries can be exported again' }; } catch (e) { return toState(e, plain(fd)); }
}
export async function tallyOutcomeAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  // one line per voucher: "<voucher no>,accepted,<Tally id>" or "<voucher no>,rejected,<reason>"
  try {
    const results = str(fd, 'results').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const [voucher_no, outcome, ...rest] = l.split(','); const v = rest.join(',').trim(); return outcome?.trim() === 'accepted' ? { voucher_no: voucher_no.trim(), outcome: 'accepted' as const, tally_ref: v } : { voucher_no: voucher_no.trim(), outcome: 'rejected' as const, reason: v }; });
    await run((db, a) => recordTallyOutcome(db, a, id, { company: str(fd, 'company'), evidence_ref: str(fd, 'evidence_ref'), results }));
    revalidatePath(`/tally/${id}`); return { ok: true, message: 'Import result recorded' };
  } catch (e) { return toState(e, plain(fd)); }
}
