'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { COOKIE, acceptToken, cookieValue, endSession, requestSignIn, verifyCode } from '@/lib/auth';
import { getNeonAuth, isNeonAuthEnabled } from '@/lib/neon-auth';
import { setReportingManager } from '@/lib/trips';
import { appBaseUrl, mailConfig, mailMode, sendCode, sendLink } from '@/lib/mailer';
import { passwordSignInOn } from '@/lib/signin-methods';
import { run, toState, type FormState } from '@/lib/server';
import { MASTERS, masterDef } from '@/lib/masters/registry';
import { titledColumns } from '@/lib/imports';
import { formToRaw } from '@/lib/form';
import { createRecord, deleteRecord, loadStandardList, setArchived, updateRecord } from '@/lib/masters/service';
import { saveBank, setKyc, setPlacement } from '@/lib/masters/vendor';
import { approveRate } from '@/lib/rates';
import { addChargePolicy, addPumpDiscount } from '@/lib/dated';
import { CHARGES } from '@/lib/masters/registry';
import { markRead } from '@/lib/notify';
import { requestHelp, setCredential, signInWithPassword } from '@/lib/credentials';
import { createEmployee, inviteEmployee, updateEmployee, deleteEmployee } from '@/lib/employees';
import { saveSettings, type SettingGroup } from '@/lib/workflow';
import { reviewDiesel, submitDiesel } from '@/lib/fuel';
import { allocateWork, decideEdit, requestEdit } from '@/lib/work';
import { commitAny, previewAny } from '@/lib/history-import';

async function origin() { const h = await headers(); return `${h.get('x-forwarded-proto') ?? 'http'}://${h.get('host')}`; }

export async function signIn(_p: FormState, fd: FormData): Promise<FormState> {
  const mailReady = (() => { try { return !!mailConfig() || mailMode() === 'test'; } catch { return false; } })();
  // A dead end that looks like success is the worst failure: say plainly when this server cannot send a code at all (true for every address, so it reveals nothing about accounts).
  if (!mailReady && process.env.SHOW_DEV_LINKS !== 'true') return { ok: false, message: 'This server is not set up to send email, so a code cannot be sent. Ask an Administrator.' };
  const email = String(fd.get('email') ?? '').trim().toLowerCase(); const r = await requestSignIn(email);
  if (r.code) await sendCode(email, r.code);
  // Same reply whether or not a code was sent. Staging has no SMTP: the code is shown only when SHOW_DEV_LINKS=true and one was issued.
  return { ok: true, message: 'If this email belongs to an active employee, a 6-digit code has been sent. It lasts 15 minutes.', devLink: r.code && process.env.SHOW_DEV_LINKS === 'true' ? r.code : undefined };
}
export async function verifySignIn(_p: FormState, fd: FormData): Promise<FormState> {
  const s = await verifyCode(String(fd.get('email') ?? ''), String(fd.get('code') ?? ''));
  if (!s) return { ok: false, message: 'That code is wrong, expired or already used. Check the latest email, or ask for a new code.' };
  (await cookies()).set(COOKIE, cookieValue(s.sessionId), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 12 * 3600 });
  redirect('/');
}
export async function passwordSignIn(_p: FormState, fd: FormData): Promise<FormState> {
  if (!passwordSignInOn()) return { ok: false, message: 'Password sign-in is not switched on. Sign in with an emailed code.' };
  const s = await signInWithPassword(String(fd.get('username') ?? ''), String(fd.get('password') ?? ''));
  if (!s) return { ok: false, message: 'The username or password is wrong, or sign-in is paused for a few minutes after too many tries. Use "I cannot sign in" to ask an Administrator.' };
  (await cookies()).set(COOKIE, cookieValue(s.sessionId), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 12 * 3600 });
  redirect('/');
}
export async function helpRequestAction(_p: FormState, fd: FormData): Promise<FormState> {
  await requestHelp(String(fd.get('who') ?? ''), String(fd.get('note') ?? ''));
  return { ok: true, message: 'If that name or email belongs to an active person, the Administrators have been told and will contact you.' };
}
export async function credentialAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    const r = await run((db, a) => setCredential(db, a, id, { username: String(fd.get('username') ?? '') || undefined, resetPassword: fd.get('reset') === '1' }));
    revalidatePath(`/admin/access/${id}`);
    return { ok: true, message: r.tempPassword ? `Username ${r.username}. Temporary password, shown once: ${r.tempPassword}. Give it to the person directly. They are signed out everywhere.` : `Username is now ${r.username}. They are signed out everywhere.` };
  } catch (e) { return toState(e); }
}
export async function acceptLink(fd: FormData) {
  const s = await acceptToken(String(fd.get('token') ?? ''));
  if (!s) redirect('/sign-in?invalid=1');
  (await cookies()).set(COOKIE, cookieValue(s.sessionId), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 12 * 3600 });
  redirect('/');
}
export async function signOut() {
  const jar = await cookies();
  await endSession(jar.get(COOKIE)?.value); jar.delete(COOKIE);
  if (isNeonAuthEnabled()) { try { await getNeonAuth().signOut(); } catch { /* ignore */ } }
  redirect('/sign-in');
}

export async function saveMaster(entity: string, id: string | null, _p: FormState, fd: FormData): Promise<FormState> {
  const def = masterDef(entity);
  const requestId = String(fd.get('request_id') ?? '') || undefined;
  let target: string;
  try {
    const row = await run(async (db, actor) => {
      const raw = formToRaw(def, fd);
      if (id) return updateRecord(db, actor, entity, id, raw, { expectedRevision: Number(fd.get('expected_revision')) || undefined, reason: String(fd.get('reason') ?? '') || undefined, requestId });
      return createRecord(db, actor, entity, raw, { requestId, supersedes: String(fd.get('supersedes') ?? '') || undefined });
    });
    revalidatePath(`/masters/${entity}`);
    target = entity === 'client' && fd.get('then') === 'rates' ? `/clients/${row.id}/rates?new=1` : `/masters/${entity}/${row.id}?saved=1`;
  } catch (e) { return toState(e, formToRaw(def, fd)); } // echo input so a validation error never wipes what the user typed
  redirect(target);
}

export async function loadStandardAction(entity: string, _fd: FormData) {
  const r = await run((db, a) => loadStandardList(db, a, entity));
  revalidatePath(`/masters/${entity}`);
  redirect(`/masters/${entity}?loaded=${r.added}&already=${r.skipped}`);
}

export async function archiveAction(entity: string, id: string, archive: boolean, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => setArchived(db, a, entity, id, archive, String(fd.get('reason') ?? ''))); revalidatePath(`/masters/${entity}`); return { ok: true, message: archive ? 'Blocked' : 'Unblocked' }; }
  catch (e) { return toState(e); }
}
export async function placementAction(vendorId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => setPlacement(db, a, vendorId, String(fd.get('status')) as any, String(fd.get('reason') ?? ''))); revalidatePath(`/masters/vendor/${vendorId}`); return { ok: true, message: 'Placement updated' }; }
  catch (e) { return toState(e); }
}
export async function kycAction(vendorId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => setKyc(db, a, vendorId, String(fd.get('status')) as any, String(fd.get('reason') ?? ''))); revalidatePath(`/masters/vendor/${vendorId}`); return { ok: true, message: 'KYC updated' }; }
  catch (e) { return toState(e); }
}
export async function pumpDiscountAction(pumpId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => addPumpDiscount(db, a, pumpId, { effective_from: String(fd.get('effective_from') ?? ''), discount: String(fd.get('discount') ?? ''), reason: String(fd.get('reason') ?? '') })); revalidatePath(`/masters/petrol_pump/${pumpId}`); return { ok: true, message: 'Dated discount added' }; }
  catch (e) { return toState(e); }
}
export async function chargePolicyAction(clientId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    const rules: Record<string, string> = {}; for (const c of CHARGES) rules[c.key] = String(fd.get(`charge_${c.key}`) ?? 'no');
    await run((db, a) => addChargePolicy(db, a, clientId, { effective_from: String(fd.get('effective_from') ?? ''), charge_rules: rules, reason: String(fd.get('reason') ?? '') }));
    revalidatePath(`/masters/client/${clientId}`); return { ok: true, message: 'Dated charge policy added' };
  } catch (e) { return toState(e); }
}
export async function rateApprovalAction(id: string, decision: 'approved' | 'rejected', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => approveRate(db, a, id, decision, String(fd.get('reason') ?? ''))); revalidatePath(`/masters/rate_line/${id}`); return { ok: true, message: decision === 'approved' ? 'Rate approved' : 'Rate rejected' }; }
  catch (e) { return toState(e); }
}
export async function bankAction(vendorId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run((db, a) => saveBank(db, a, { vendor_id: vendorId, account_holder: fd.get('account_holder'), account_number: fd.get('account_number'), ifsc: fd.get('ifsc'), bank_name: fd.get('bank_name'), account_type: fd.get('account_type') },
      { expectedRevision: Number(fd.get('expected_revision')) || undefined, requestId: String(fd.get('request_id') ?? '') || undefined }));
    revalidatePath(`/masters/vendor/${vendorId}`); return { ok: true, message: 'Bank details saved' };
  } catch (e) { return toState(e); }
}

export async function saveEmployee(id: string | null, _p: FormState, fd: FormData): Promise<FormState> {
  const g = (k: string) => String(fd.get(k) ?? '');
  const input = { code: g('code'), work_email: g('work_email'), full_name: g('full_name'), mobile: g('mobile'), department: g('department'), designation: g('designation'), role: g('role'), status: g('status') || 'active',
    effective_from: g('effective_from') || undefined, assigned_client_ids: fd.getAll('assigned_client_ids').map(String), manager_scope_type: g('manager_scope_type'), manager_scope_value: g('manager_scope_value'),
    finance_direct_limit: g('finance_direct_limit'), reason: g('reason') || undefined };
  let target: string;
  try {
    const out = await run(async (db, a) => id ? updateEmployee(db, a, id, input, { accessChange: true }).then(() => ({ id })) : createEmployee(db, a, input).then(async (o) => { const m = g('reporting_manager_id'); if (m) await setReportingManager(db, a, o.id, m, true); return o; }));
    target = `/admin/access/${out.id}?saved=1`;
  } catch (e) { return toState(e, Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]))); }
  revalidatePath('/admin/access'); redirect(target);
}
/** One-click on/off for a person's access. Switching off ends their open sessions at once. */
export async function setAccessAction(id: string, active: boolean, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => updateEmployee(db, a, id, { status: active ? 'active' : 'inactive', reason: String(fd.get('reason') ?? '') || (active ? 'Switched on' : 'Switched off') }, { accessChange: true })); revalidatePath('/admin/access'); revalidatePath(`/admin/access/${id}`); return { ok: true, message: active ? 'Access switched on' : 'Access switched off; any open sessions have ended' }; }
  catch (e) { return toState(e); }
}
export async function inviteAction(id: string, _p: FormState): Promise<FormState> {
  try { const r = await run((db, a) => inviteEmployee(db, a, id)); const sent = await sendLink(r.email, 'invite', `${appBaseUrl(await origin())}/auth/accept?token=${r.token}`); return { ok: true, message: sent ? `Invite emailed to ${r.email}` : `Invite issued for ${r.email}${process.env.SMTP_HOST ? ' (the email could not be sent; check the SMTP settings)' : ''}`, devLink: process.env.SHOW_DEV_LINKS === 'true' ? `${await origin()}/auth/accept?token=${r.token}` : undefined }; }
  catch (e) { return toState(e); }
}

export async function settingsAction(group: SettingGroup, _p: FormState, fd: FormData): Promise<FormState> {
  const raw = Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]));
  try { await run((db, a) => saveSettings(db, a, group, raw, { effectiveFromIst: raw.effective_from || undefined, reason: raw.reason || undefined })); revalidatePath('/admin/settings'); return { ok: true, message: 'Saved' }; }
  catch (e) { return toState(e); }
}
export async function dieselSubmit(_p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => submitDiesel(db, a, { rate_date: String(fd.get('rate_date')), location: String(fd.get('location')), state: String(fd.get('state')), rate: String(fd.get('rate')) })); revalidatePath('/fuel'); return { ok: true, message: 'Submitted for Finance review' }; }
  catch (e) { return toState(e); }
}
export async function dieselReview(id: string, decision: 'approved' | 'rejected', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => reviewDiesel(db, a, id, decision, String(fd.get('reason') ?? ''))); revalidatePath('/fuel'); return { ok: true, message: decision === 'approved' ? 'Approved' : 'Rejected' }; }
  catch (e) { return toState(e); }
}
export async function allocateAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => allocateWork(db, a, { itemType: String(fd.get('item_type')), subjectType: String(fd.get('subject_type')), subjectId: String(fd.get('subject_id')), assigneeId: String(fd.get('assignee_id')), approverId: String(fd.get('approver_id')) })); revalidatePath('/admin/work-allocation'); return { ok: true, message: 'Allocated' }; }
  catch (e) { return toState(e); }
}
export async function editRequestAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => requestEdit(db, a, { targetType: String(fd.get('target_type')), targetId: String(fd.get('target_id')), reason: String(fd.get('reason')) })); revalidatePath('/admin/work-allocation'); return { ok: true, message: 'Edit request recorded' }; }
  catch (e) { return toState(e); }
}
export async function editDecideAction(id: string, decision: 'approved' | 'rejected', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => decideEdit(db, a, id, decision, String(fd.get('reason') ?? ''))); revalidatePath('/admin/work-allocation'); return { ok: true, message: decision === 'approved' ? 'Approved (one use, valid until the end of today IST)' : 'Rejected' }; }
  catch (e) { return toState(e); }
}
/** "credit_days: Required" -> "Credit days: Required", matching the titles in the Excel template. */
function friendly(master: string, message: string) {
  const def = MASTERS[master]; if (!def) return message;
  return message.replace(/^(\w+):/, (all, key) => { const c = titledColumns(def).find((x) => x.header === key); return c ? `${c.title}:` : all; });
}
export async function importPreview(_p: FormState, fd: FormData): Promise<FormState> {
  const file = fd.get('file');
  if (!(file instanceof File) || file.size === 0) return { ok: false, errors: { file: 'Choose a file' } };
  try {
    const r = await run(async (db, a) => previewAny(db, a, { master: String(fd.get('master')), filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) }));
    revalidatePath('/imports');
    const n = (a: string) => r.rows.filter((x) => x.action === a).length;
    const counts = { create: n('create'), update: n('update'), unchanged: n('unchanged'), blocked: r.errors };
    const dup = r.rows.filter((x) => !x.ok && x.errors.some((m) => /already exists/i.test(m))).length;
    return { ok: true, message: `${r.replayed ? 'This exact file was already uploaded. ' : ''}${r.total} rows: ${n('create')} new, ${n('update')} update, ${n('unchanged')} unchanged, ${dup} duplicate of existing, ${r.errors - dup} blocked.${r.errors > 0 ? ' Problem rows are listed below with the column and reason.' : ''}`, batchId: r.batchId, master: r.master, counts, done: r.status === 'committed', requiresApproval: r.requiresApproval && r.status !== 'committed', problems: r.rows.filter((x) => !x.ok).map((x) => `Row ${x.rowNo}: ${x.errors.map((m) => friendly(r.master, m)).join('; ')}`) };
  } catch (e) { return toState(e); }
}
export async function importCommit(batchId: string, _p: FormState, fd?: FormData): Promise<FormState> {
  try { const r = await run((db, a) => commitAny(db, a, batchId, { skipBad: fd?.get('skip') === '1' })); revalidatePath('/imports'); return { ok: true, message: r.replayed ? 'Already committed — nothing changed' : `Imported ${r.rows.filter((x) => x.action === 'create').length} new and ${r.rows.filter((x) => x.action === 'update').length} updated rows` }; }
  catch (e) { return toState(e); }
}

export async function markReadAction(fd: FormData) {
  await run((db, a) => markRead(db, a.employeeId, String(fd.get('id') ?? '') || undefined)); revalidatePath('/notifications');
}

export async function deleteRecordAction(entity: string, id: string, _p: FormState): Promise<FormState> {
  try { await run((db, a) => deleteRecord(db, a, entity, id)); revalidatePath(`/masters/${entity}`); }
  catch (e) { return toState(e); }
  redirect(`/masters/${entity}`);
}
export async function deleteEmployeeAction(id: string, _p: FormState): Promise<FormState> {
  try { await run((db, a) => deleteEmployee(db, a, id)); revalidatePath('/admin/access'); }
  catch (e) { return toState(e); }
  redirect('/admin/access');
}
