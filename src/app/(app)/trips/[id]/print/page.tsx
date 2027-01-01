import { runOrDenied } from '@/lib/server';
import { Denied } from '@/components/Denied';
import { PrintButton } from '@/components/PrintButton';
import { getTrip } from '@/lib/trips';
import { effectiveSettings, OWN_DETAILS as OWN } from '@/lib/workflow';
import { formatInr } from '@/lib/money';
import { notFound } from 'next/navigation';
import './lr.css';

const dmy = (d?: string | null) => (d && /^\d{4}-\d\d-\d\d/.test(d) ? `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}${d.length >= 16 ? ` ${d.slice(11, 16)}` : ''}` : d ?? '');
const COPIES = ['CONSIGNOR COPY', 'CONSIGNEE COPY', 'DRIVER COPY'];

function F({ l, v, g = 1 }: { l: string; v?: React.ReactNode; g?: number }) {
  return <span className="f" style={{ flexGrow: g }}><span>{l}</span><b>{v}</b></span>;
}

export default async function PrintLr({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await runOrDenied(async (db, a) => {
    const t = await getTrip(db, a, id);
    const x = (await db.query(`select c.name client, c.address client_address, c.gstin client_gstin, v.number vehicle, v.vehicle_type, dr.phone driver_phone,
      o.name from_name, o.state from_state, p.name to_name, p.state to_state
      from trips t join clients c on c.id=t.client_id left join vehicles v on v.id=t.vehicle_id left join drivers dr on dr.id=t.driver_id
      left join places o on o.id=t.origin_place_id left join places p on p.id=t.destination_place_id where t.id=$1`, [id])).rows[0];
    return { ...t, x, lh: (await effectiveSettings(db)).letterhead };
  });
  if (!d) return <Denied />;
  const t = d.trip; const x = d.x; const e: Record<string, string> = t.extra ?? {};
  if (t.status !== 'issued') notFound();
  const own = Object.fromEntries(Object.entries(OWN).map(([k, v]) => [k, (d.lh as Record<string, string>)[k] || v])) as typeof OWN;
  const goods = (t.goods ?? []) as { description: string; packages: string; gross_kg: string; net_kg: string }[];
  const boxes = goods.reduce((s, g) => s + (parseFloat(String(g.packages ?? '')) || 0), 0);
  const place = (n?: string, s?: string) => [n, s].filter(Boolean).join(', ');
  const party = (title: string, name?: string, address?: string) => <><span>{title} :</span><i><b>{name}</b></i><i><b>{address}</b></i><i /></>;
  const sign = <strong className="red sign">For {own.company_name.toUpperCase()}</strong>;
  return (<div className="lr-wrap">
    <div className="lr-bar noprint"><a className="btn secondary" href={`/trips/${id}`}>Back to trip</a><PrintButton label="Print LR" /></div>
    <div className="lr-scroll">{COPIES.map((copy) => <article key={copy} className="lr" aria-label={`Goods consignment note, ${copy.toLowerCase()}`}>
      <header>
        <img src="/lr-logo.png" alt="" width={150} height={97} />
        <div><h1>{own.company_name.toUpperCase()}</h1><p>{own.address}</p><p>E-Mail : <strong>{own.email}</strong><span>Mob. <strong>{own.phone}</strong></span></p></div>
      </header>
      <div className="row ids"><strong>GSTIN : &nbsp;{own.gstin}</strong><strong>PAN No.: &nbsp;{own.pan}</strong></div>
      <div className="row title"><strong>GOODS CONSIGNMENT NOTE</strong><strong className="no">LR.No : {t.lr_no}</strong><span>Date : {dmy(t.trip_date)}</span></div>
      <div className="parties">
        <div>
          {party('Consignor', x.client, e.consignor_address || x.client_address)}
          <F l="Consignor GSTN:" v={e.consignor_gstin || x.client_gstin} />
          <F l="Date:" v={dmy(t.trip_date)} />
          <F l="E-Way Bill No:" v={e.eway_bill} />
          <F l="From City, State:" v={place(x.from_name, x.from_state)} />
          <F l="Invoice No:" v={e.goods_invoice_number} />
        </div>
        <div>
          {party('Consignee', t.consignee, e.consignee_address)}
          <F l="Consignee GSTN:" v={e.consignee_gstin} />
          <F l="Date of Invoice:" v={dmy(e.goods_invoice_date)} />
          <F l="Shipment No:" v={e.shipment_ref} />
          <F l="To City, State:" v={place(x.to_name, x.to_state)} />
          <p>Consignment Value: AS PER INVOICE AMOUNT</p>
        </div>
      </div>
      <table><thead><tr><th>No Of Box/Pkg</th><th>Description of Goods</th><th>Value of Goods</th><th>Weight &nbsp;G /N</th></tr></thead><tbody>
        {[0, 1, 2, 3, 4].map((i) => <tr key={i}><td>{goods[i]?.packages}</td><td>{goods[i]?.description}</td><td /><td>{[goods[i]?.gross_kg, goods[i]?.net_kg].filter(Boolean).join(' / ')}</td></tr>)}
      </tbody></table>
      <div className="block">
        <div className="line"><F l="Driver Mobile No:" v={x.driver_phone} /><F l="Vehicle No:" v={x.vehicle} g={1.7} /></div>
        <div className="line"><F l="Gate In Time:" v={dmy(e.gate_in)} /><F l="Gate Out Time:" v={dmy(e.gate_out)} /><F l="Loading Charges:" v={t.charges?.loading ? formatInr(t.charges.loading) : ''} /></div>
        <div className="line short"><F l="Vehicle Type:" v={x.vehicle_type} /><F l="Container No:" v={e.container_number} /></div>
        <div className="line between"><F l="Seal No:" v={e.seal_number} g={0} />{sign}</div>
      </div>
      <div className="band">DETAILS OF UNLOADING</div>
      <div className="remark">Damages Remark :</div>
      <div className="remark">Shortage Remark :</div>
      <div className="block">
        <div className="line"><F l="Total No of Boxes :" v={boxes || ''} /><F l="Detention :" g={1.7} /><F l="Days :" /></div>
        <div className="line"><F l="Trans shipment Vehicle No :" /><F l="Gate In Time :" /><F l="Gate Out Time :" /></div>
        <div className="line short"><F l="Driver Name & Contact No :" /></div>
        <div className="line between foot"><strong className="red">{copy}</strong>{sign}</div>
      </div>
    </article>)}</div>
  </div>);
}
