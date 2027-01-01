import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { can, clientInScope, notOwner } from '@/lib/access';
import { listRecords } from '@/lib/masters/service';
import { MANDATORY, NEVER_REQUIRED, CHARGES } from '@/lib/masters/registry';
import { TripForm } from '@/components/TripForm';
import { ReturnNote } from '@/components/ReturnNote';
import { tripFormAction } from '@/app/actions-p2';
import { redirect } from 'next/navigation';
import { getTrip, managersOf, tripDateRuleOn } from '@/lib/trips';
import { istDate } from '@/lib/time';
import { forbidden } from '@/lib/errors';
import { podRevenueHold, holdMessage, holdsSeen } from '@/lib/podhold';
import { PageHead } from '@/components/ui';
import { categoryOf, isNonCement } from '@/lib/business';

export default async function NewTrip({ searchParams }: { searchParams: Promise<{ id?: string }> }) {
  const { id } = await searchParams;
  const d = await runOrDenied(async (db, a) => {
    if (!can(a, 'trip.create')) throw forbidden('Finance does not raise requisitions');
    const clients = (await listRecords(db, a, 'client', { limit: 200 })).rows;
    const q = async (sql: string) => (await db.query(sql)).rows;
    const got = id ? await getTrip(db, a, id) : null; const t = got?.trip ?? null;
    return {
      clients, t, events: got?.events ?? [],
      rateTypes: (await q(`select client_id, business_type from rate_lines where status='active' and approval_status='approved'`)) as { client_id: string; business_type: string | null }[],
      vehicles: (await q(`select id, number name, vehicle_type extra, fixed_vehicle fixed, coalesce(v.default_driver_id,
        (select t.driver_id from trips t join drivers dr on dr.id = t.driver_id and dr.status = 'active' where t.vehicle_id = v.id order by t.created_at desc limit 1),
        (select case when count(*) = 1 then min(dr.id::text)::uuid end from drivers dr where dr.vendor_id = v.primary_vendor_id and dr.status = 'active')) driver,
        (select array_to_string((array_agg(t.lr_no order by t.issued_at desc))[1:3], ', ') || case when count(*) > 3 then ' and ' || (count(*) - 3) || ' more' else '' end from trips t where t.vehicle_id = v.id and t.status = 'issued' and not exists (select 1 from deliveries x where x.trip_id = t.id)) out
        from vehicles v where status='active' order by number`)) as any[],
      addresses: ((await q(`select client_id, origin_place_id, destination_place_id, origin_address, destination_address, origin_gstin, destination_gstin from rate_lines where status='active' and approval_status <> 'rejected' and coalesce(origin_address, destination_address, origin_gstin, destination_gstin) is not null`)) as any[]).filter((r) => clientInScope(a, r.client_id)),
      places: ((await q(`select id, name, state, district, kind, client_id from places where status='active' order by name`)) as any[]).filter((p) => !p.client_id || clientInScope(a, p.client_id)),
      drivers: (await q(`select id, name from drivers where status='active' order by name`)) as any[],
      locked: !!t && (!['draft', 'requisition_returned'].includes(t.status) || notOwner(a, t.created_by)), managers: await managersOf(db, a.employeeId),
      canMissing: true, actor: a, hold: id ? null : await podRevenueHold(db, a.orgId),
    };
  });
  if (!d) return <Denied />;
  if (d.locked) redirect(`/trips/${id}`); // it has moved on, or is someone else's: the trip page says what can be done
  const initial: Record<string, any> = {};
  if (d.t) {
    Object.assign(initial, d.t, { tonnes: String(d.t.tonnes) });
    (d.t.goods as any[]).forEach((g, i) => { for (const k of ['description', 'packages', 'gross_kg', 'net_kg']) initial[`goods.${i}.${k}`] = g[k]; });
    for (const [k, val] of Object.entries(d.t.extra ?? {})) initial[`extra.${k}`] = val;
    for (const [k, val] of Object.entries(d.t.charges ?? {})) initial[`charges.${k}`] = String(Number(val) / 100);
    if (d.t.manual_revenue_paise) initial.manual_revenue = String(Number(d.t.manual_revenue_paise) / 100);
    if (d.t.manual_vendor_cost_paise) initial.manual_vendor_cost = String(Number(d.t.manual_vendor_cost_paise) / 100);
  }
  const costByManager = (id: string) => { const mine = d.rateTypes.filter((r) => r.client_id === id); return mine.length > 0 && mine.every((r) => isNonCement(r.business_type)); };
  const clientRules = Object.fromEntries(d.clients.map((c) => [c.id, { mandatory: Object.entries(c.mandatory_fields ?? {}).filter(([k, v]) => v === true && !NEVER_REQUIRED.includes(k) && k !== 'portal_lr_ref').map(([k]) => k), adhoc: c.revenue_mode === 'adhoc_rate', costByManager: costByManager(c.id), category: categoryOf(d.rateTypes.filter((r) => r.client_id === c.id).map((r) => r.business_type)) }]));
  return (<><PageHead title={d.t ? 'Edit requisition' : 'New requisition'} desc="Ask for a trip. Save a draft any time and finish later. When you submit, your manager reviews it; the trip number and LR are issued only after approval." />
    {holdsSeen(d.hold, d.actor).map((h) => <div key={`${h.kind}-${h.id}`} className="blocker" role="alert">{holdMessage(h, d.actor)} You can still work on existing requisitions and trips.</div>)}
    {d.t?.status === 'requisition_returned' && <ReturnNote events={d.events} />}
    <TripForm action={tripFormAction} initial={initial} editId={d.t?.id} canMissing={d.canMissing && !d.t} managers={d.managers}
      today={tripDateRuleOn() ? istDate(new Date()) : undefined} savedDate={d.t?.trip_date} savedMissing={!!d.t?.missing_reason}
      options={{ clients: d.clients.map((c) => ({ id: c.id, name: c.name, address: c.address, gstin: c.gstin })), vehicles: d.vehicles, places: d.places, drivers: d.drivers, addresses: d.addresses }}
      clientRules={clientRules} labels={{ mandatory: Object.fromEntries(MANDATORY.map((m) => [m.key, m.label])), charges: Object.fromEntries(CHARGES.map((c) => [c.key, c.label])) }} /></>);
}
