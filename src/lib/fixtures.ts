// Synthetic fixtures with STABLE IDs for all four phases. Fake identities only; bank values are placeholders.
import pg from 'pg';
import { loadActor, type Actor } from './access';
import { createEmployee } from './employees';
import { createRecord } from './masters/service';
import { saveBank, setPlacement } from './masters/vendor';
import { saveSettings } from './workflow';
import { recordDelivery, recordPod, reviewPod } from './delivery';
import { proposeAdjustment, reviewAdjustment } from './adjustments';
import { createInvoice, approveInvoice, rejectInvoice, submitInvoice, recordClientDate } from './invoices';
import { recordReceipt, postAdjustmentCredit } from './collections';
import { saveAttachment } from './files';
import { reviewDiesel, submitDiesel } from './fuel';
import { addPumpDiscount } from './dated';
import { saveRequisition, submitRequisition, reviewRequisition, submitTrip, reviewTrip } from './trips';
import { saveAdvance, submitAdvance, financeDecide, managerDecide, adminDecide, createBatch, verifyBatch, recordPayment } from './advances';
import { recordReading } from './readings';
import { istDate } from './time';

const id = (kind: string, n: number) => `${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const K = { org: 'a0000000', emp: 'e0000000', client: 'c0000000', place: 'b0000000', route: 'd0000000', vendor: 'f0000000', vehicle: '10000000', driver: '20000000', rate: '30000000', pump: '40000000' };

export const FIX = {
  orgA: id(K.org, 1), orgB: id(K.org, 2),
  emp: {
    asha: id(K.emp, 1),   // Administrator
    omar: id(K.emp, 2),   // Operations Executive
    hari: id(K.emp, 3),   // Operations Head
    north: id(K.emp, 4),  // Operations Manager, scope: region North + client BuildCo
    finch: id(K.emp, 5),  // Finance Head, direct limit ₹6,000
    casey: id(K.emp, 6),  // Finance Head (checker), no limit configured
    ines: id(K.emp, 7),   // Invoicing (all clients)
    rohan: id(K.emp, 8),  // Invoicing, assigned to Client B only
    manager_south: id(K.emp, 9), // Operations Manager, region South (out of scope for BuildCo routes)
    exec_future: id(K.emp, 10),  // Operations Executive whose access starts 2099-01-01 IST
    bela: id(K.emp, 20),  // Org B administrator
    bina: id(K.emp, 21),  // Org B invoicing
  },
  client: { buildco: id(K.client, 1), clientB: id(K.client, 2), otherCo: id(K.client, 20) },
  place: { delhi: id(K.place, 1), jaipur: id(K.place, 2), ludhiana: id(K.place, 3), chandigarh: id(K.place, 4) },
  route: { r1: id(K.route, 1), r2: id(K.route, 2), r3: id(K.route, 3) },
  vendor: { roadFleet: id(K.vendor, 1), fixedFleet: id(K.vendor, 2), suspendedFleet: id(K.vendor, 3), unregFleet: id(K.vendor, 4) },
  vehicle: { v1: id(K.vehicle, 1), vFix: id(K.vehicle, 2), vExpired: id(K.vehicle, 3), vSuspended: id(K.vehicle, 4), vAllocated: id(K.vehicle, 5) },
  driver: { d1: id(K.driver, 1), d2: id(K.driver, 2) },
  rate: { r1a: id(K.rate, 1), r1b: id(K.rate, 2), r2a: id(K.rate, 3), bA: id(K.rate, 4), fixA: id(K.rate, 5) },
  pump: { sample: id(K.pump, 1) },
  trip: { lrA: id('70000000', 1), lrB: id('70000000', 2), clientB: id('70000000', 3) },
  hardLr: { lrA: 'HARD-2027-001', lrB: 'HARD-2027-002', clientB: 'HARD-2027-003' },
  /** all fixture login emails use the reserved .test TLD */
  email: (code: string) => `${code}@example.test`,
};

async function actorFor(db: pg.Client, orgId: string, employeeId: string): Promise<Actor> {
  return loadActor(db as any, employeeId);
}

/** Runs in one transaction as the owner role; business writes go through the same services the UI uses, under the right role. */
export async function seedFixtures(url: string, opts: { force?: boolean; phase3?: 'delivered' | 'full' } = {}): Promise<{ skipped: boolean }> {
  const db = new pg.Client({ connectionString: url });
  pg.types.setTypeParser(1082, (v: string) => v);
  await db.connect();
  try {
    const exists = (await db.query('select 1 from organisations where id=$1', [FIX.orgA])).rowCount;
    if (exists && !opts.force) return { skipped: true };
    await db.query('begin');
    for (const [oid, code, name] of [[FIX.orgA, 'ADV', 'Advay Corporation (synthetic)'], [FIX.orgB, 'OTH', 'Other Organisation (synthetic)']] as const)
      await db.query('insert into organisations (id, code, name) values ($1,$2,$3)', [oid, code, name]);

    // Administrators are bootstrapped here (and by scripts/grant-admin.ts); they cannot be granted via the employee form.
    const bootstrap = async (org: string, eid: string, code: string, email: string, name: string) => {
      await db.query('insert into employees (id, org_id, code, work_email, full_name) values ($1,$2,$3,$4,$5)', [eid, org, code, FIX.email(email), name]);
      await db.query(`insert into employee_access_revisions (org_id, employee_id, seq, role, status, effective_from, reason) values ($1,$2,1,'administrator','active','2020-01-01T00:00:00Z','bootstrap')`, [org, eid]);
    };
    await bootstrap(FIX.orgA, FIX.emp.asha, 'ADM001', 'asha', 'Asha Admin');
    await bootstrap(FIX.orgB, FIX.emp.bela, 'ADM900', 'bela', 'Bela Admin (Org B)');
    await db.query(`select set_config('app.org_id', $1, true)`, [FIX.orgA]);
    const asha = await actorFor(db, FIX.orgA, FIX.emp.asha);

    const emp = (e: any) => createEmployee(db as any, asha, { effective_from: '2020-01-01T00:00', ...e });
    await emp({ id: FIX.emp.omar, code: 'OPS001', work_email: FIX.email('omar'), full_name: 'Omar Operations', mobile: '9000000001', department: 'Operations', designation: 'Executive', role: 'operations_executive', status: 'active' });
    await emp({ id: FIX.emp.hari, code: 'OPS002', work_email: FIX.email('hari'), full_name: 'Hari Head', mobile: '9000000002', department: 'Operations', designation: 'Head', role: 'operations_head', status: 'active' });
    await emp({ id: FIX.emp.finch, code: 'FIN001', work_email: FIX.email('finch'), full_name: 'Finch Finance', mobile: '9000000003', department: 'Finance', designation: 'Head', role: 'finance_head', status: 'active', finance_direct_limit: '6000.00' });
    await emp({ id: FIX.emp.casey, code: 'FIN002', work_email: FIX.email('casey'), full_name: 'Casey Checker', mobile: '9000000004', department: 'Finance', designation: 'Checker', role: 'finance_head', status: 'active' });
    await emp({ id: FIX.emp.ines, code: 'INV001', work_email: FIX.email('ines'), full_name: 'Ines Invoicing', mobile: '9000000005', department: 'Billing', designation: 'Executive', role: 'invoicing', status: 'active' });
    await emp({ id: FIX.emp.exec_future, code: 'OPS099', work_email: FIX.email('future'), full_name: 'Future Executive', role: 'operations_executive', status: 'active', effective_from: '2099-01-01T00:00' });

    // Org B (isolation fixtures)
    await db.query(`select set_config('app.org_id', $1, true)`, [FIX.orgB]);
    const bela = await actorFor(db, FIX.orgB, FIX.emp.bela);
    await createEmployee(db as any, bela, { id: FIX.emp.bina, code: 'INV900', work_email: FIX.email('bina'), full_name: 'Bina Invoicing (Org B)', role: 'invoicing', status: 'active', effective_from: '2020-01-01T00:00' });
    const bina = await actorFor(db, FIX.orgB, FIX.emp.bina);
    await createRecord(db as any, bina, 'client', { name: 'OtherCo', bill_format: 'standard', credit_days: '15', credit_start: 'invoice_submission', pod_mode: 'soft', revenue_mode: 'contract_rate' }, { fixedId: FIX.client.otherCo });

    await db.query(`select set_config('app.org_id', $1, true)`, [FIX.orgA]);
    const hari = await actorFor(db, FIX.orgA, FIX.emp.hari);
    const ines = await actorFor(db, FIX.orgA, FIX.emp.ines);
    const finch = await actorFor(db, FIX.orgA, FIX.emp.finch);
    const D = db as any;

    // --- Places and routes (Operations Head) ---
    const place = (k: keyof typeof FIX.place, name: string, state: string, allowed_as: string) => createRecord(D, hari, 'place', { name, state, allowed_as }, { fixedId: FIX.place[k] });
    await place('delhi', 'Delhi', 'Delhi', 'both'); await place('jaipur', 'Jaipur', 'Rajasthan', 'destination');
    await place('ludhiana', 'Ludhiana', 'Punjab', 'origin'); await place('chandigarh', 'Chandigarh', 'Chandigarh', 'both');
    const route = (k: keyof typeof FIX.route, name: string, o: string, d: string, extra: any = {}) => createRecord(D, ines, 'route', { name, origin_place_id: o, destination_place_id: d, approval_region: 'North', approval_location: 'Delhi', ...extra }, { fixedId: FIX.route[k] });
    await route('r1', 'R1', FIX.place.delhi, FIX.place.jaipur, { distance_km: '280', transit_days: '2', pod_days: '3', default_consignee: 'BuildCo Jaipur Site' });
    await route('r2', 'R2', FIX.place.ludhiana, FIX.place.delhi, { distance_km: '310', transit_days: '2', pod_days: '3' });
    await route('r3', 'R3', FIX.place.delhi, FIX.place.chandigarh, { distance_km: '250', transit_days: '1', pod_days: '5' });

    // --- Clients (Invoicing) ---
    await createRecord(D, ines, 'client', {
      name: 'BuildCo', bill_format: 'standard', gstin: '07AAAAB0001C1Z5', address: '1 Synthetic Road, New Delhi', client_type: 'Infrastructure', billing_contact: 'Billing Desk', whatsapp_number: '9000000101',
      credit_days: '30', credit_start: 'invoice_submission', pod_mode: 'hard', pod_days: '3', default_advance_pct: '75', revenue_mode: 'contract_rate',
      mandatory_fields: { driver: true, consignee_address: true, goods_invoice_number: true, goods_invoice_date: true, eway_bill: true },
    }, { fixedId: FIX.client.buildco });
    await createRecord(D, ines, 'client', {
      name: 'Client B', bill_format: 'standard', gstin: '07AAAAB0002C1Z4', address: '2 Synthetic Lane, New Delhi', client_type: 'Retail', billing_contact: 'AP Team', whatsapp_number: '9000000102',
      credit_days: '30', credit_start: 'invoice_submission', pod_mode: 'soft', pod_days: '7', revenue_mode: 'contract_rate', mandatory_fields: {},
    }, { fixedId: FIX.client.clientB });

    // Manager North and Invoicing-scoped-to-Client-B (need clients to exist)
    await emp({ id: FIX.emp.north, code: 'MGR001', work_email: FIX.email('north'), full_name: 'Manager North', mobile: '9000000006', department: 'Operations', designation: 'Manager', role: 'operations_manager', status: 'active', manager_scope_type: 'region', manager_scope_value: 'North', assigned_client_ids: [FIX.client.buildco] });
    await emp({ id: FIX.emp.manager_south, code: 'MGR002', work_email: FIX.email('south'), full_name: 'Manager South', role: 'operations_manager', status: 'active', manager_scope_type: 'region', manager_scope_value: 'South' });
    await emp({ id: FIX.emp.rohan, code: 'INV002', work_email: FIX.email('rohan'), full_name: 'Rohan Invoicing (Client B only)', role: 'invoicing', status: 'active', assigned_client_ids: [FIX.client.clientB] });

    // --- Vendors (Invoicing registers; placement and bank via their own actions) ---
    const gst = (n: number) => ({ gst_registered: true, gstin: `07AAAAV000${n}C1Z${n}`, gst_registration_date: '2020-04-01', gst_billing: true, gst_effective_from: '2020-04-01T00:00', trade_name: `Trade ${n}` });
    for (const name of ['Truck 20ft', 'Truck']) await createRecord(D, hari, 'truck_type', { name });
    await createRecord(D, ines, 'business_type', { name: 'Cement' });
    const vendor = (k: keyof typeof FIX.vendor, name: string, code: string, extra: any) => createRecord(D, ines, 'vendor', { name, supplier_code: code, state: 'Delhi', mobile: '9000000200', email: `${code.toLowerCase()}@example.test`, contact_person: 'Synthetic Contact', ...extra }, { fixedId: FIX.vendor[k] });
    await vendor('roadFleet', 'RoadFleet', 'SUP-001', { ...gst(1), tds_pct: '2' });
    await vendor('fixedFleet', 'FixedFleet', 'SUP-002', { ...gst(2), tds_pct: '2' });
    await vendor('suspendedFleet', 'SuspendedFleet', 'SUP-003', { ...gst(3), tds_pct: '1' });
    await vendor('unregFleet', 'WheelsUnreg', 'SUP-004', { gst_registered: false });
    // approval needs verified KYC; the synthetic vendors have no documents, so the status is set for the approval and put back
    for (const v of [FIX.vendor.roadFleet, FIX.vendor.fixedFleet, FIX.vendor.suspendedFleet, FIX.vendor.unregFleet]) {
      await D.query(`update vendors set kyc_status='verified' where id=$1`, [v]); await setPlacement(D, hari, v, 'approved'); await D.query(`update vendors set kyc_status='pending' where id=$1`, [v]);
    }
    await setPlacement(D, hari, FIX.vendor.suspendedFleet, 'suspended', 'Fixture: suspended for eligibility tests');
    for (const [v, n] of [[FIX.vendor.roadFleet, '000011110001'], [FIX.vendor.fixedFleet, '000011110002']] as const)
      await saveBank(D, finch, { vendor_id: v, account_holder: 'Placeholder Holder', account_number: n, ifsc: 'TEST0000001', bank_name: 'Placeholder Bank', account_type: 'current' });

    // --- Drivers and vehicles (Operations Head) ---
    await createRecord(D, hari, 'driver', { name: 'Driver One', phone: '9000000301', vendor_id: FIX.vendor.roadFleet }, { fixedId: FIX.driver.d1 });
    await createRecord(D, hari, 'driver', { name: 'Driver Two', phone: '9000000302' }, { fixedId: FIX.driver.d2 });
    const veh = (k: keyof typeof FIX.vehicle, number: string, vendor: string, till: string, extra: any = {}) =>
      createRecord(D, hari, 'vehicle', { number, primary_vendor_id: vendor, vehicle_type: 'Truck 20ft', rated_tonnes: '10', insurance_valid_to: till, permit_valid_to: till, fitness_valid_to: till, ...extra }, { fixedId: FIX.vehicle[k] });
    await veh('v1', 'DL01AB0001', FIX.vendor.roadFleet, '2027-01-31', { default_driver_id: FIX.driver.d1 });
    await veh('vFix', 'DL01FX0002', FIX.vendor.fixedFleet, '2027-12-31', { fixed_vehicle: true });
    await veh('vExpired', 'DL01EX0003', FIX.vendor.roadFleet, '2026-11-30');
    await veh('vSuspended', 'DL01SU0004', FIX.vendor.suspendedFleet, '2027-12-31');
    await veh('vAllocated', 'DL01AL0005', FIX.vendor.unregFleet, '2027-12-31', { allocated_by_other: true, allocating_vendor_id: FIX.vendor.roadFleet });

    // --- Rates (the Administrator, because they carry the vendor's side) ---
    const rate = (k: keyof typeof FIX.rate, r: any, supersedes?: string) => createRecord(D, asha, 'rate_line', { business_type: 'Cement', vehicle_type: 'Truck 20ft', ...r }, { fixedId: FIX.rate[k], supersedes });
    await rate('r1a', { line_ref: 'R1-A', signed_ref: 'AGR-BUILDCO-2027', client_id: FIX.client.buildco, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, vendor_id: FIX.vendor.roadFleet, business_model: 'fixed_term', billing_basis: 'per_trip',
      applicable_from: '2027-01-01', activation_at: '2026-12-01T00:00', revenue_paise: '12000', vendor_payable_paise: '10000', advance_override_pct: '70', invoice_prep_days: '5' });
    await rate('r1b', { line_ref: 'R1-B', signed_ref: 'AGR-BUILDCO-2027', client_id: FIX.client.buildco, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, vendor_id: FIX.vendor.roadFleet, business_model: 'fixed_term', billing_basis: 'per_trip',
      applicable_from: '2027-02-01', activation_at: '2027-02-01T09:00', revenue_paise: '13000', vendor_payable_paise: '10000', advance_override_pct: '70', invoice_prep_days: '5' }, FIX.rate.r1a);
    await rate('r2a', { line_ref: 'R2-A', signed_ref: 'AGR-BUILDCO-2027', client_id: FIX.client.buildco, origin_place_id: FIX.place.ludhiana, destination_place_id: FIX.place.delhi, vendor_id: FIX.vendor.roadFleet, business_model: 'fixed_term', billing_basis: 'per_trip',
      applicable_from: '2027-01-01', applicable_to: '2027-12-31', activation_at: '2026-12-01T00:00', revenue_paise: '8000', vendor_payable_paise: '6000', advance_override_pct: '90' });
    await rate('bA', { line_ref: 'B-A', signed_ref: 'AGR-CLIENTB-2027', client_id: FIX.client.clientB, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.chandigarh, vendor_id: FIX.vendor.roadFleet, business_model: 'flexible_per_tonne', advance_category: 'non_cement',
      applicable_from: '2027-01-01', activation_at: '2026-12-01T00:00', customer_rate_per_tonne_paise: '800', vendor_rate_per_tonne_paise: '600' });
    await rate('fixA', { line_ref: 'FIX-A', signed_ref: 'AGR-BUILDCO-FIX-2027', client_id: FIX.client.buildco, vehicle_id: FIX.vehicle.vFix, vendor_id: FIX.vendor.fixedFleet, business_model: 'monthly_rental',
      applicable_from: '2027-02-01', applicable_to: '2027-02-14', activation_at: '2026-12-01T00:00', vendor_rent_paise: '28000', vendor_maint_per_km_paise: '5', proration_basis: 'calendar_days',
      onboarding_recovery_terms: 'Fixture: none (monthly costing is Phase 4)' });
    // Fixture rates are approved by Finance (a different person from the Invoicing user who keyed them).
    await D.query(`update rate_lines set approval_status='approved', approved_by=$1, approved_at=now()`, [FIX.emp.finch]);

    // --- Fuel (Operations Head submits, Finance reviews) and petrol pump (Finance) ---
    await createRecord(D, finch, 'petrol_pump', { name: 'Sample Fuel Station', location: 'Delhi', state: 'Delhi', discount_paise: '1.50' }, { fixedId: FIX.pump.sample });
    const d1 = await submitDiesel(D, hari, { rate_date: '2027-01-10', location: 'Delhi', state: 'Delhi', rate: '92.37' });
    await reviewDiesel(D, finch, d1.id, 'approved');
    await submitDiesel(D, hari, { rate_date: '2027-01-12', location: 'Delhi', state: 'Delhi', rate: '93.10' });

    await submitDiesel(D, hari, { rate_date: '2027-01-29', location: 'Delhi', state: 'Delhi', rate: '95.00' }).then((r) => reviewDiesel(D, finch, r.id, 'approved'));
    await addPumpDiscount(D, finch, FIX.pump.sample, { effective_from: '2027-01-01', discount: '2.00', reason: 'fixture' }, new Date('2026-12-01T00:00:00Z'));

    // --- Workflow settings (Administrator) ---
    await saveSettings(D, asha, 'lr_numbering', { lr_prefix: 'TD', sequence_mode: 'continuous', digits: 6, start_seq: 1 }, { effectiveFromIst: '2020-01-01T00:00', reason: 'fixture' });
    await saveSettings(D, asha, 'advance_policy', { cement_pct: '70', non_cement_pct: '90', trip_limit: '6000', pump_rate_gate: 'off' }, { effectiveFromIst: '2020-01-01T00:00', reason: 'fixture (per-trip approval limit 6,000; pump-rate gate off so dated diesel fixtures stay exact)' });
    // Q1: Omar's reporting manager is North. (Q5 pump-rate gate is switched off in fixtures and tested separately.)
    await db.query(`insert into reporting_managers (org_id, employee_id, manager_id) values ($1,$2,$3)`, [FIX.orgA, FIX.emp.omar, FIX.emp.north]);
    await saveSettings(D, asha, 'pod_invoicing', { default_pod_days: 7, default_client_gst_pct: '18' }, { effectiveFromIst: '2020-01-01T00:00', reason: 'fixture (synthetic GST assumption)' });
    await db.query(`select set_config('app.org_id', $1, true)`, [FIX.orgA]);
    await seedPhase2(D);
    await seedPhase3(D, opts.phase3 ?? 'delivered');
    await db.query('commit');
    return { skipped: false };
  } catch (e) {
    await db.query('rollback').catch(() => {});
    throw e;
  } finally { await db.end(); }
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF synthetic odometer\n');
/** Phase 2 linkage fixtures: LR-A (paid synthetic advance), LR-B (approved advance, ready for a sheet), a Client B per-tonne trip (issued, no advance yet), V-FIX readings. */
async function seedPhase2(D: any) {
  const A = (e: string) => loadActor(D, e);
  const omar = await A(FIX.emp.omar), north = await A(FIX.emp.north), hari = await A(FIX.emp.hari), finch = await A(FIX.emp.finch), casey = await A(FIX.emp.casey), asha = await A(FIX.emp.asha);
  const base = { transit_days: '2', trip_date: '2027-01-29', consignee: 'BuildCo Jaipur Site', vehicle_id: FIX.vehicle.v1, driver_id: FIX.driver.d1, category: null, vehicle_busy_reason: 'Synthetic fixture: the truck runs several trips' };
  const issueTrip = async (fixedId: string, { charges, ...input }: any, reviewer = north) => {
    await saveRequisition(D, omar, input, { fixedId });
    if (charges) await D.query('update trips set charges=$2 where id=$1', [fixedId, charges]); // the approver's figures; keying them on the approval would also raise the advance, which LR-A does by hand below
    await submitRequisition(D, omar, fixedId); await reviewRequisition(D, reviewer, fixedId, 'approve');
    await submitTrip(D, omar, fixedId); return reviewTrip(D, hari, fixedId, 'approve');
  };
  const buildco = { ...base, client_id: FIX.client.buildco, extra: { consignee_address: '9 Synthetic Site Rd, Jaipur', goods_invoice_number: 'INV-SYN-001', goods_invoice_date: '2027-01-28', eway_bill: '123456789012', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' } };
  await issueTrip(FIX.trip.lrA, { ...buildco, hard_lr_ref: FIX.hardLr.lrA, route_id: FIX.route.r1, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.jaipur, tonnes: '10', charges: { unloading: '50000', 'claim.unloading': '50000' }, goods: [{ description: 'Cement bags (synthetic)', packages: '200', gross_kg: '10200', net_kg: '10000' }] });
  await issueTrip(FIX.trip.lrB, { ...buildco, hard_lr_ref: FIX.hardLr.lrB, route_id: FIX.route.r2, origin_place_id: FIX.place.ludhiana, destination_place_id: FIX.place.delhi, tonnes: '10' });
  await issueTrip(FIX.trip.clientB, { ...base, client_id: FIX.client.clientB, hard_lr_ref: FIX.hardLr.clientB, route_id: FIX.route.r3, origin_place_id: FIX.place.delhi, destination_place_id: FIX.place.chandigarh, tonnes: '10', category: 'non_cement', extra: { shipment_ref: 'SHIP-SYN-9', container_number: 'CONT-1', seal_number: 'SEAL-1', gate_in: '2027-01-20T09:00', gate_out: '2027-01-20T11:00' } }, asha); // Manager North is scoped to BuildCo, so the Operations Head reviews Client B

  // LR-A: Rs 7,000 advance, above Finance's Rs 6,000 limit: Finance -> Manager -> Administrator -> Finance, checked sheet, one synthetic Rs 4,150 payment.
  const adv = await saveAdvance(D, hari, FIX.trip.lrA, { diesel_litres: '30.00', pump_id: FIX.pump.sample, cash_trf: '3000', fastag: '500', unloading: '500', bhatta: '150' });
  await submitAdvance(D, hari, adv.id);
  await financeDecide(D, finch, adv.id, 'escalate', 'Above direct limit'); await managerDecide(D, north, adv.id, 'approve'); await adminDecide(D, asha, adv.id, 'approve'); await financeDecide(D, casey, adv.id, 'accept');
  const batch = await createBatch(D, finch, { sheetDate: '2027-01-29', advanceIds: [adv.id] }, new Date('2027-01-29T04:00:00Z'));
  await verifyBatch(D, casey, batch.id, 'verify');
  await recordPayment(D, finch, batch.id, { vendorId: FIX.vendor.roadFleet, utr: 'SYNTHUTR0001', paidOn: istDate(new Date()), amount: '4150.00' }, new Date());
  // LR-B: Rs 5,400 (90% of Rs 6,000), within Finance's direct limit, accepted and waiting for a sheet.
  const advB = await saveAdvance(D, hari, FIX.trip.lrB, { cash_trf: '5400' });
  await submitAdvance(D, hari, advB.id); await financeDecide(D, finch, advB.id, 'accept');

  // Fixed vehicle V-FIX: 10,000 -> 10,300 = 300 km with both proofs.
  const proof = (n: string) => ({ filename: n, bytes: PDF });
  await recordReading(D, omar, { vehicleId: FIX.vehicle.vFix, date: '2027-02-02', openingKm: '10000', closingKm: '10300', openingProof: proof('open.pdf'), closingProof: proof('close.pdf') }, new Date('2027-02-03T06:00:00Z'));
}

const D_ = (d: string, t = '05:00') => new Date(`${d}T${t}:00Z`);
/** Phase 3 fixtures. 'delivered': the three issued LRs are delivered (POD still to do). 'full': the worked example is carried through to a part-paid invoice. */
async function seedPhase3(D: any, mode: 'delivered' | 'full') {
  const A = (e: string) => loadActor(D, e);
  const finch = await A(FIX.emp.finch), casey = await A(FIX.emp.casey), ines = await A(FIX.emp.ines), hari = await A(FIX.emp.hari), asha = await A(FIX.emp.asha);
  // Billing Settings (P3-07): three separate series. Prefixes are synthetic examples, not the owner's real format.
  await saveSettings(D, asha, 'billing', { invoice_prefix: 'INV', invoice_start: '1', credit_prefix: 'CN', debit_prefix: 'DN', note_start: '1' }, { reason: 'fixture' });
  // P3-01: the Billing Executive (Invoicing) records actual delivery.
  await recordDelivery(D, ines, FIX.trip.lrA, { delivered_at: '2027-02-01T10:00' }, D_('2027-02-10'));
  await recordDelivery(D, ines, FIX.trip.lrB, { delivered_at: '2027-02-02T09:30' }, D_('2027-02-10'));
  await recordDelivery(D, ines, FIX.trip.clientB, { delivered_at: '2027-02-02T11:00' }, D_('2027-02-10'));
  if (mode === 'delivered') return;
  const proof = (id: string, n: string) => saveAttachment(D, ines, { ownerType: 'trip', ownerId: id, kind: 'pod', filename: n, bytes: PDF });
  // LR-A (hard POD, due 4 Feb): a soft proof on 3 Feb is insufficient; the physical POD on 8 Feb is late and carries the LR into February.
  await proof(FIX.trip.lrA, 'pod-soft.pdf');
  await recordPod(D, ines, FIX.trip.lrA, { reference: 'POD-A-SOFT', received_date: '2027-02-03', soft_copy: true }, D_('2027-02-03'));
  await recordPod(D, ines, FIX.trip.lrA, { reference: 'POD-A-HARD', received_date: '2027-02-03', soft_copy: true, physical_received_date: '2027-02-08' }, D_('2027-02-08'));
  await reviewPod(D, ines, FIX.trip.lrA, 'accept', '', { acceptedDate: '2027-02-08' }, D_('2027-02-08'));
  await recordPod(D, ines, FIX.trip.lrB, { reference: 'POD-B-HARD', physical_received_date: '2027-02-04' }, D_('2027-02-04'));
  await reviewPod(D, ines, FIX.trip.lrB, 'accept', '', { acceptedDate: '2027-02-04' }, D_('2027-02-04'));
  // Client B (soft, 7 days): reference, date and a private proof.
  await proof(FIX.trip.clientB, 'pod-b.pdf');
  await recordPod(D, ines, FIX.trip.clientB, { reference: 'POD-CB-1', received_date: '2027-02-05', soft_copy: true }, D_('2027-02-05'));
  await reviewPod(D, ines, FIX.trip.clientB, 'accept', '', { acceptedDate: '2027-02-05' }, D_('2027-02-05'));
  // LR-A adjustments (Billing enters, Finance verifies): extra client charge 1,000 + vendor charge 300; damage with a 500 vendor recovery and a separate 500 client credit.
  const extra = await proposeAdjustment(D, hari, FIX.trip.lrA, { category: 'detention', client_effect: 'charge', client_amount: '1000', vendor_effect: 'charge', vendor_amount: '300', payer: 'company', liable: 'client', reason: 'Detention at site (synthetic)', request_key: 'fx-extra' });
  await reviewAdjustment(D, finch, extra.id, 'approve', '', { basis: 'client_approval', ref: 'CLIENT-MAIL-SYN-1' });
  const dmg = await proposeAdjustment(D, ines, FIX.trip.lrA, { category: 'damage', client_effect: 'credit', client_amount: '500', vendor_effect: 'recovery', vendor_amount: '500', payer: 'vendor', liable: 'vendor', reason: 'Damaged bags (synthetic)', evidence_ref: 'DMG-SYN-1', request_key: 'fx-damage' });
  await reviewAdjustment(D, finch, dmg.id, 'approve');
  // LR-B's accepted advance is paid before it is invoiced: an unpaid required advance blocks invoicing.
  const advB = (await D.query('select id from advances where trip_id=$1', [FIX.trip.lrB])).rows[0];
  const sheetB = await createBatch(D, finch, { sheetDate: '2027-02-05', advanceIds: [advB.id] }, D_('2027-02-05')); await verifyBatch(D, casey, sheetB.id, 'verify');
  await recordPayment(D, finch, sheetB.id, { vendorId: FIX.vendor.roadFleet, utr: 'SYNTHUTR0002', paidOn: istDate(new Date()), amount: '5400.00' }, new Date());
  // One draft is rejected and releases the LR; the real invoice is LR-A + LR-B (12,500 + 8,000 + 1,000 = 21,500 base).
  const bad = await createInvoice(D, ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-09', trip_ids: [FIX.trip.lrA] }, D_('2027-02-09'));
  await rejectInvoice(D, casey, bad.id, 'Synthetic rejection: LR-B belongs on the same invoice');
  const inv = await createInvoice(D, ines, { client_id: FIX.client.buildco, invoice_date: '2027-02-10', trip_ids: [FIX.trip.lrA, FIX.trip.lrB] }, D_('2027-02-10'));
  await approveInvoice(D, casey, inv.id, D_('2027-02-10'));
  // P3-09: sent on 10 Feb; the client recorded it on 12 Feb; 30 calendar days later is 14 Mar 2027.
  await submitInvoice(D, ines, inv.id, { submitted_on: '2027-02-10', channel: 'email', reference: 'MAIL-SYN-1' }, D_('2027-02-10'));
  await recordClientDate(D, ines, inv.id, '2027-02-12', '', D_('2027-02-12'));
  await postAdjustmentCredit(D, finch, dmg.id, { note_date: '2027-02-15' }, D_('2027-02-15'));
  await recordReceipt(D, finch, { client_id: FIX.client.buildco, received_date: '2027-02-20', bank: '20000', tds: '1000', bank_ref: 'SYNTH-BANK-0001', tds_ref: 'TDS-SYN-0001', request_key: 'fixture-rcpt-1', allocations: [{ invoice_id: inv.id, bank: '20000', tds: '1000' }] }, D_('2027-02-20'));
}
