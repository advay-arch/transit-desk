import { BILL_COLUMNS, type BillDoc } from '@/lib/bill-doc';
import { formatInr } from '@/lib/money';

/** The printed freight bill, in the order of the client's sheet. Landscape A4. */
export function FreightBill({ b }: { b: BillDoc }) {
  const t = b.totals;
  const amt = (p: string | bigint) => formatInr(p).replace('₹', ''); // the sheet prints plain figures in the rows
  const lines = (s: string | null) => (s ?? '').split('\n').filter(Boolean).map((x, i) => <div key={i}>{x}</div>);
  return (<div className="print-sheet freight-bill">
    <style>{'@page { size: A4 landscape; margin: 8mm; } .freight-bill { font-size: 10px; color: #000; background: #fff; } .freight-bill table { border-collapse: collapse; width: 100%; } .freight-bill th, .freight-bill td { border: 1px solid #000; padding: 1px 2px; font-size: 8.5px; line-height: 1.25; white-space: normal; text-transform: none; letter-spacing: 0; overflow-wrap: normal; min-width: 0; } .freight-bill td { white-space: nowrap; } .freight-bill .lines td:nth-child(8) { white-space: normal; } .freight-bill .two { display: flex; justify-content: space-between; gap: 24px; } .freight-bill h2, .freight-bill h3 { text-align: center; margin: 2px; }'}</style>
    <h2>{b.letterhead.company_name.toUpperCase()}</h2><h3>FREIGHT BILL</h3>
    <div className="two"><div><strong>BILL NO: {b.invoiceNo}</strong><div>DATE: {b.date}</div><br /><strong>{b.client.name}</strong>{lines(b.client.address)}<div>GSTIN : {b.client.gstin}</div></div>
      <div>{lines(b.letterhead.address)}{b.letterhead.phone && <div>Mob No: {b.letterhead.phone}</div>}{b.letterhead.email && <div>E-mail: {b.letterhead.email}</div>}<div>GSTIN : {b.letterhead.gstin}</div></div></div>
    <p>{b.client.vendor_code && <strong>Transporter code {b.client.vendor_code}</strong>}{b.letterhead.sac && <span style={{ float: 'left', marginRight: 24 }}>SAC: {b.letterhead.sac}</span>}</p>
    <table className="lines"><thead><tr>{BILL_COLUMNS.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>
      {b.lines.map((l) => <tr key={l.sr}><td>{l.sr}</td><td>{l.consignor_invoice_no}</td><td>{l.consignor_invoice_date}</td><td>{l.sales_document}</td><td>{l.lr_no}</td><td>{l.shipment_no}</td><td>{l.vehicle_no}</td><td>{l.consignee}</td><td>{l.city_code}</td><td>{l.destination}</td><td>{l.product}</td>
        <td className="num">{Number(l.loaded).toFixed(3)}</td><td className="num">{Number(l.delivered).toFixed(3)}</td><td className="num">{l.short}</td><td className="num">{l.rate_paise ? amt(l.rate_paise) : ''}</td><td className="num">{amt(l.freight)}</td><td className="num">{amt(l.total)}</td></tr>)}
      <tr className="total"><td colSpan={11}>Total</td><td className="num">{b.qty('loaded')}</td><td className="num">{b.qty('delivered')}</td><td className="num">{b.qty('short')}</td><td /><td className="num">{amt(b.freight)}</td><td className="num">{amt(t.base)}</td></tr></tbody></table>
    <p>GST PAYABLE UNDER REVERSE CHARGES BASIS -NO</p>
    <div className="two"><strong>{b.words}</strong><table style={{ width: 'auto' }}><tbody>
      <tr><td>Bill Amount</td><td className="num">{formatInr(t.base)}</td></tr>
      {t.igst ? <tr><td>IGST {b.pct}%</td><td className="num">{formatInr(t.igst)}</td></tr> : <><tr><td>SGST</td><td className="num">{formatInr(t.sgst)}</td></tr><tr><td>CGST</td><td className="num">{formatInr(t.cgst)}</td></tr></>}
      <tr><td>Round off+/-</td><td className="num">{formatInr(t.roundOff)}</td></tr>
      <tr className="total"><td>Total Bill Amount</td><td className="num">{formatInr(t.gross)}</td></tr></tbody></table></div>
    <div style={{ textAlign: 'right', marginTop: 24 }}><strong>For {b.letterhead.company_name}</strong><div style={{ marginTop: 36 }}>Authorised Signatory</div></div>
  </div>);
}
