import { describe, expect, it } from 'vitest';
import type { Db } from '../src/lib/db';
import { recordDelivery, recordPod, reviewPod, clearException, requestCorrection, decideCorrection } from '../src/lib/delivery';
import { clearDeliveryException, proposeAdjustment, reviewAdjustment } from '../src/lib/adjustments';
import { approveSettlement, cancelSettlement, decidePaymentReturn, getSettlement, listCarries, postponeCarry, recordCarryCollected, decideCarryCollected, previewSettlement, recordBasePayment, reportPaymentReturn } from '../src/lib/settlements';
import { confirmZeroAdvance, decideLrCancel, requestLrCancel, saveRequisition, setEwayValidity, submitRequisition } from '../src/lib/trips';
import { createInvoice, approveInvoice, lrBlockers, setPartialBill } from '../src/lib/invoices';
import { approvalQueues } from '../src/lib/approvals';
import { prepareBankBatch, approveBankBatch, downloadBankBatch, previewBankBatch } from '../src/lib/bank';
import { FIX, inOrg, expectAppError } from './helpers';
import { actors, settings, issue, advanced, pod, prep, D_, TODAY, EXTRA, V } from './settlement-helpers';

const org = (fn: (db: Db, a: Awaited<ReturnType<typeof actors>>) => Promise<void>) => () => inOrg(FIX.orgA, async (db) => { const a = await actors(db); await settings(db, a); await fn(db, a); });
const rupees = (p: unknown) => Number(p) / 100;
const queue = async (db: Db, who: any, key: string) => (await approvalQueues(db, who)).find((q) => q.key === key)?.items ?? [];

describe('cancelling an issued LR', () => {
  it('is asked for with a reason, decided by the Administrator, and keeps the LR number used', org(async (db, a) => {
    const t = await issue(db, a);
    await expectAppError(requestLrCancel(db, a.omar, t.id, ' '), 'validation', 'reason');
    await requestLrCancel(db, a.omar, t.id, 'Client withdrew the load');
    await expectAppError(requestLrCancel(db, a.omar, t.id, 'again'), 'conflict', /already waiting/);
    expect((await queue(db, a.asha, 'trip-cancel')).map((x) => x.title)).toContain(t.lr_no);
    await expectAppError(decideLrCancel(db, a.hari, t.id, 'approve'), 'forbidden');
    await expectAppError(decideLrCancel(db, a.finch, t.id, 'approve'), 'forbidden');
    const c = await decideLrCancel(db, a.asha, t.id, 'approve');
    expect([c.status, c.lr_no]).toEqual(['cancelled', t.lr_no]);
    await expect(db.query('savepoint x').then(() => db.query(`update trips set status='issued' where id=$1`, [t.id]))).rejects.toThrow(/stays cancelled/); await db.query('rollback to savepoint x');
    await expectAppError(recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-22T10:00' }, D_('2027-01-23')), 'conflict');
    expect((await issue(db, a)).lr_no).not.toBe(t.lr_no);
  }));
  it('is refused once the advance is paid or the LR is billed, and a refusal reaches the requester', org(async (db, a) => {
    await expectAppError(requestLrCancel(db, a.omar, (await advanced(db, a, 'CANC')).id, 'x'), 'conflict', /already paid/);
    const t = await issue(db, a); await requestLrCancel(db, a.omar, t.id, 'Wrong truck');
    await pod(db, a, t.id, '2027-01-22', '2027-01-23');
    await expectAppError(decideLrCancel(db, a.asha, t.id, 'approve'), 'conflict', /client invoice/);
    await decideLrCancel(db, a.asha, t.id, 'reject', 'Already delivered');
    expect((await queue(db, a.omar, 'sent-back')).some((x) => x.todo === 'Already delivered')).toBe(true);
  }));
});

describe('brought forward to the vendor\'s next F&F', () => {
  it('takes a forfeited advance and a late recovery automatically, in part when the month is too small, and posts once', org(async (db, a) => {
    const lost = await advanced(db, a, 'CARRY1'); await pod(db, a, lost.id, '2027-01-22', '2027-03-15'); // 52 days: forfeited, ₹7,000 was paid
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23');
    const pv: any = await previewSettlement(db, a.ines, V.roadFleet, '2027-01');
    expect(pv.waiting).toMatchObject([{ trip_id: lost.id, kind: 'forfeited_advance', outstanding: '700000' }]);
    const st = await prep(db, a);
    const free = Number(st.balance_before_deductions_paise) - Number(st.tds_paise);
    expect(Number(st.brought_forward_paise)).toBe(Math.min(700000, free)); expect(Number(st.base_payable_paise)).toBe(free - Number(st.brought_forward_paise));
    await approveSettlement(db, a.finch, st.id);
    const bal = async () => Number((await db.query(`select coalesce(sum(amount_paise),0)::text v from ledger_entries where settlement_id=$1`, [st.id])).rows[0].v);
    expect(await bal()).toBe(Number(st.base_payable_paise));
    // a recovery approved after the F&F waits for the next one; Finance can put it off
    const r = await proposeAdjustment(db, a.ines, t.id, { category: 'other', vendor_effect: 'recovery', vendor_amount: '300', reason: 'Late toll claim' }); await reviewAdjustment(db, a.finch, r.id, 'approve');
    const mine = async () => (await listCarries(db, a.finch)).find((x) => x.trip_id === t.id);
    expect((await mine())?.outstanding).toBe(30000n);
    await expectAppError(postponeCarry(db, a.ines, t.id, 'recovery', '2027-06-01', 'x'), 'forbidden');
    await postponeCarry(db, a.finch, t.id, 'recovery', '2027-06-01', 'Vendor asked for time'); expect((await mine())?.postponed_until).toBe('2027-06-01');
    const t2 = await issue(db, a, '2027-01-30'); await pod(db, a, t2.id, '2027-02-01', '2027-02-20'); // late POD: a February F&F
    const taken = Number(st.brought_forward_paise); const rest = 700000 - taken;
    expect(Number(((await previewSettlement(db, a.ines, V.roadFleet, '2027-02')) as any).totals.brought_forward_paise)).toBe(rest);
    await postponeCarry(db, a.asha, t.id, 'recovery', null, 'Deduct after all');
    const s2 = await prep(db, a, '2027-02'); expect(Number(s2.brought_forward_paise)).toBe(rest + 30000);
    await expectAppError(postponeCarry(db, a.finch, t.id, 'recovery', '2027-06-01', 'x'), 'conflict', /prepared settlement/);
    await cancelSettlement(db, a.finch, s2.id, 'redo'); expect((await mine())?.outstanding).toBe(30000n); // back in the queue
  }));
  it('stops deducting what the vendor paid back directly, once a second person confirms it', org(async (db, a) => {
    const lost = await advanced(db, a, 'CARRY3'); await pod(db, a, lost.id, '2027-01-22', '2027-03-15');
    const exec = { ...a.casey, employeeId: a.rohan.employeeId, role: 'finance_executive' as const };
    const mine = async () => (await listCarries(db, a.finch)).find((x) => x.trip_id === lost.id); const today = D_('2027-03-16');
    const give = (who: any, amount: string) => recordCarryCollected(db, who, lost.id, 'forfeited_advance', { amount, received_on: '2027-03-16', reference: 'CASH-1' }, today);
    await expectAppError(give(a.ines, '100'), 'forbidden'); await expectAppError(give(exec, '7000.01'), 'validation');
    await give(exec, '5000'); expect(await mine()).toMatchObject({ outstanding: 200000n, collecting: { amount: 500000n } }); await expectAppError(give(exec, '1'), 'conflict');
    expect(await queue(db, a.finch, 'money-paid-back')).toHaveLength(1); const id = (await mine())!.collecting!.id;
    await expectAppError(decideCarryCollected(db, exec, id, 'approve'), 'forbidden');
    await decideCarryCollected(db, a.finch, id, 'reject'); expect((await mine())?.outstanding).toBe(700000n);
    await give(a.finch, '7000'); const all = (await mine())!.collecting!.id; expect(await queue(db, a.finch, 'money-paid-back')).toHaveLength(0);
    await expectAppError(decideCarryCollected(db, a.finch, all, 'approve'), 'forbidden'); await decideCarryCollected(db, a.casey, all, 'approve'); expect(await mine()).toBeUndefined();
    expect((await db.query(`select coalesce(sum(amount_paise),0)::text v, count(*)::int n from ledger_entries where source_key like 'carrycol:%'`)).rows[0]).toEqual({ v: '0', n: 2 });
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23'); expect(Number((await prep(db, a)).brought_forward_paise)).toBe(0);
  }));
  it('gives the amount back when the forfeiture is later corrected', org(async (db, a) => {
    const lost = await advanced(db, a, 'CARRY2'); await pod(db, a, lost.id, '2027-01-22', '2027-03-15', '2027-03-15', false);
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23'); const st = await prep(db, a); await approveSettlement(db, a.finch, st.id);
    const c = await requestCorrection(db, a.ines, lost.id, 'delivery', { delivered_at: '2027-02-10T10:00' }, 'Typed the wrong month', D_('2027-03-16')); await decideCorrection(db, a.finch, c.id, 'approve', '', D_('2027-03-16'));
    expect((await listCarries(db, a.finch)).find((x) => x.trip_id === lost.id)?.outstanding).toBe(-BigInt(st.brought_forward_paise));
  }));
});

describe('a settlement payment the bank returned', () => {
  it('is reported, confirmed by someone else, and paid again with a new UTR', org(async (db, a) => {
    const t = await issue(db, a); await pod(db, a, t.id, '2027-01-22', '2027-01-23'); const st = await prep(db, a); await approveSettlement(db, a.finch, st.id);
    const amount = String(rupees(st.base_payable_paise));
    const key = (await previewBankBatch(db, a.finch)).lines.find((l) => l.settlement_id === st.id && l.leg === 'base')!.key;
    const b = await prepareBankBatch(db, a.finch, [key]); await approveBankBatch(db, a.casey, b.id); await downloadBankBatch(db, a.finch, b.id);
    const p = await recordBasePayment(db, a.finch, st.id, { utr: 'FNFRET0001', paidOn: TODAY, amount });
    await expectAppError(reportPaymentReturn(db, a.ines, p.id, 'x'), 'forbidden');
    await reportPaymentReturn(db, a.finch, p.id, 'Account closed');
    expect(await queue(db, a.finch, 'money-fnf-return')).toHaveLength(0); expect(await queue(db, a.casey, 'money-fnf-return')).toHaveLength(1);
    await expectAppError(decidePaymentReturn(db, a.finch, p.id, 'approve'), 'forbidden');
    expect((await getSettlement(db, a.finch, st.id)).base_outstanding_paise).toBe('0'); // still counted until confirmed
    await decidePaymentReturn(db, a.casey, p.id, 'approve');
    expect((await getSettlement(db, a.finch, st.id)).base_outstanding_paise).toBe(st.base_payable_paise);
    expect((await previewBankBatch(db, a.finch)).lines.find((l) => l.key === key)?.ok).toBe(true); // can go on a new bank file
    await expectAppError(recordBasePayment(db, a.finch, st.id, { utr: 'FNFRET0001', paidOn: TODAY, amount }), 'conflict', /UTR/);
    await recordBasePayment(db, a.finch, st.id, { utr: 'FNFRET0002', paidOn: TODAY, amount });
    expect((await db.query(`select sum(amount_paise)::text v from ledger_entries where settlement_id=$1 and entry_type='vendor_payment'`, [st.id])).rows[0].v).toBe(`-${st.base_payable_paise}`);
  }));
});

describe('clearing a shortage', () => {
  it('asks whether the client is deducting, and a yes becomes a credit for Finance', org(async (db, a) => {
    const t = await issue(db, a); await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-22T10:00', exception_kind: 'shortage', exception_note: '3 bags short' }, D_('2027-01-23'));
    await expectAppError(clearDeliveryException(db, a.asha, t.id, 'Agreed'), 'validation', 'client_deducting');
    await expectAppError(clearDeliveryException(db, a.asha, t.id, 'Agreed', { deducting: 'yes' }), 'validation', 'client_amount');
    const c = await clearDeliveryException(db, a.asha, t.id, 'Agreed', { deducting: 'yes', amount: '900' });
    expect(c).toMatchObject({ client_effect: 'credit', client_amount_paise: '90000', vendor_effect: 'none', status: 'proposed', category: 'shortage' });
    const u = await issue(db, a); await recordDelivery(db, a.ines, u.id, { delivered_at: '2027-01-22T10:00', exception_kind: 'damage', exception_note: 'Torn' }, D_('2027-01-23'));
    expect(await clearDeliveryException(db, a.asha, u.id, 'Client accepts', { deducting: 'no' })).toBeNull();
  }));
});

describe('partial delivery', () => {
  const partial = async (db: Db, a: any, id: string) => {
    await expectAppError(recordDelivery(db, a.ines, id, { delivered_at: '2027-01-22T10:00', outcome: 'partial', exception_note: 'Part load' }, D_('2027-01-23')), 'validation', 'delivered_tonnes');
    await expectAppError(recordDelivery(db, a.ines, id, { delivered_at: '2027-01-22T10:00', outcome: 'partial', delivered_tonnes: '10', exception_note: 'Part load' }, D_('2027-01-23')), 'validation', 'delivered_tonnes');
    await recordDelivery(db, a.ines, id, { delivered_at: '2027-01-22T10:00', outcome: 'partial', delivered_tonnes: '8', exception_note: 'Part load' }, D_('2027-01-23'));
    await clearException(db, a.asha, id, 'Agreed'); await recordPod(db, a.ines, id, { reference: 'P', physical_received_date: '2027-01-23' }, D_('2027-01-23')); await reviewPod(db, a.ines, id, 'accept', '', { acceptedDate: '2027-01-23' }, D_('2027-01-23'));
    await confirmZeroAdvance(db, a.finch, id, 'None');
  };
  const bill = (db: Db, a: any, id: string) => createInvoice(db, a.ines, { client_id: FIX.client.buildco, invoice_date: '2027-01-23', trip_ids: [id] }, D_('2027-01-23'));
  it('bills the delivered tonnes on a per-tonne trip, and asks the vendor side at F&F', org(async (db, a) => {
    const t = await issue(db, a); await db.query(`update rate_lines set billing_basis='per_tonne' where id=$1`, [t.rate_line_id]); await partial(db, a, t.id);
    const inv = await bill(db, a, t.id); const q = t.quote.components; const charges = Number(q.revenue) - Number(q.base);
    expect(Number(inv.base_paise)).toBe(Number(q.base) * 0.8 + charges);
    await approveInvoice(db, a.casey, inv.id, D_('2027-01-23'));
    const c = await requestCorrection(db, a.ines, t.id, 'delivery', { delivered_at: '2027-01-22T10:00', outcome: 'partial', delivered_tonnes: '7', exception_note: 'Part load' }, 'Recount', D_('2027-01-24'));
    await expectAppError(decideCorrection(db, a.finch, c.id, 'approve', '', D_('2027-01-24')), 'conflict', /active client invoice/);
    const line: any = (await previewSettlement(db, a.ines, V.roadFleet, '2027-01')).lines.find((l: any) => l.trip_id === t.id);
    expect(line.shortage.note).toMatch(/8 of 10 tonnes/);
  }));
  it('waits for Finance to enter the freight when the price is fixed for the trip', org(async (db, a) => {
    const t = await issue(db, a);
    await partial(db, a, t.id);
    expect((await lrBlockers(db, t)).join()).toMatch(/Finance has not entered/); expect(await queue(db, a.finch, 'trip-partial')).toHaveLength(1);
    await expectAppError(setPartialBill(db, a.ines, t.id, '100', 'x'), 'forbidden');
    await expectAppError(setPartialBill(db, a.finch, t.id, '9999999', 'x'), 'validation', 'amount');
    await setPartialBill(db, a.finch, t.id, '5000', 'Agreed with the client');
    const q = t.quote.components; expect(Number((await bill(db, a, t.id)).base_paise)).toBe(500000 + Number(q.revenue) - Number(q.base));
  }));
});

describe('vehicle still out, and e-way bill validity', () => {
  it('asks why, and never blocks outright', org(async (db, a) => {
    await issue(db, a);
    const base = { client_id: FIX.client.buildco, vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, trip_date: '2027-01-21', consignee: 'X', tonnes: '10', transit_days: '2', extra: EXTRA };
    const t = await saveRequisition(db, a.omar, base);
    await expectAppError(submitRequisition(db, a.omar, t.id), 'validation', 'vehicle_busy_reason');
    expect((await submitRequisition(db, a.omar, t.id, new Date(), null, 'It came back last night')).vehicle_busy_reason).toBe('It came back last night');
  }));
  it('lists bills that end today or tomorrow until the delivery is recorded', org(async (db, a) => {
    const plus = (n: number) => new Date(Date.parse(TODAY) + n * 86400000).toISOString().slice(0, 10);
    const t = await issue(db, a); const listed = async () => (await queue(db, a.omar, 'trip-eway')).some((x) => x.title === t.lr_no);
    expect(await listed()).toBe(false); // the date is optional
    await setEwayValidity(db, a.omar, t.id, plus(1)); expect(await listed()).toBe(true);
    await setEwayValidity(db, a.omar, t.id, plus(2)); expect(await listed()).toBe(false);
    await setEwayValidity(db, a.omar, t.id, plus(-1)); expect(await listed()).toBe(true);
    await recordDelivery(db, a.ines, t.id, { delivered_at: '2027-01-22T10:00' }, D_('2027-01-23')); expect(await listed()).toBe(false);
  }));
});
