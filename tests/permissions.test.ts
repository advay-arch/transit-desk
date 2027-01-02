import { describe, expect, it } from 'vitest';
import { ABILITIES, can, advanceRouting, managerInScope, clientInScope, loadActor, type Ability, type Role } from '../src/lib/access';
import { createRecord, getRecord, listRecords, setArchived, updateRecord } from '../src/lib/masters/service';
import { setPlacement, saveBank, getBank } from '../src/lib/masters/vendor';
import { submitDiesel, reviewDiesel } from '../src/lib/fuel';
import { saveSettings } from '../src/lib/workflow';
import { createEmployee, updateEmployee, listEmployees } from '../src/lib/employees';
import { A, B, FIX, as, inOrg, expectAppError } from './helpers';

const WHO: Record<string, string> = {
  administrator: FIX.emp.asha, operations_executive: FIX.emp.omar, operations_manager: FIX.emp.north,
  operations_head: FIX.emp.hari, finance_head: FIX.emp.finch, invoicing: FIX.emp.ines,
};

// Expected matrix straight from PHASE_01_PERMISSIONS_BASELINE.md. Anything not listed is denied.
const EXPECT: Partial<Record<Ability, Role[]>> = {
  'bank.view': ['finance_head', 'administrator'], 'bank.prepare': ['finance_head'], 'bank.approve': ['finance_head'], 'bank.download': ['finance_head'], 'tally.view': ['finance_head', 'administrator'], 'tally.approve': ['finance_head', 'administrator'], 'tally.export': ['finance_head'], 'overdue.vendor': ['finance_head', 'administrator'], 'overdue.acknowledge': ['finance_head', 'administrator'], 'resolution.propose': ['finance_head'], 'resolution.approve': ['administrator'], 'archive.prepare': ['finance_head', 'administrator'], 'archive.verify': ['finance_head'], 'archive.approve_removal': ['administrator'],
  'settlement.view': ['invoicing', 'finance_head', 'administrator'], 'settlement.prepare': ['invoicing', 'finance_head'], 'settlement.approve': ['finance_head'], 'settlement.pay': ['finance_head'],
  'settlement.hold': ['finance_head'], 'settlement.month_close': ['finance_head'], 'vendor.onboarding_advance': ['finance_head'], 'vendor.onboarding_advance.approve': ['finance_head', 'administrator'],
  'client.write': ['invoicing'], 'vendor.write': ['invoicing'], 'rate.write': ['invoicing'],
  'client.add': ['invoicing'], 'vendor.add': ['invoicing'], 'rate.add': ['invoicing'], 'place.add': ['operations_head'], 'driver.add': ['operations_head'], 'vehicle.add': ['operations_head'], 'petrol_pump.add': ['finance_head'],
  'client.delete': [], 'vendor.delete': [], 'rate.delete': [], 'place.delete': [], 'driver.delete': [], 'vehicle.delete': [], 'petrol_pump.delete': [],
  'place.write': ['operations_head'], 'driver.write': ['operations_head'], 'vehicle.write': ['operations_head'],
  'petrol_pump.write': ['finance_head'], 'vendor.placement.set': ['operations_head', 'finance_head', 'administrator'],
  'vendor.kyc.set': ['finance_head'], 'rate.approve': ['finance_head', 'administrator'], 'import.history': ['finance_head', 'administrator'], 'import.approve': ['finance_head'],
  'vendor.bank.write': ['finance_head'], 'employee.manage': ['administrator'], 'workflow.write': ['administrator'],
  'work.assign': ['operations_head', 'administrator'], 'diesel.submit': ['operations_executive', 'operations_manager', 'operations_head'], 'diesel.review': ['finance_head', 'administrator'],
  // Phase 2 (baseline "Rules used by later phases")
  'trip.payments.view': ['operations_manager', 'operations_head', 'finance_head', 'invoicing', 'administrator'], 'trip.create': ['operations_executive', 'operations_manager', 'operations_head', 'invoicing', 'administrator'], 'trip.submit': ['operations_executive', 'operations_manager', 'operations_head', 'invoicing', 'administrator'], 'trip.review': ['operations_manager', 'operations_head', 'administrator'],
  'trip.missing.head': ['operations_head'], 'trip.missing.final': ['finance_head'], 'trip.financials.view': ['finance_head', 'administrator', 'invoicing', 'operations_head'],
  'trip.evidence': ['operations_executive', 'operations_manager', 'operations_head', 'invoicing', 'administrator'], 'advance.request': ['operations_manager', 'operations_head'], 'trip.cost.view': ['operations_manager', 'operations_head', 'finance_head', 'administrator'],
  'advance.view': ['finance_head', 'administrator', 'operations_manager', 'operations_head'], 'advance.finance': ['finance_head'], 'advance.manager': ['operations_manager'],
  'advance.admin': ['administrator'], 'advance.prepare': ['finance_head'], 'advance.verify': ['finance_head'], 'advance.utr': ['finance_head'],
  // Phase 3 (D-P3-01: inside the existing scoped ceiling until the owner grants more)
  'delivery.record': ['invoicing', 'administrator'], 'pod.record': ['invoicing', 'administrator'], 'pod.review': ['invoicing', 'administrator'],
  'correction.request': ['invoicing', 'administrator'], 'correction.decide': ['finance_head', 'administrator'],
  'adjustment.propose': ['invoicing', 'operations_manager', 'operations_head', 'administrator'], 'adjustment.review': ['finance_head'], 'adjustment.admin': ['administrator'], 'adjustment.pay': ['finance_head'], 'client.gst.set': ['finance_head', 'administrator'], 'report.margin': ['finance_head', 'administrator'], 'report.export': ['finance_head', 'administrator', 'invoicing'], 'report.vendor_payments': ['finance_head', 'administrator'], 'advance.payee': ['finance_head'], 'fixed.amount': ['finance_head'], 'trip.cap.exception': ['administrator'], 'trip.cancel.approve': ['administrator'], 'fy.close': ['finance_head'],
  'invoice.view': ['invoicing', 'finance_head', 'administrator'], 'invoice.create': ['invoicing'], 'invoice.approve': ['finance_head', 'administrator'], 'invoice.submit': ['invoicing'], 'invoice.duedate': ['finance_head', 'administrator'],
  'receipt.record': ['finance_head'], 'receipt.reverse.request': ['finance_head'], 'receipt.reverse.approve': ['administrator'],
  'note.propose': ['invoicing'], 'note.review': ['finance_head', 'administrator'], 'followup.write': ['invoicing', 'finance_head'],
  'report.counts': ['finance_head', 'administrator', 'invoicing', 'operations_head', 'operations_manager'], 'report.money': ['finance_head', 'administrator', 'invoicing'],
  'reading.record': ['operations_executive', 'operations_head'], 'reading.view': ['operations_executive', 'operations_manager', 'operations_head', 'administrator', 'finance_head'],
};

describe('ability matrix (baseline)', () => {
  for (const [ability, roles] of Object.entries(EXPECT) as [Ability, Role[]][]) {
    it(`${ability}: allowed only for ${roles.join(', ')}`, async () => {
      for (const [role, emp] of Object.entries(WHO)) {
        const ok = await as(emp, async (_db, actor) => can(actor, ability));
        expect(ok, `${role} -> ${ability}`).toBe(role === 'administrator' || roles.includes(role as Role)); // owner decision: the Administrator can do everything
      }
    });
  }
  it('every ability in code is covered by an expectation or is a documented decision (read / edit-request)', () => {
    const extra = Object.keys(ABILITIES).filter((a) => !(a in EXPECT) && !/^(client|vendor|vehicle|place|diesel|rate|trip)\.view$/.test(a)); // what may be seen: tests/see-switches.test.ts
    expect(extra.sort()).toEqual(['editrequest.create', 'editrequest.decide', 'master.read', 'vendor.bank.reveal'].sort());
  });
});

describe('write grants and denials through the real services', () => {
  const client = { name: 'Perm Test Client', credit_days: '10', credit_start: 'invoice_submission', pod_mode: 'soft', revenue_mode: 'contract_rate' };
  it('Invoicing creates clients; Operations Head, Finance, Executive, Manager are denied', async () => {
    await as(FIX.emp.ines, (db, a) => createRecord(db, a, 'client', client));
    for (const e of [FIX.emp.hari, FIX.emp.finch, FIX.emp.omar, FIX.emp.north])
      await expectAppError(as(e, (db, a) => createRecord(db, a, 'client', client)), 'forbidden');
  });
  it('Operations Head creates places/routes/drivers; Invoicing is denied', async () => {
    await as(FIX.emp.hari, (db, a) => createRecord(db, a, 'place', { name: 'Perm Place', state: 'Delhi', allowed_as: 'both' }));
    await expectAppError(as(FIX.emp.ines, (db, a) => createRecord(db, a, 'place', { name: 'Perm Place', state: 'Delhi', allowed_as: 'both' })), 'forbidden');
    await expectAppError(as(FIX.emp.finch, (db, a) => createRecord(db, a, 'driver', { name: 'X', phone: '9000000999' })), 'forbidden');
  });
  it('Finance maintains petrol pumps; Operations Head cannot', async () => {
    const pump = { name: 'P', location: 'L', state: 'Goa', discount_paise: '1' };
    await as(FIX.emp.finch, (db, a) => createRecord(db, a, 'petrol_pump', pump));
    await expectAppError(as(FIX.emp.hari, (db, a) => createRecord(db, a, 'petrol_pump', pump)), 'forbidden');
  });
  it('vendor placement is a separate action: Ops Head/Finance/Admin allowed, Invoicing and Executive denied; edit does not change placement', async () => {
    for (const e of [FIX.emp.hari, FIX.emp.finch, FIX.emp.asha])
      await as(e, (db, a) => setPlacement(db, a, FIX.vendor.roadFleet, 'pending', 'review'));
    for (const e of [FIX.emp.ines, FIX.emp.omar]) await expectAppError(as(e, (db, a) => setPlacement(db, a, FIX.vendor.roadFleet, 'pending', 'x')), 'forbidden');
    const v = await as(FIX.emp.ines, (db, a) => updateRecord(db, a, 'vendor', FIX.vendor.roadFleet, { placement_status: 'suspended', contact_person: 'Changed' }));
    expect(v.placement_status).toBe('approved');
  });
  it('suspension needs a reason', async () => {
    await expectAppError(as(FIX.emp.hari, (db, a) => setPlacement(db, a, FIX.vendor.roadFleet, 'suspended')), 'validation', 'reason');
  });
  it('employee and workflow settings are Administrator only', async () => {
    await expectAppError(as(FIX.emp.hari, (db, a) => listEmployees(db, a)), 'forbidden');
    await expectAppError(as(FIX.emp.finch, (db, a) => saveSettings(db, a, 'advance_policy', { cement_pct: '70', non_cement_pct: '90' })), 'forbidden');
    await as(FIX.emp.asha, (db, a) => saveSettings(db, a, 'advance_policy', { cement_pct: '71', non_cement_pct: '91' }));
  });
  it('diesel: maker submits, Finance independently reviews; submitter cannot review; rejection needs a reason', async () => {
    await as(FIX.emp.north, async (db, a) => {
      const d = await submitDiesel(db, a, { rate_date: '2027-03-01', location: 'Pune', state: 'MH', rate: '90.00' });
      await expectAppError(reviewDiesel(db, a, d.id, 'approved'), 'forbidden');
    });
    await expectAppError(as(FIX.emp.ines, (db, a) => submitDiesel(db, a, { rate_date: '2027-03-01', location: 'Pune', state: 'MH', rate: '90' })), 'forbidden');
    await as(FIX.emp.hari, async (db, a) => {
      const d = await submitDiesel(db, a, { rate_date: '2027-03-02', location: 'Pune', state: 'MH', rate: '90.5' });
      await expectAppError(reviewDiesel(db, a, d.id, 'rejected', 'x'), 'forbidden');
    });
  });
});

describe('client scope, org isolation, revocation and effective dates', () => {
  it('a client-scoped user only sees and edits assigned clients', async () => {
    await as(FIX.emp.rohan, async (db, a) => {
      const list = await listRecords(db, a, 'client', { status: 'all' });
      expect(list.rows.map((r) => r.name)).toEqual(['Client B']);
      await expectAppError(getRecord(db, a, 'client', FIX.client.buildco), 'not_found');
      await expectAppError(updateRecord(db, a, 'client', FIX.client.buildco, { address: 'x' }), 'forbidden');
      await expectAppError(createRecord(db, a, 'rate_line', { business_type: 'Cement', vehicle_type: 'Truck 20ft', line_ref: 'ZZ-1', client_id: FIX.client.buildco, business_model: 'fixed_term', revenue_paise: '100', applicable_from: '2027-01-01', activation_at: '2027-01-01T00:00' }), 'forbidden');
      await expectAppError(createRecord(db, a, 'client', { name: 'New', credit_days: '1', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'adhoc_rate' }), 'forbidden');
      const rates = await listRecords(db, a, 'rate_line', { status: 'all' });
      expect(rates.rows.every((r) => r.client_id === FIX.client.clientB)).toBe(true);
    });
  });
  it('another organisation cannot read, write or even see our records (RLS)', async () => {
    await as(FIX.emp.bina, async (db, a) => {
      expect((await listRecords(db, a, 'client', { status: 'all' })).rows.map((r) => r.name)).toEqual(['OtherCo']);
      await expectAppError(getRecord(db, a, 'client', FIX.client.buildco), 'not_found');
      await expectAppError(updateRecord(db, a, 'client', FIX.client.buildco, { address: 'x' }), 'not_found');
      expect((await db.query('select count(*)::int n from vendors')).rows[0].n).toBe(0);
      expect((await db.query('select count(*)::int n from audit_events')).rows[0].n).toBeGreaterThan(0); // only its own
      expect((await db.query('select count(*)::int n from audit_events where org_id=$1', [A])).rows[0].n).toBe(0);
      await expect(db.query(`insert into clients (org_id, name, credit_days, credit_start, pod_mode, vendor_cost_mode) values ($1,'Smuggled',1,'invoice_date','soft','manual')`, [A])).rejects.toThrow(/row-level security/);
    }, B);
    // with no org context at all, nothing is visible
    await inOrg('00000000-0000-0000-0000-000000000000', async (db) => { expect((await db.query('select count(*)::int n from clients')).rows[0].n).toBe(0); });
  });
  it('audit_events is append-only even for the application role', async () => {
    await inOrg(A, async (db) => { await expect(db.query(`update audit_events set action='x'`)).rejects.toThrow(/permission denied/); });
    await inOrg(A, async (db) => { await expect(db.query(`delete from audit_events`)).rejects.toThrow(/permission denied/); });
  });
  it('access that has not started yet grants nothing; deactivation applies immediately to backend actions', async () => {
    await inOrg(A, async (db) => {
      await expectAppError(loadActor(db, FIX.emp.exec_future), 'unauthenticated');
      const later = await loadActor(db, FIX.emp.exec_future, new Date('2099-01-01T00:00:00+05:30'));
      expect(later.role).toBe('operations_executive');
      const before = await loadActor(db, FIX.emp.exec_future, new Date('2098-12-31T23:59:59+05:30')).catch((e) => e.code);
      expect(before).toBe('unauthenticated');
    });
    await as(FIX.emp.asha, async (db, asha) => {
      await updateEmployee(db, asha, FIX.emp.ines, { role: 'invoicing', status: 'inactive', reason: 'left' }, { accessChange: true });
      const ines = await loadActor(db, FIX.emp.ines);
      expect(ines.status).toBe('inactive');
      expect(can(ines, 'client.write')).toBe(false);
      await expectAppError(createRecord(db, ines, 'client', { name: 'Late', credit_days: '1', credit_start: 'invoice_date', pod_mode: 'soft', revenue_mode: 'adhoc_rate' }), 'unauthenticated');
    });
  });
  it('a future-dated deactivation does not apply early', async () => {
    await as(FIX.emp.asha, async (db, asha) => {
      await updateEmployee(db, asha, FIX.emp.ines, { role: 'invoicing', status: 'inactive', effective_from: '2099-01-01T09:00', reason: 'scheduled' }, { accessChange: true });
      expect(can(await loadActor(db, FIX.emp.ines), 'client.write')).toBe(true);
      expect(can(await loadActor(db, FIX.emp.ines, new Date('2099-01-01T09:00:00+05:30')), 'client.write')).toBe(false);
      expect(can(await loadActor(db, FIX.emp.ines, new Date('2099-01-01T08:59:59+05:30')), 'client.write')).toBe(true);
    });
  });
  it('an Administrator can appoint another Administrator from the employee form', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      const e = await createEmployee(db, a, { code: 'X1', work_email: 'x1@example.test', full_name: 'X', role: 'administrator', status: 'active' });
      expect((await loadActor(db, e.id)).role).toBe('administrator');
    });
  });
  it('an Administrator can change another person\u2019s work email, but not code or their own email, and never to a taken address', async () => {
    await as(FIX.emp.asha, async (db, a) => {
      await expectAppError(updateEmployee(db, a, FIX.emp.hari, { work_email: 'not-an-email' }), 'validation', 'work_email');
      await expectAppError(updateEmployee(db, a, FIX.emp.hari, { work_email: 'asha@example.test' }), 'validation', 'work_email');
      await expectAppError(updateEmployee(db, a, FIX.emp.asha, { work_email: 'asha2@example.test' }), 'validation', 'work_email');
      await expectAppError(updateEmployee(db, a, FIX.emp.hari, { code: 'NEWCODE' }), 'validation', 'code');
      await updateEmployee(db, a, FIX.emp.hari, { work_email: ' Hari.New@Example.test ', full_name: 'Hari Head II' });
      expect((await db.query('select work_email from employees where id=$1', [FIX.emp.hari])).rows[0].work_email).toBe('hari.new@example.test');
    });
  });
  it('bank account numbers are masked unless the user is authorised Finance or Administrator', async () => {
    for (const e of [FIX.emp.finch, FIX.emp.asha]) {
      await as(e, async (db, a) => { expect((await getBank(db, a, FIX.vendor.roadFleet))?.account_number).toBe('000011110001'); });
    }
    for (const e of [FIX.emp.ines, FIX.emp.hari, FIX.emp.omar]) {
      await as(e, async (db, a) => {
        const b = await getBank(db, a, FIX.vendor.roadFleet);
        expect(b?.masked).toBe(true); expect(b?.account_number).not.toContain('00001111'); expect(b?.account_number.endsWith('0001')).toBe(true);
      });
    }
    await expectAppError(as(FIX.emp.hari, (db, a) => saveBank(db, a, { vendor_id: FIX.vendor.roadFleet, account_holder: 'x', account_number: '123456789', ifsc: 'TEST0000001', bank_name: 'b', account_type: 'current' })), 'forbidden');
    await as(FIX.emp.finch, async (db, a) => {
      await saveBank(db, a, { vendor_id: FIX.vendor.roadFleet, account_holder: 'Placeholder Holder', account_number: '000011119999', ifsc: 'TEST0000001', bank_name: 'Placeholder Bank', account_type: 'savings' });
      const raw = (await db.query('select account_number_enc, account_last4 from vendor_banks where vendor_id=$1', [FIX.vendor.roadFleet])).rows[0];
      expect(raw.account_number_enc).not.toContain('0000'); expect(raw.account_last4).toBe('9999');
      const logs = JSON.stringify((await db.query(`select detail from audit_events where entity_type='vendor_bank'`)).rows) + JSON.stringify((await db.query(`select snapshot from master_revisions where entity_type='vendor_bank'`)).rows);
      expect(logs).not.toContain('000011119999');
    });
  });
  it('archive/restore follows the write ability and archived records are read-only', async () => {
    await as(FIX.emp.ines, async (db, a) => {
      await expectAppError(setArchived(db, a, 'client', FIX.client.buildco, true), 'validation', 'reason');
      await setArchived(db, a, 'client', FIX.client.buildco, true, 'test');
      await expectAppError(updateRecord(db, a, 'client', FIX.client.buildco, { address: 'x' }), 'conflict');
      expect((await listRecords(db, a, 'client')).rows.map((r) => r.name)).not.toContain('BuildCo');
      expect((await getRecord(db, a, 'client', FIX.client.buildco)).status).toBe('archived');
      await setArchived(db, a, 'client', FIX.client.buildco, false);
    });
    await expectAppError(as(FIX.emp.hari, (db, a) => setArchived(db, a, 'client', FIX.client.buildco, true, 'x')), 'forbidden');
  });
});

describe('manager scope and finance limit routing', () => {
  it('Manager North: client + region scope', async () => {
    await as(FIX.emp.north, async (_db, a) => {
      expect(managerInScope(a, { clientId: FIX.client.buildco, region: 'North' })).toBe(true);
      expect(managerInScope(a, { clientId: FIX.client.buildco, region: 'South' })).toBe(false);
      expect(managerInScope(a, { clientId: FIX.client.clientB, region: 'North' })).toBe(false);
      expect(clientInScope(a, FIX.client.clientB)).toBe(false);
    });
    await as(FIX.emp.manager_south, async (_db, a) => { expect(managerInScope(a, { clientId: FIX.client.buildco, region: 'North' })).toBe(false); });
    // only the manager job is narrowed by region: anyone else who has been given the permission is not refused for their job title
    await as(FIX.emp.casey, async (_db, a) => { expect(managerInScope(a, { clientId: FIX.client.buildco, region: 'South' })).toBe(true); });
  });
  it('₹6,000.00 is direct, ₹6,000.01 escalates, a blank limit escalates any positive amount', async () => {
    const finch = await as(FIX.emp.finch, async (_d, a) => a);
    const casey = await as(FIX.emp.casey, async (_d, a) => a);
    expect(finch.financeLimitPaise).toBe(600000n);
    expect(advanceRouting(finch.financeLimitPaise, 600000n)).toBe('direct');
    expect(advanceRouting(finch.financeLimitPaise, 600001n)).toBe('escalate');
    expect(advanceRouting(casey.financeLimitPaise, 1n)).toBe('escalate');
    expect(advanceRouting(casey.financeLimitPaise, 0n)).toBe('not_required');
  });
});

describe('a switched-on action can actually be used', () => {
  it('opens the screen it lives on, unless that view is switched off; job-type defaults are unchanged', async () => {
    await as(FIX.emp.omar, async (_db, a) => {
      expect(can(a, 'settlement.view')).toBe(false);
      expect(can({ ...a, overrides: { 'settlement.approve': true } }, 'settlement.view')).toBe(true);
      expect(can({ ...a, overrides: { 'settlement.approve': true, 'settlement.view': false } }, 'settlement.view')).toBe(false);
      expect(can({ ...a, overrides: { 'settlement.approve': true } }, 'settlement.pay')).toBe(false); // nothing but the view is added
      expect(can(a, 'advance.view')).toBe(false); // an executive raises advances without seeing the advance register
    });
  });
});
