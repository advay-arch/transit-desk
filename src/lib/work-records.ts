import type { Db } from './db';
import { can, type Actor } from './access';
import { tripScope, clientScope } from './scope';

export interface WorkRecord { key: string; label: string; href: string }
/** The records a task or edit request can point at, named for people. Keys are "type:id"; client limits apply. */
export async function workRecords(db: Db, actor: Actor) {
  const list = async (type: string, href: (id: string) => string, sql: string, p: unknown[] = []): Promise<WorkRecord[]> =>
    (await db.query(sql, p)).rows.map((r) => ({ key: `${type}:${r.id}`, label: r.label as string, href: href(r.id) }));
  const master = (type: string, label: string, where = `status <> 'archived'`, p: unknown[] = []) => list(type, (id) => `/masters/${type}/${id}`, `select id, ${label} label from ${type}s where ${where} order by 2 limit 500`, p);
  const tp: unknown[] = []; const tw = [`t.status <> 'cancelled'`, ...tripScope(actor, tp)];
  const ip: unknown[] = []; const iw = [`i.status <> 'rejected'`, ...clientScope(actor, ip, 'i.client_id')];
  const cp: unknown[] = []; const cw = [`status <> 'archived'`, ...clientScope(actor, cp, 'id')];
  return {
    vehicle: await master('vehicle', 'number'), driver: await master('driver', 'name'), vendor: await master('vendor', 'name'),
    client: await master('client', 'name', cw.join(' and '), cp),
    trip: await list('trip', (id) => `/trips/${id}`, `select t.id, coalesce(t.lr_no, 'Draft ' || coalesce(t.hard_lr_ref, to_char(t.trip_date, 'DD Mon'))) || ' · ' || c.name label from trips t join routes r on r.id=t.route_id join clients c on c.id=t.client_id where ${tw.join(' and ')} order by t.created_at desc limit 300`, tp),
    invoice: can(actor, 'invoice.view') ? await list('invoice', (id) => `/invoices/${id}`, `select i.id, i.invoice_no || ' · ' || c.name label from invoices i join clients c on c.id=i.client_id where ${iw.join(' and ')} order by i.created_at desc limit 300`, ip) : [],
  };
}
