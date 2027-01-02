import type { Db } from './db';
import { can, type Actor } from './access';
import { tripScope, clientScope } from './scope';

export interface WorkRecord { key: string; label: string; href: string }
/** The records a task or edit request can point at, named for people: the newest, plus any in `also` however old. Keys are "type:id"; client limits apply. */
export async function workRecords(db: Db, actor: Actor, also: string[] = []) {
  const list = async (type: string, href: (id: string) => string, sql: string, p: unknown[] = []): Promise<WorkRecord[]> =>
    (await db.query(sql, p)).rows.map((r) => ({ key: `${type}:${r.id}`, label: r.label as string, href: href(r.id) }));
  const master = (type: string, label: string, where = `status <> 'archived'`, p: unknown[] = []) => list(type, (id) => `/masters/${type}/${id}`, `select id, ${label} label from ${type}s where ${where} order by 2 limit 2000`, p);
  const tp: unknown[] = []; const tw = [`t.status <> 'cancelled'`, ...tripScope(actor, tp)];
  const ip: unknown[] = []; const iw = [`i.status <> 'rejected'`, ...clientScope(actor, ip, 'i.client_id')];
  const cp: unknown[] = []; const cw = [`status <> 'archived'`, ...clientScope(actor, cp, 'id')];
  return {
    vehicle: can(actor, 'vehicle.view') ? await master('vehicle', 'number') : [], driver: can(actor, 'vehicle.view') ? await master('driver', 'name') : [], vendor: can(actor, 'vendor.view') ? await master('vendor', 'name') : [],
    client: !can(actor, 'client.view') ? [] : await master('client', 'name', cw.join(' and '), cp),
    trip: !can(actor, 'trip.view') ? [] : await list('trip', (id) => `/trips/${id}`, `select t.id, coalesce(t.lr_no, 'Draft ' || coalesce(t.hard_lr_ref, to_char(t.trip_date, 'DD Mon'))) || ' · ' || c.name label from trips t join routes r on r.id=t.route_id join clients c on c.id=t.client_id where ${tw.join(' and ')} order by t.id = any($${tp.push(also)}::uuid[]) desc, t.created_at desc limit 300`, tp),
    invoice: can(actor, 'invoice.view') ? await list('invoice', (id) => `/invoices/${id}`, `select i.id, i.invoice_no || ' · ' || c.name label from invoices i join clients c on c.id=i.client_id where ${iw.join(' and ')} order by i.id = any($${ip.push(also)}::uuid[]) desc, i.created_at desc limit 300`, ip) : [],
  };
}
