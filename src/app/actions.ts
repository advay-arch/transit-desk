'use server';
import type { Db } from '@/lib/db';
import type { Actor } from '@/lib/access';
import { AppError, invalid } from '@/lib/errors';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { COOKIE, cookieValue, endSession, requestSignIn, verifyCode } from '@/lib/auth';
import { getNeonAuth, isNeonAuthEnabled } from '@/lib/neon-auth';
import { setReportingManager } from '@/lib/trips';
import { mailConfig, mailMode, sendCode, showCodeOnScreen } from '@/lib/mailer';
import { run, toState, type FormState } from '@/lib/server';
import { MASTERS, masterDef, type MasterDef } from '@/lib/masters/registry';
import { saveAttachment } from '@/lib/files';
import { rejectImport, sameRate, titledColumns } from '@/lib/imports';
import { formToRaw } from '@/lib/form';
import { nextTabs } from '@/lib/record-tabs';
import { createRecord, defFor, deleteRecord, loadStandardList, setArchived, updateRecord } from '@/lib/masters/service';
import { saveBank, setKyc, setPlacement } from '@/lib/masters/vendor';
import { approveRate } from '@/lib/rates';
import { addPumpDiscount } from '@/lib/dated';
import { markRead } from '@/lib/notify';
import { requestHelp } from '@/lib/credentials';
import { cancelScheduledAccess, createEmployee, updateEmployee, deleteEmployee } from '@/lib/employees';
import { saveSettings, type SettingGroup } from '@/lib/workflow';
import { reviewDiesel, submitDiesel } from '@/lib/fuel';
import { correctTrip } from '@/lib/trips';
import { allocateWork, closeAllocation, decideEdit, requestEdit } from '@/lib/work';
import { commitAny, previewAny } from '@/lib/history-import';


export async function signIn(_p: FormState, fd: FormData): Promise<FormState> {
  const mailReady = (() => { try { return !!mailConfig() || mailMode() === 'test'; } catch { return false; } })();
  // A dead end that looks like success is the worst failure: say plainly when this server cannot send a code at all (true for every address, so it reveals nothing about accounts).
  if (!mailReady && !showCodeOnScreen()) return { ok: false, message: 'This server is not set up to send email, so a code cannot be sent. Ask an Administrator.' };
  const email = String(fd.get('email') ?? '').trim().toLowerCase(); const r = await requestSignIn(email);
  if (r.code) await sendCode(email, r.code);
  // Same reply whether or not a code was sent. Staging has no SMTP: the code is shown only when showCodeOnScreen() and one was issued.
  return { ok: true, message: 'If this email belongs to an active employee, a 6-digit code has been sent. It lasts 15 minutes.', devLink: showCodeOnScreen() ? r.code : undefined };
}
export async function verifySignIn(_p: FormState, fd: FormData): Promise<FormState> {
  const s = await verifyCode(String(fd.get('email') ?? ''), String(fd.get('code') ?? ''));
  if (!s) return { ok: false, message: 'That code is wrong, expired or already used. Check the latest email, or ask for a new code.' };
  (await cookies()).set(COOKIE, cookieValue(s.sessionId), { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 12 * 3600 });
  redirect('/');
}
export async function helpRequestAction(_p: FormState, fd: FormData): Promise<FormState> {
  await requestHelp(String(fd.get('who') ?? ''), String(fd.get('note') ?? ''));
  return { ok: true, message: 'If that name or email belongs to an active person, the Administrators have been told and will contact you.' };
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
    let next: string | undefined; // a new record leads to the next tab; a change or a revision stays on its record
    const row = await run(async (db, actor) => {
      if (!id && !fd.get('supersedes')) next = nextTabs(actor, entity)[0]?.href;
      const raw = formToRaw(defFor(actor, def, !id), fd); // the form this person was given: a locked box is not a change to blank
      const lanes = !id && entity === 'rate_line' ? lanesOf(fd) : [];
      if (lanes.length) return createLanes(db, actor, raw, lanes, fd, requestId, String(fd.get('supersedes') ?? '') || undefined);
      const row = id ? await updateRecord(db, actor, entity, id, raw, { expectedRevision: Number(fd.get('expected_revision')) || undefined, reason: String(fd.get('reason') ?? '') || undefined, requestId })
        : await createRecord(db, actor, entity, raw, { requestId, supersedes: String(fd.get('supersedes') ?? '') || undefined });
      if (!(row as { replayed?: boolean }).replayed) {
        if (entity === 'vendor' && !id) await saveNewVendorBank(db, actor, String(row.id), fd, requestId); // same transaction: a refused bank box saves nothing
        await saveFormFiles(db, actor, def, String(row.id), fd);
        await requireProofs(db, def, row);
        if (entity === 'business_type' && fd.has('sub_type')) await setSubType(db, actor, String(row.id), String(fd.get('sub_type') ?? '').trim(), requestId);
      }
      return row;
    });
    revalidatePath(`/masters/${entity}`);
    target = entity === 'business_sub_type' ? `/masters/business_type/${row.business_type_id}?saved=1` 
      : /^\/masters\/(vehicle|rate_line)\/new(\?[\w=&-]*)?$/.test(String(fd.get('back') ?? '')) ? String(fd.get('back')) // came here to add something missing from that form
        : entity === 'client' && fd.get('then') === 'rates' ? `/clients/${row.id}/rates?new=1`
        : next ? `${next}?from=${entity}&rec=${row.id}`
          : entity === 'rate_line' && (row as { rows?: number }).rows! > 1 ? `/masters/client/${row.client_id}?saved=1#rates` : `/masters/${entity}/${row.id}?saved=1`;
  } catch (e) { return toState(e, { ...formToRaw(def, fd), sub_type: String(fd.get('sub_type') ?? ''), ...(entity === 'rate_line' ? { lanes: lanesOf(fd) } : {}) }); } // echo input so a validation error never wipes what the user typed
  redirect(target);
}

/** A business type has one sub type, typed on its own form: add it, rename it, or block it when the box is emptied. */
async function setSubType(db: Db, actor: Actor, typeId: string, name: string, requestId?: string) {
  const have = (await db.query(`select id, name from business_sub_types where business_type_id=$1 and status='active' order by created_at limit 1`, [typeId])).rows[0];
  try {
    if (have && !name) await setArchived(db, actor, 'business_sub_type', have.id, true, 'Removed on the business type');
    else if (have && have.name !== name) await updateRecord(db, actor, 'business_sub_type', have.id, { business_type_id: typeId, name }, {});
    else if (!have && name) await createRecord(db, actor, 'business_sub_type', { business_type_id: typeId, name }, { requestId: requestId && `${requestId}-sub` });
  } catch (e) { if (!(e instanceof AppError)) throw e; throw invalid({ sub_type: Object.values(e.fields)[0] ?? e.message }, 'The sub type could not be saved, so nothing was saved.'); }
}

/** The Bank Details tab of a new vendor. Left empty, nothing is saved; partly filled, the whole save is refused. */
async function saveNewVendorBank(db: Db, actor: Actor, vendorId: string, fd: FormData, requestId?: string) {
  const g = (k: string) => String(fd.get(`bank.${k}`) ?? '').trim();
  if (!['account_holder', 'account_number', 'ifsc', 'bank_name'].some(g)) return;
  try {
    await saveBank(db, actor, { vendor_id: vendorId, account_holder: g('account_holder'), account_number: g('account_number'), ifsc: g('ifsc'), bank_name: g('bank_name'), account_type: g('account_type') }, { requestId: requestId && `${requestId}-bank` });
  } catch (e) {
    if (!(e instanceof AppError)) throw e;
    throw invalid(Object.fromEntries(Object.entries(e.fields ?? {}).map(([k, m]) => [`bank.${k}`, m])), 'Bank details were refused, so nothing was saved.');
  }
}

/** A validity date is only as good as its document, and a rate as its contract: the record is not saved until each has its copy. (Bulk imports carry no files.) */
async function requireProofs(db: Db, def: MasterDef, row: Record<string, any>) {
  const need = def.fields.filter((f) => f.attach && (f.attach.required || (f.type === 'date' && row[f.key])));
  if (!need.length) return;
  const have = new Set((await db.query('select kind from attachments where owner_type=$1 and owner_id=$2', [def.entity, row.id])).rows.map((r) => r.kind));
  const missing = need.filter((f) => !have.has(f.attach!.kind));
  if (missing.length) throw invalid(Object.fromEntries(missing.map((f) => [`file.${f.attach!.kind}`, `Attach the ${f.attach!.label.toLowerCase()}. It is needed to save`])), 'A document is missing. Nothing was saved.');
}

/** Documents chosen beside a field are saved with the record: a refused file saves neither. */
async function saveFormFiles(db: Db, actor: Actor, def: MasterDef, ownerId: string, fd: FormData) {
  const extra = def.entity === 'vendor' ? [{ kind: 'bank_proof', label: 'Bank proof' }] : [];
  for (const attach of [...def.fields.flatMap((f) => f.attach ?? []), ...extra]) {
    const file = fd.get(`file.${attach.kind}`);
    if (!(file instanceof File) || !file.size) continue;
    try { await saveAttachment(db, actor, { ownerType: def.entity, ownerId, kind: attach.kind, filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) }); }
    catch (e) {
      if (!(e instanceof AppError)) console.error('attachment not stored', e); // e.g. file storage not configured: say so instead of crashing the page
      const why = e instanceof AppError ? Object.values(e.fields)[0] ?? e.message : 'file storage is not working. Save without the file, and ask the administrator to check the storage settings';
      throw invalid({ [`file.${attach.kind}`]: `${attach.label}: ${why}` }, `${attach.label} could not be saved, so nothing was saved.`);
    }
  }
}

/** The repeated origin / destination / price rows of a new rate line, in screen order. */
function lanesOf(fd: FormData): Record<string, string>[] {
  const rows = new Map<string, Record<string, string>>();
  for (const [k, v] of fd.entries()) { const m = /^lane\.(\d+)\.(\w+)$/.exec(k); if (m) (rows.get(m[1]) ?? rows.set(m[1], {}).get(m[1])!)[m[2]] = String(v); }
  return [...rows.values()];
}

/** One rate line per row, inside one transaction: a bad row saves none of them and says which row it is. */
async function createLanes(db: Db, actor: Actor, raw: Record<string, any>, lanes: Record<string, string>[], fd: FormData, requestId?: string, supersedes?: string) {
  let first: Record<string, any> | undefined; const seen = new Set<string>();
  for (const [i, lane] of lanes.entries()) {
    const key = `${lane.origin_place_id}|${lane.destination_place_id}`;
    if (seen.has(key)) throw invalid({ [`lane.${i}.destination_place_id`]: 'Same origin and destination as an earlier row' }); seen.add(key);
    try {
      const row = await createRecord(db, actor, 'rate_line', { ...raw, ...lane, line_ref: raw.line_ref && lanes.length > 1 ? `${raw.line_ref}-${i + 1}` : raw.line_ref }, { requestId: requestId && `${requestId}-${i}`, supersedes });
      const clash = supersedes || row.replayed ? null : await sameRate(db, row.id);
      if (clash) throw invalid({ destination_place_id: clash }, clash);
      if (!row.replayed) { await saveFormFiles(db, actor, masterDef('rate_line'), row.id, fd); await requireProofs(db, masterDef('rate_line'), row); } // the contract covers every row
      first ??= row;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      throw new AppError(e.code, lanes.length > 1 ? `Row ${i + 1}: ${e.message}` : e.message, Object.fromEntries(Object.entries(e.fields).map(([k, m]) => [k in lane ? `lane.${i}.${k}` : k, m])));
    }
  }
  return { ...first!, rows: lanes.length } as Record<string, any>;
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
// Both redirect so the confirmation survives the form disappearing once the vendor leaves the queue.
export async function placementAction(vendorId: string, _p: FormState, fd: FormData): Promise<FormState> {
  const status = String(fd.get('status'));
  try { await run((db, a) => setPlacement(db, a, vendorId, status as any, String(fd.get('reason') ?? ''))); revalidatePath(`/masters/vendor/${vendorId}`); }
  catch (e) { return toState(e); }
  redirect(`/masters/vendor/${vendorId}?done=${status}#top`); // #top: show the confirmation even if the button was far down
}
export async function kycAction(vendorId: string, _p: FormState, fd: FormData): Promise<FormState> {
  const status = String(fd.get('status'));
  try { await run((db, a) => setKyc(db, a, vendorId, status as any, String(fd.get('reason') ?? ''))); revalidatePath(`/masters/vendor/${vendorId}`); }
  catch (e) { return toState(e); }
  redirect(`/masters/vendor/${vendorId}?done=kyc_${status}#top`);
}
export async function pumpDiscountAction(pumpId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => addPumpDiscount(db, a, pumpId, { effective_from: String(fd.get('effective_from') ?? ''), discount: String(fd.get('discount') ?? ''), reason: String(fd.get('reason') ?? '') })); revalidatePath(`/masters/petrol_pump/${pumpId}`); return { ok: true, message: 'Dated discount added' }; }
  catch (e) { return toState(e); }
}
export async function rateApprovalAction(id: string, decision: 'approved' | 'rejected', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => approveRate(db, a, id, decision, String(fd.get('reason') ?? ''))); revalidatePath(`/masters/rate_line/${id}`); return { ok: true, message: decision === 'approved' ? 'Rate approved' : 'Rate rejected' }; }
  catch (e) { return toState(e); }
}
export async function bankAction(vendorId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try {
    await run(async (db, a) => { // one step: a refused proof saves no bank details either
      await saveBank(db, a, { vendor_id: vendorId, account_holder: fd.get('account_holder'), account_number: fd.get('account_number'), ifsc: fd.get('ifsc'), bank_name: fd.get('bank_name'), account_type: fd.get('account_type') },
        { expectedRevision: Number(fd.get('expected_revision')) || undefined, requestId: String(fd.get('request_id') ?? '') || undefined });
      await saveFormFiles(db, a, MASTERS.vendor, vendorId, fd);
    });
    revalidatePath(`/masters/vendor/${vendorId}`); return { ok: true, message: 'Bank details saved' };
  } catch (e) { return toState(e); }
}

export async function saveEmployee(id: string | null, _p: FormState, fd: FormData): Promise<FormState> {
  const g = (k: string) => String(fd.get(k) ?? '');
  const input = { code: g('code'), work_email: g('work_email'), full_name: g('full_name'), mobile: g('mobile'), department: g('department'), designation: g('designation'), role: g('role'), status: g('status') || 'active',
    effective_from: g('effective_from') || undefined, assigned_client_ids: fd.getAll('assigned_client_ids').map(String), manager_scope_type: g('manager_scope_type'), manager_scope_value: g('manager_scope_value'),
    reason: g('reason') || undefined };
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
export async function cancelScheduledAction(id: string, seq: number, _p: FormState): Promise<FormState> {
  try { await run((db, a) => cancelScheduledAccess(db, a, id, seq)); revalidatePath(`/admin/access/${id}`); return { ok: true, message: 'Cancelled' }; }
  catch (e) { return toState(e); }
}

export async function settingsAction(group: SettingGroup, _p: FormState, fd: FormData): Promise<FormState> {
  const raw: Record<string, any> = Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)]));
  if (fd.has('diesel_types')) raw.diesel_types = fd.getAll('diesel_types').map(String).filter(Boolean); // the hidden blank says "none ticked"
  const nowIst = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 16);
  if (raw.effective_from && raw.effective_from < nowIst) return { ok: false, message: 'Nothing was saved', errors: { effective_from: '“Starts from” is in the past. Leave it empty to apply the change now, or choose a later time' }, values: raw };
  try { await run((db, a) => saveSettings(db, a, group, raw, { effectiveFromIst: raw.effective_from || undefined, reason: raw.reason || undefined })); revalidatePath('/', 'layout'); return { ok: true, message: 'Saved' }; }
  catch (e) { return toState(e); }
}
export async function dieselSubmit(_p: FormState, fd: FormData): Promise<FormState> {
  let next: string | undefined;
  try { await run(async (db, a) => { await submitDiesel(db, a, { rate_date: String(fd.get('rate_date')), location: String(fd.get('location')), state: String(fd.get('state')), rate: String(fd.get('rate')) }); next = nextTabs(a, 'diesel')[0]?.href; }); revalidatePath('/fuel'); }
  catch (e) { return toState(e); }
  redirect(next ? `${next}?from=diesel` : '/fuel?sent=1');
}
export async function dieselReview(id: string, decision: 'approved' | 'rejected', _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => reviewDiesel(db, a, id, decision, String(fd.get('reason') ?? ''))); revalidatePath('/fuel'); return { ok: true, message: decision === 'approved' ? 'Approved' : 'Rejected' }; }
  catch (e) { return toState(e); }
}
export async function allocateAction(_p: FormState, fd: FormData): Promise<FormState> {
  const [itemType, subjectType, subjectId] = String(fd.get('task') ?? '').split(/[|:]/); // "pod|trip:<id>" from the one Task list
  try { await run((db, a) => allocateWork(db, a, { itemType, subjectType, subjectId, assigneeId: String(fd.get('assignee_id')), approverId: String(fd.get('approver_id')) })); revalidatePath('/admin/work-allocation'); return { ok: true, message: 'Allocated' }; }
  catch (e) { return toState(e); }
}
export async function correctTripAction(id: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => correctTrip(db, a, id, { driver_id: String(fd.get('driver_id') ?? ''), consignee: String(fd.get('consignee') ?? ''), hard_lr_ref: fd.has('hard_lr_ref') ? String(fd.get('hard_lr_ref')) : undefined })); revalidatePath(`/trips/${id}`); return { ok: true, message: 'Saved. The approval is now used up.' }; }
  catch (e) { return toState(e); }
}
export async function closeTaskAction(id: string, to: 'done' | 'cancelled', _p: FormState): Promise<FormState> {
  try { await run((db, a) => closeAllocation(db, a, id, to)); revalidatePath('/admin/work-allocation'); return { ok: true, message: to === 'done' ? 'Marked done' : 'Cancelled' }; }
  catch (e) { return toState(e); }
}
export async function importReject(batchId: string, _p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => rejectImport(db, a, batchId, String(fd.get('reason') ?? ''))); revalidatePath('/imports', 'layout'); return { ok: true, message: 'Rejected. Nothing was written.' }; }
  catch (e) { return toState(e); }
}
export async function editRequestAction(_p: FormState, fd: FormData): Promise<FormState> {
  try { await run((db, a) => requestEdit(db, a, { targetType: String(fd.get('target')).split(':')[0], targetId: String(fd.get('target')).split(':')[1] ?? '', reason: String(fd.get('reason')) })); revalidatePath('/admin/work-allocation'); return { ok: true, message: 'Edit request recorded' }; }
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
