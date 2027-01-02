import type { Db } from './db';
import { AppError, forbidden } from './errors';
import { OPENS } from './access-matrix';

export const ROLES = ['administrator', 'operations_executive', 'operations_manager', 'operations_head', 'finance_head', 'finance_executive', 'invoicing'] as const;
export type Role = (typeof ROLES)[number];
/** Roles assignable on the employee form. Administrator is managed separately (grant-admin script). */
export const SELECTABLE_ROLES: Role[] = ['operations_executive', 'operations_manager', 'operations_head', 'finance_head', 'finance_executive', 'invoicing'];
export const ROLE_LABEL: Record<Role, string> = {
  administrator: 'Administrator', operations_executive: 'Operations Executive', operations_manager: 'Operations Manager',
  operations_head: 'Operations Head', finance_head: 'Finance Head', finance_executive: 'Finance Executive', invoicing: 'Invoicing',
};

const ALL: Role[] = [...ROLES];
/**
 * Ability -> roles. Source: PHASE_01_PERMISSIONS_BASELINE.md (prototype worker/access.mjs). Anything absent is denied.
 * Reads and edit-request creation are decisions D-01/D-02 in docs/decisions.md (not in the baseline).
 */
export const ABILITIES = {
  'master.read': ALL,
  // Seeing each area is its own switch. They start on for the jobs that always saw them; switched off, nothing on that screen works either (OPENS).
  'trip.view': ALL, 'client.view': ALL, 'vendor.view': ALL, 'vehicle.view': ALL, 'place.view': ALL, 'diesel.view': ALL,
  'rate.view': ['invoicing', 'finance_head', 'finance_executive', 'operations_head', 'administrator'],
  'client.write': ['invoicing'],
  'vendor.write': ['invoicing'],
  'rate.write': ['invoicing'],
  'place.write': ['operations_head'],
  'driver.write': ['operations_head'],
  'vehicle.write': ['operations_head'],
  'petrol_pump.write': ['finance_head'],
  'vendor.placement.set': ['operations_head', 'finance_head', 'administrator'],
  'vendor.bank.write': ['finance_head'],
  'vendor.bank.reveal': ['finance_head', 'administrator'], // owner decision: Administrator may see account numbers
  'vendor.kyc.set': ['finance_head'], // owner decision: Finance verifies KYC
  'rate.approve': ['finance_head', 'administrator'], // owner decision: Invoicing keys rates, Finance/Administrator approve
  'import.history': ['finance_head', 'administrator'], // old trips and opening balances; opening balances are committed by Finance only
  'import.approve': ['finance_head'], // owner decision: Invoicing CSV uploads are approved by Finance
  // Adding is its own switch (same defaults as editing). Deleting is the Administrator's until switched on for someone.
  'client.add': ['invoicing'], 'vendor.add': ['invoicing'], 'rate.add': ['invoicing'],
  'place.add': ['operations_head'], 'driver.add': ['operations_head'], 'vehicle.add': ['operations_head'], 'petrol_pump.add': ['finance_head'],
  'client.delete': [], 'vendor.delete': [], 'rate.delete': [], 'place.delete': [], 'driver.delete': [], 'vehicle.delete': [], 'petrol_pump.delete': [],
  'employee.manage': ['administrator'],
  'workflow.write': ['administrator'],
  'work.assign': ['operations_head', 'administrator'],
  'editrequest.create': ALL,
  'editrequest.decide': ['operations_head', 'administrator'],
  'diesel.submit': ['operations_executive', 'operations_manager', 'operations_head'], // Q5: Operations Executive enters daily pump rates
  'diesel.review': ['finance_head', 'administrator'], // Finance approves; Admin when Finance entered it (submitter never reviews own)
  // Phase 2 (from "Rules used by later phases" in the baseline; anything not listed stays denied, see decisions D-P2-*)
  'trip.create': ['operations_executive', 'operations_manager', 'operations_head', 'invoicing', 'administrator'], // Q1: Executives, Operations Head and Admin create trips
  'trip.submit': ['operations_executive', 'operations_manager', 'operations_head', 'invoicing', 'administrator'],
  'trip.review': ['operations_manager', 'operations_head', 'administrator'], // plus scope (managerInScope) and maker/reviewer separation
  'trip.missing.head': ['operations_head'],
  'trip.missing.final': ['finance_head'],
  'trip.payments.view': ['operations_manager', 'operations_head', 'finance_head', 'finance_executive', 'invoicing', 'administrator'], // trip price, UTR and vendor balance on the trip
  'trip.cost.view': ['operations_manager', 'operations_head', 'finance_head', 'finance_executive', 'administrator'], // vendor cost, charges and margin on a trip: never Operations Executives or Invoicing
  'trip.financials.view': ['finance_head', 'administrator', 'invoicing', 'operations_head', 'finance_executive'],
  'trip.evidence': ['operations_executive', 'operations_manager', 'operations_head', 'invoicing', 'administrator'],
  'advance.request': ['operations_manager', 'operations_head'], // the amounts are the vendor cost, so whoever enters that
  'advance.view': ['finance_head', 'administrator', 'operations_manager', 'operations_head', 'finance_executive'],
  'advance.finance': ['finance_head'],
  'advance.manager': ['operations_manager'],
  'advance.admin': ['administrator'],
  'advance.prepare': ['finance_head', 'finance_executive'],
  'advance.verify': ['finance_head'],
  'advance.utr': ['finance_head', 'finance_executive'],
  'advance.payee': ['finance_head', 'finance_executive'], // D-P2-02: Finance chooses the advance beneficiary
  'fixed.amount': ['finance_head'], // P2-02: Finance approves the vendor amount of a fixed LR
  'trip.cap.exception': ['administrator'], // D-P2-03: only Admin approves cost above the base-freight cap
  'trip.cancel.approve': ['administrator'], // owner decision: only Admin cancels an issued LR
  'fy.close': ['finance_head'], // invoice and note numbering restart after Finance closes the year
  'reading.record': ['operations_executive', 'operations_head'],
  // Phase 3. New actions stay inside the ceiling of existing scoped roles until the owner grants more (D-P3-01).
  'delivery.record': ['invoicing', 'administrator'], // P3-01: Billing records actual delivery
  'pod.record': ['invoicing', 'administrator'],
  'pod.review': ['invoicing', 'administrator'], // P3-03: Billing records and accepts the POD
  'correction.request': ['invoicing', 'administrator'],
  'correction.decide': ['finance_head', 'administrator'], // P3-01: restricted corrections follow the Finance approval rule
  'adjustment.propose': ['invoicing', 'operations_manager', 'operations_head', 'administrator'], // Invoicing enters the client's side; a charge by the vendor also needs trip.cost.view
  'adjustment.review': ['finance_head'], // Finance verifies against contract or client approval
  'adjustment.admin': ['administrator'], // Admin approves extras the client will not reimburse
  'adjustment.pay': ['finance_head', 'finance_executive'],
  'client.gst.set': ['finance_head', 'administrator'],
  'invoice.view': ['invoicing', 'finance_head', 'administrator', 'finance_executive'],
  'invoice.create': ['invoicing'],
  'invoice.approve': ['finance_head', 'administrator'],
  'invoice.submit': ['invoicing'],
  'invoice.duedate': ['finance_head', 'administrator'],
  'receipt.record': ['finance_head', 'finance_executive'],
  'receipt.reverse.request': ['finance_head'],
  'receipt.reverse.approve': ['administrator'],
  'note.propose': ['invoicing'],
  'note.review': ['finance_head', 'administrator'],
  'followup.write': ['invoicing', 'finance_head', 'finance_executive'],
  'report.counts': ['finance_head', 'administrator', 'invoicing', 'operations_head', 'operations_manager', 'finance_executive'],
  'report.money': ['finance_head', 'administrator', 'invoicing', 'finance_executive'],
  'report.export': ['finance_head', 'administrator', 'invoicing', 'finance_executive'], // viewing and exporting are granted separately
  'report.vendor_payments': ['finance_head', 'administrator', 'finance_executive'],
  // Phase 4A vendor settlement: Billing prepares, Finance approves, pays and verifies GST. Administrator may view.
  'settlement.view': ['invoicing', 'finance_head', 'administrator', 'finance_executive'],
  'settlement.prepare': ['invoicing', 'finance_head', 'finance_executive'],
  'settlement.approve': ['finance_head'],
  'settlement.pay': ['finance_head', 'finance_executive'],
  'settlement.hold': ['finance_head'],
  'settlement.month_close': ['finance_head'],
  'vendor.onboarding_advance': ['finance_head', 'finance_executive'],
  'vendor.onboarding_advance.approve': ['finance_head', 'administrator'],
  // Phase 4B: overdue alerts and the archive workflow
  // Phase 4C: file generation is Finance only; Admin can view batches and exports but never downloads account numbers.
  'bank.view': ['finance_head', 'administrator', 'finance_executive'], 'bank.prepare': ['finance_head', 'finance_executive'], 'bank.approve': ['finance_head'], 'bank.download': ['finance_head', 'finance_executive'], 'tally.approve': ['finance_head', 'administrator'], 'tally.view': ['finance_head', 'administrator', 'finance_executive'], 'tally.export': ['finance_head', 'finance_executive'],
  'overdue.vendor': ['finance_head', 'administrator', 'finance_executive'], // the vendor overdue queue (popup, counts, list, API, export); Billing keeps settlement.view/prepare for the settlement itself
  'overdue.acknowledge': ['finance_head', 'administrator'], // acknowledging keeps the item visible as overdue; only a linked resolution clears it
  'resolution.propose': ['finance_head'],
  'resolution.approve': ['administrator'],
  'archive.prepare': ['finance_head', 'administrator'],
  'archive.verify': ['finance_head'],
  'archive.approve_removal': ['administrator'],
  'report.margin': ['finance_head', 'administrator'], // P3-16: sensitive margin and vendor-payment views carry their own grant
  'reading.view': ['operations_executive', 'operations_manager', 'operations_head', 'administrator', 'finance_head', 'finance_executive'],
} as const satisfies Record<string, readonly Role[]>;
export type Ability = keyof typeof ABILITIES;

export interface Actor {
  employeeId: string;
  orgId: string;
  role: Role;
  status: 'active' | 'inactive';
  effectiveFrom: Date | null;
  assignedClientIds: string[];
  managerScopeType: 'all' | 'client' | 'region' | 'location' | null;
  managerScopeValue: string | null;
  financeLimitPaise: bigint | null;
  /** Differences from the code defaults: the role's preset changes, then this person's own exceptions (the person wins). */
  overrides?: Record<string, boolean>;
}

/** Loads the access revision effective at `at` (default now). Called on every backend action so revocation is immediate. */
export async function loadActor(db: Db, employeeId: string, at?: Date): Promise<Actor> {
  const r = await db.query(
    `select e.id, e.org_id, a.role, a.status, a.effective_from, a.assigned_client_ids, a.manager_scope_type, a.manager_scope_value, a.finance_direct_limit_paise,
            coalesce((select jsonb_object_agg(ra.ability, ra.allowed) from role_abilities ra where ra.role = a.role), '{}'::jsonb) as role_ov,
            coalesce((select jsonb_object_agg(ea.ability, ea.allowed) from employee_abilities ea where ea.employee_id = e.id), '{}'::jsonb) as emp_ov
       from employees e
       left join lateral (select * from employee_access_revisions r where r.employee_id = e.id and r.effective_from <= coalesce($2::timestamptz, clock_timestamp())
                          order by r.effective_from desc, r.seq desc limit 1) a on true
      where e.id = $1`, [employeeId, at ?? null]);
  const row = r.rows[0];
  if (!row) throw new AppError('unauthenticated', 'Unknown employee');
  if (!row.role) throw new AppError('unauthenticated', 'No access rights are effective yet');
  const ov: Record<string, boolean> = { ...(row.role_ov ?? {}), ...(row.emp_ov ?? {}) };
  return {
    overrides: ov,
    employeeId: row.id, orgId: row.org_id, role: row.role, status: row.status, effectiveFrom: row.effective_from,
    assignedClientIds: row.role === 'administrator' ? [] : row.assigned_client_ids ?? [], /* no client limit ever narrows the Administrator */ managerScopeType: row.manager_scope_type, managerScopeValue: row.manager_scope_value,
    financeLimitPaise: row.finance_direct_limit_paise === null ? null : BigInt(row.finance_direct_limit_paise),
  };
}

/** Action -> the screens it needs. */
const SCREENS_OF: Partial<Record<Ability, Ability[]>> = {};
for (const [view, acts] of Object.entries(OPENS) as [Ability, Ability[]][]) for (const k of acts) (SCREENS_OF[k] ??= []).push(view);

/** Vendor money, bank files and Tally cover every client in one figure, so these never apply to someone limited to some clients, whatever is switched on. */
const ALL_CLIENTS = /^(settlement|bank|tally)\.|^(overdue\.vendor|vendor\.onboarding_advance(\.approve)?)$/;
export const can = (actor: Actor, ability: Ability): boolean => granted(actor, ability) && !(ALL_CLIENTS.test(ability) && isLimited(actor));
/** What is switched on for this person, before their client limit: the Access Control screen shows and saves this. */
export function granted(actor: Actor, ability: Ability): boolean {
  if (actor.status !== 'active') return false;
  if (actor.role === 'administrator') return true; // owner decision: the Administrator can do everything
  if (ability === 'employee.manage') return false; // managing access is never granted to anyone else
  // fail closed: with its screen switched off, an action is off too, whatever its own switch or the job type says
  if (SCREENS_OF[ability]?.some((view) => actor.overrides?.[view] === false)) return false;
  const o = actor.overrides?.[ability];
  if (o !== undefined) return o;
  // A switched-on action also opens the screen it lives on: nobody can approve what they cannot see. Job-type defaults are unchanged.
  return (ABILITIES[ability] as readonly Role[]).includes(actor.role) || (OPENS[ability] ?? []).some((k) => actor.overrides?.[k] === true);
}
/** One vendor's ledger adds up every client; the vendor payment report does not, so only the ledger needs this. */
export const canVendorLedger = (actor: Actor) => can(actor, 'report.vendor_payments') && !isLimited(actor);
export const isAdmin = (actor: Actor) => actor.status === 'active' && actor.role === 'administrator';
/** "You cannot approve your own work": true when the actor is that person and is not the Administrator. */
export const isSelf = (actor: Actor, employeeId: string | null | undefined) => employeeId === actor.employeeId && !isAdmin(actor);
/** "Only the person who did this may continue it": true when the actor is someone else and not the Administrator. */
export const notOwner = (actor: Actor, employeeId: string | null | undefined) => employeeId !== actor.employeeId && !isAdmin(actor);
export function require_(actor: Actor, ability: Ability, msg?: string): void {
  if (actor.status !== 'active') throw new AppError('unauthenticated', 'Your access is inactive');
  if (!can(actor, ability)) throw forbidden(msg ?? (granted(actor, ability) ? 'This covers every client, so it is not available to someone limited to some clients' : null) ?? `Your role (${ROLE_LABEL[actor.role]}) cannot perform ${ability}`);
}
export const requireAbility = require_;

/** Empty assigned_client_ids means every client within the role's access. */
export function clientInScope(actor: Actor, clientId: string): boolean {
  return actor.role === 'administrator' || actor.assignedClientIds.length === 0 || actor.assignedClientIds.includes(clientId);
}
export function requireClientScope(actor: Actor, clientId: string): void {
  if (!clientInScope(actor, clientId)) throw forbidden('This client is outside your assigned scope');
}

export interface ReviewTarget { clientId?: string | null; region?: string | null; location?: string | null }
/** Vendor money covers every client, so it is closed to anyone limited to some of them: client-assigned, or an Operations Manager whose scope is not "all". */
export const isLimited = (actor: Actor) => !isAdmin(actor) && (actor.assignedClientIds.length > 0 || (actor.role === 'operations_manager' && actor.managerScopeType !== 'all'));
/** Operations Manager review scope (used by Phase 2 approvals). Client scope also applies. */
export function managerInScope(actor: Actor, t: ReviewTarget): boolean {
  if (actor.status !== 'active') return false;
  if (t.clientId && !clientInScope(actor, t.clientId)) return false;
  if (actor.role !== 'operations_manager') return true; // only the manager job is narrowed by region or location; callers check the permission itself
  switch (actor.managerScopeType) {
    case 'all': return true;
    case 'client': return !!t.clientId && t.clientId === actor.managerScopeValue;
    case 'region': return !!t.region && t.region.toLowerCase() === actor.managerScopeValue?.toLowerCase();
    case 'location': return !!t.location && t.location.toLowerCase() === actor.managerScopeValue?.toLowerCase();
    default: return false;
  }
}

export type AdvanceRoute = 'not_required' | 'direct' | 'escalate';
/** Finance direct acceptance: amount <= limit is direct; above, or any positive amount with a blank limit, escalates. */
export function advanceRouting(limitPaise: bigint | null, amountPaise: bigint): AdvanceRoute {
  if (amountPaise <= 0n) return 'not_required';
  if (limitPaise === null) return 'escalate';
  return amountPaise <= limitPaise ? 'direct' : 'escalate';
}
