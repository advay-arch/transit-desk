import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { saveAttachment, readAttachment, listAttachments, createDownloadLink, sanitizeName } from '../src/lib/files';
import { acceptToken, requestSignIn, verifyCode, sessionFromCookie, cookieValue, withActor, endSession } from '../src/lib/auth';
import { allocateWork, requestEdit, decideEdit, consumeEditAuthorisation } from '../src/lib/work';
import { findDieselRate, submitDiesel, reviewDiesel } from '../src/lib/fuel';
import { inviteEmployee, createEmployee } from '../src/lib/employees';
import { closePool, withOrg } from '../src/lib/db';
import { A, FIX, as, expectAppError } from './helpers';
import { loadActor } from '../src/lib/access';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);

afterAll(async () => { await closePool(); });

describe('private attachments', () => {
  it('stores proof with checksum and metadata, reads it back, and records the download', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const att = await saveAttachment(db, a, { ownerType: 'vehicle', ownerId: FIX.vehicle.v1, kind: 'vehicle_document', filename: '../../etc/pass wd.pdf', bytes: PDF });
      expect(att.original_name).toBe('pass_wd.pdf'); expect(att.mime).toBe('application/pdf'); expect(att.sha256).toHaveLength(64);
      expect(att.stored_name).toMatch(/^[0-9a-f-]{36}\.pdf$/);
      const back = await readAttachment(db, a, att.id);
      expect(back.bytes.equals(PDF)).toBe(true);
      expect((await listAttachments(db, a, 'vehicle', FIX.vehicle.v1)).map((x) => x.id)).toContain(att.id);
      expect((await db.query(`select count(*)::int n from audit_events where entity_id=$1 and action in ('upload','download')`, [att.id])).rows[0].n).toBe(2);
    });
  });
  it('rejects unsupported/spoofed content, empty and oversize files; macros in xlsx', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const bad = (bytes: Buffer, filename = 'x.pdf') => saveAttachment(db, a, { ownerType: 'vehicle', ownerId: FIX.vehicle.v1, kind: 'vehicle_document', filename, bytes });
      await expectAppError(bad(Buffer.from('<html><script>alert(1)</script></html>'), 'proof.pdf'), 'validation', 'file');
      await expectAppError(bad(Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0, 0, 0]), 'proof.png'), 'validation', 'file');
      await expectAppError(bad(Buffer.alloc(0)), 'validation', 'file');
      await expectAppError(bad(Buffer.concat([PDF, Buffer.alloc(11 * 1024 * 1024)])), 'validation', 'file');
      expect((await bad(PNG, 'a.exe')).mime).toBe('image/png'); // extension is ignored; content decides
    });
  });
  it('requires the owner master write ability; bank proofs are Finance-only to upload and read', async () => {
    await expectAppError(as(FIX.emp.ines, (db, a) => saveAttachment(db, a, { ownerType: 'vehicle', ownerId: FIX.vehicle.v1, kind: 'vehicle_document', filename: 'a.pdf', bytes: PDF })), 'forbidden');
    await expectAppError(as(FIX.emp.omar, (db, a) => saveAttachment(db, a, { ownerType: 'vehicle', ownerId: FIX.vehicle.v1, kind: 'vehicle_document', filename: 'a.pdf', bytes: PDF })), 'forbidden');
    await as(FIX.emp.finch, async (db, a) => {
      const att = await saveAttachment(db, a, { ownerType: 'vendor', ownerId: FIX.vendor.roadFleet, kind: 'bank_proof', filename: 'cheque.png', bytes: PNG });
      expect((await readAttachment(db, a, att.id)).meta.kind).toBe('bank_proof');
    });
    // whoever added the vendor attaches the first bank proof with the form; after that it is Finance's, and nobody else may add one
    const proof = (db: any, a: any) => saveAttachment(db, a, { ownerType: 'vendor', ownerId: FIX.vendor.roadFleet, kind: 'bank_proof', filename: 'a.png', bytes: PNG });
    await expectAppError(as(FIX.emp.omar, proof), 'forbidden');
    await as(FIX.emp.ines, async (db, a) => { await proof(db, a); await expectAppError(proof(db, a), 'forbidden'); });
  });
  it('another organisation and out-of-scope client users cannot download', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      const att = await saveAttachment(db, a, { ownerType: 'client', ownerId: FIX.client.buildco, kind: 'contract', filename: 'agreement.pdf', bytes: PDF });
      await db.query(`select set_config('app.org_id', $1, true)`, [FIX.orgB]);
      await expectAppError(readAttachment(db, await loadActor(db, FIX.emp.bina), att.id), 'not_found');
      await db.query(`select set_config('app.org_id', $1, true)`, [A]);
      await expectAppError(readAttachment(db, await loadActor(db, FIX.emp.rohan), att.id), 'not_found');
      expect(await listAttachments(db, await loadActor(db, FIX.emp.rohan), 'client', FIX.client.buildco)).toEqual([]);
    });
  });
  it('bank proofs are hidden from non-Finance readers', async () => {
    await as(FIX.emp.finch, async (db, a) => {
      const att = await saveAttachment(db, a, { ownerType: 'vendor', ownerId: FIX.vendor.roadFleet, kind: 'bank_proof', filename: 'c.png', bytes: PNG });
      const ines = await loadActor(db, FIX.emp.ines);
      await expectAppError(readAttachment(db, ines, att.id), 'forbidden');
      expect(await listAttachments(db, ines, 'vendor', FIX.vendor.roadFleet)).toEqual([]);
    });
  });
  it('expiring download links are bound to the user and expire', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const att = await saveAttachment(db, a, { ownerType: 'vehicle', ownerId: FIX.vehicle.v1, kind: 'odometer', filename: 'o.png', bytes: PNG });
      const l = createDownloadLink(a, att.id, 60);
      expect((await readAttachment(db, a, att.id, { link: { exp: l.exp, sig: l.sig } })).bytes.length).toBe(PNG.length);
      await expectAppError(readAttachment(db, a, att.id, { link: { exp: l.exp, sig: 'forged' } }), 'forbidden');
      const expired = createDownloadLink(a, att.id, -1);
      await expectAppError(readAttachment(db, a, att.id, { link: { exp: expired.exp, sig: expired.sig } }), 'forbidden');
      const finch = await loadActor(db, FIX.emp.finch);
      await expectAppError(readAttachment(db, finch, att.id, { link: { exp: l.exp, sig: l.sig } }), 'forbidden'); // link minted for someone else
    });
  });
  it('sanitizes file names', () => { expect(sanitizeName('..\\..\\my file (1).PDF')).toBe('my_file_1_.PDF'); });
});

describe('invite-only sign-in', () => {
  it('invite -> accept -> session; links are single use; unknown email gets nothing', async () => {
    let token = '';
    await withOrg(A, async (db) => {
      const asha = await loadActor(db, FIX.emp.asha);
      const tag = Date.now();
      const emp = await createEmployee(db, asha, { code: `NEW${tag}`, work_email: `new${tag}@example.test`, full_name: 'New Hire', role: 'operations_executive', status: 'active' });
      token = (await inviteEmployee(db, asha, emp.id)).token;
    });
    const s = await acceptToken(token);
    expect(s?.sessionId).toBeTruthy();
    expect(await acceptToken(token)).toBeNull(); // second use fails
    expect(await acceptToken('not-a-token')).toBeNull();
    const sess = await sessionFromCookie(cookieValue(s!.sessionId));
    expect(sess?.employeeId).toBe(s!.employeeId);
    expect(await sessionFromCookie(`${s!.sessionId}.forged`)).toBeNull();
    expect(await sessionFromCookie(undefined)).toBeNull();
    await expect(withActor(sess!, async (_db, actor) => actor.role)).resolves.toBe('operations_executive');
    const other = (await acceptToken((await (async () => { let t = ''; await withOrg(A, async (db) => { t = (await inviteEmployee(db, await loadActor(db, FIX.emp.asha), s!.employeeId)).token; }); return { token: t }; })()).token))!; // a second device of the same person
    await endSession(cookieValue(s!.sessionId));
    expect(await sessionFromCookie(cookieValue(s!.sessionId))).toBeNull();
    expect(await sessionFromCookie(cookieValue(other.sessionId))).not.toBeNull(); // signing out here does not sign out there
  });
  it('expired and revoked (deactivated) invites are rejected', async () => {
    
    const { sha256 } = await import('../src/lib/crypto');
    const { updateEmployee } = await import('../src/lib/employees');
    const tag = Date.now();
    let expToken = ''; let revToken = ''; let revEmpId = '';
    await withOrg(A, async (db) => {
      const asha = await loadActor(db, FIX.emp.asha);
      const e1 = await createEmployee(db, asha, { code: `EXP${tag}`, work_email: `exp${tag}@example.test`, full_name: 'Expired Invite', role: 'operations_executive', status: 'active' });
      expToken = (await inviteEmployee(db, asha, e1.id)).token;
      const e2 = await createEmployee(db, asha, { code: `REV${tag}`, work_email: `rev${tag}@example.test`, full_name: 'Revoked Invite', role: 'operations_executive', status: 'active' });
      revEmpId = e2.id;
      revToken = (await inviteEmployee(db, asha, e2.id)).token;
      await updateEmployee(db, asha, revEmpId, { status: 'inactive', reason: 'Revoked before accept' }, { accessChange: true });
    });
    const owner = new pg.Client({ connectionString: `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test` });
    await owner.connect();
    try { await owner.query(`update auth_tokens set expires_at = now() - interval '1 minute' where token_hash = $1`, [sha256(expToken)]); }
    finally { await owner.end(); }
    expect(await acceptToken(expToken)).toBeNull();
    expect(await acceptToken(revToken)).toBeNull();
  });
  const signInAs = async (email: string) => { const c = (await requestSignIn(email)).code!; return (await verifyCode(email, c))!; };
  const ownerQuery = async (sql: string, args: unknown[] = []) => { const o = new pg.Client({ connectionString: `postgres://td_owner@localhost:${process.env.TD_PG_PORT ?? 54329}/transit_desk_test` }); await o.connect(); try { return await o.query(sql, args); } finally { await o.end(); } };
  beforeEach(async () => { await ownerQuery(`delete from auth_tokens where purpose='signin'`); });
  it('codes are issued only to active employees; no enumeration; deactivated user with an open session is cut off', async () => {
    expect((await requestSignIn('nobody@example.test')).code).toBeUndefined();
    expect((await requestSignIn(FIX.email('future'))).code).toBeUndefined(); // access not yet effective
    const s = await signInAs(FIX.email('omar'));
    expect(await withActor(s, async (_d, a) => a.role)).toBe('operations_executive');
    await withOrg(A, async (db) => { await db.query(`insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from) values ($1,$2,99,'operations_executive','inactive', now())`, [A, FIX.emp.omar]); });
    try {
      await expectAppError(withActor(s, async () => 1), 'unauthenticated');
      expect((await requestSignIn(FIX.email('omar'))).code).toBeUndefined();
    } finally {
      await withOrg(A, async (db) => { await db.query('delete from employee_access_revisions where employee_id=$1 and seq=99', [FIX.emp.omar]); });
    }
  });
  it('a code works once, only with its own email, and a newer code replaces the older', async () => {
    const e = FIX.email('omar'), c1 = (await requestSignIn(e)).code!;
    const c2 = (await requestSignIn(e)).code!;
    if (c1 !== c2) expect(await verifyCode(e, c1)).toBeNull(); // replaced
    expect(await verifyCode(FIX.email('hari'), c2)).toBeNull(); // another person's email
    expect((await verifyCode(e, c2))?.sessionId).toBeTruthy();
    expect(await verifyCode(e, c2)).toBeNull(); // single use
    expect(await verifyCode(e, 'abcdef')).toBeNull(); expect(await verifyCode(e, '123')).toBeNull();
  });
  it('five wrong guesses burn the code; an expired code fails; at most five codes per 15 minutes', async () => {
    const e = FIX.email('hari'); const c = (await requestSignIn(e)).code!; const wrong = c === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect(await verifyCode(e, wrong)).toBeNull();
    expect(await verifyCode(e, c)).toBeNull(); // correct code, but burned
    const c3 = (await requestSignIn(e)).code!;
    await ownerQuery(`update auth_tokens set expires_at = now() - interval '1 minute' where employee_id = $1 and purpose='signin' and used_at is null`, [FIX.emp.hari]);
    expect(await verifyCode(e, c3)).toBeNull();
    let issued = 2; while ((await requestSignIn(e)).code) issued++;
    expect(issued).toBe(5);
  });
  it('a session cannot cross organisations', async () => {
    const s = await signInAs(FIX.email('bina'));
    expect(s.orgId).toBe(FIX.orgB);
    await withActor(s, async (db) => { expect((await db.query('select count(*)::int n from clients where name=$1', ['BuildCo'])).rows[0].n).toBe(0); });
  });
});

describe('work allocation and one-use edit authorisation', () => {
  it('assigns items with a distinct approver', async () => {
    await as(FIX.emp.hari, async (db, a) => {
      const w = await allocateWork(db, a, { itemType: 'daily_reading', subjectType: 'vehicle', subjectId: FIX.vehicle.vFix, assigneeId: FIX.emp.omar, approverId: FIX.emp.north });
      expect(w.status).toBe('open');
      await expectAppError(allocateWork(db, a, { itemType: 'pod', subjectType: 'trip', subjectId: 'T1', assigneeId: FIX.emp.omar, approverId: FIX.emp.omar }), 'validation', 'approverId');
      await expectAppError(allocateWork(db, a, { itemType: 'daily_reading', subjectType: 'vehicle', subjectId: FIX.vehicle.vFix, assigneeId: FIX.emp.omar, approverId: FIX.emp.north }), 'conflict');
      await expectAppError(allocateWork(db, a, { itemType: 'pod', subjectType: 'trip', subjectId: 'T2', assigneeId: FIX.emp.exec_future, approverId: FIX.emp.north }), 'validation', 'assigneeId');
    });
    await expectAppError(as(FIX.emp.omar, (db, a) => allocateWork(db, a, { itemType: 'pod', subjectType: 'trip', subjectId: 'T3', assigneeId: FIX.emp.omar, approverId: FIX.emp.hari })), 'forbidden');
  });
  it('edit request: reason required, requester cannot approve, approval is consumed exactly once', async () => {
    await as(FIX.emp.omar, async (db, omar) => {
      await expectAppError(requestEdit(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.vFix, reason: ' ' }), 'validation', 'reason');
      const er = await requestEdit(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.vFix, reason: 'Typo in closing odometer' });
      expect(await consumeEditAuthorisation(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.vFix })).toBe(false); // not approved yet
      await expectAppError(decideEdit(db, omar, er.id, 'approved'), 'forbidden');
      const hari = await loadActor(db, FIX.emp.hari);
      await decideEdit(db, hari, er.id, 'approved');
      await expectAppError(decideEdit(db, hari, er.id, 'rejected', 'late'), 'conflict');
      expect(await consumeEditAuthorisation(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.v1 })).toBe(false);
      expect(await consumeEditAuthorisation(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.vFix })).toBe(true);
      expect(await consumeEditAuthorisation(db, omar, { targetType: 'vehicle', targetId: FIX.vehicle.vFix })).toBe(false); // one use only
      const ev = (await db.query(`select action from audit_events where entity_id=$1 order by id`, [er.id])).rows.map((r) => r.action);
      expect(ev).toEqual(['request', 'decide', 'consume']);
    });
  });
  it('an expired approval cannot be consumed; Executive cannot decide', async () => {
    await as(FIX.emp.omar, async (db, omar) => {
      const er = await requestEdit(db, omar, { targetType: 'trip', targetId: FIX.trip.lrA, reason: 'wrong date' });
      await expectAppError(decideEdit(db, omar, er.id, 'approved'), 'forbidden');
      await decideEdit(db, await loadActor(db, FIX.emp.asha), er.id, 'approved', undefined, new Date(Date.now() - 5 * 60_000));
      expect(await consumeEditAuthorisation(db, omar, { targetType: 'trip', targetId: FIX.trip.lrA })).toBe(false);
    });
  });
});

describe('diesel rate lookup', () => {
  it('same-day approved > earlier approved > exact-date pending needs approval > none', async () => {
    await as(FIX.emp.finch, async (db) => {
      expect(await findDieselRate(db, { date: '2027-01-10', location: 'delhi', state: 'DELHI' })).toMatchObject({ status: 'approved', ratePaise: 9237 });
      expect(await findDieselRate(db, { date: '2027-01-11', location: 'Delhi', state: 'Delhi' })).toMatchObject({ status: 'earlier_approved', rateDate: '2027-01-10' });
      expect(await findDieselRate(db, { date: '2027-01-12', location: 'Delhi', state: 'Delhi' })).toMatchObject({ status: 'pending_approval', ratePaise: 9310 });
      expect(await findDieselRate(db, { date: '2027-01-09', location: 'Delhi', state: 'Delhi' })).toMatchObject({ status: 'none' });
      expect(await findDieselRate(db, { date: '2027-01-10', location: 'Delhi', state: 'Punjab' })).toMatchObject({ status: 'none' });
    });
  });
  it('review: rejection needs a reason, only one decision, and the same person cannot make and check', async () => {
    await as(FIX.emp.finch, async (db, a) => {
      const pending = (await db.query(`select id from diesel_rates where review_status='pending' limit 1`)).rows[0].id;
      await expectAppError(reviewDiesel(db, a, pending, 'rejected'), 'validation', 'reason');
      const r = await reviewDiesel(db, a, pending, 'rejected', 'Rate looks too high');
      expect(r).toMatchObject({ review_status: 'rejected', rejection_reason: 'Rate looks too high', reviewed_by: FIX.emp.finch });
      await expectAppError(reviewDiesel(db, a, pending, 'approved'), 'conflict');
      await expect(db.query(`update diesel_rates set reviewed_by = submitted_by, review_status='approved' where id=$1`, [pending])).rejects.toThrow(/different person/);
    });
  });
  it('rate input is validated', async () => {
    await expectAppError(as(FIX.emp.hari, (db, a) => submitDiesel(db, a, { rate_date: '2027-13-01', location: '', state: 'x', rate: '-4' })), 'validation');
  });
});
