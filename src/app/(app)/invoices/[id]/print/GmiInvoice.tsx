import { gmiCells, gmiColumns, GMI_SUBJECT, type GmiDoc } from '@/lib/gmi';
import { formatInr } from '@/lib/money';

/** The printed General Mills invoice, in the order of the client's sheet. Landscape A4. */
export function GmiInvoice({ b }: { b: GmiDoc }) {
  const h = b.letterhead, t = b.totals, half = b.pct / 2;
  const tax: [string, bigint][] = [[`CGST @${half}%`, t.cgst], [`SGST @${half}%`, t.sgst], [`IGST @${b.pct}%`, t.igst]];
  const cols = gmiColumns(b);
  return (<div className="print-sheet freight-bill">
    <style>{'@page { size: A4 landscape; margin: 8mm; } .freight-bill { font-size: 10px; color: #000; background: #fff; } .freight-bill table { border-collapse: collapse; width: 100%; } .freight-bill table.lines th, .freight-bill table.lines td { border: 1px solid #000; padding: 3px 4px; } .gmi-head { display: flex; justify-content: space-between; gap: 16px; align-items: flex-start; } .gmi-head img { width: 190px; height: auto; } .gmi-head div { text-align: right; white-space: pre-line; } .gmi-meta { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; margin: 12px 0; } .gmi-meta dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; margin: 0; } .gmi-meta dd { margin: 0; }'}</style>
    <div className="gmi-head"><img src="/lr-logo.png" alt={h.company_name} />
      <div><strong>{h.company_name.toUpperCase()}</strong>{`\n${h.address ?? ''}\n${[h.phone && `Mob No: ${h.phone}`, h.email && `e-mail - ${h.email}`].filter(Boolean).join('. ')}`}</div></div>
    <div className="gmi-meta">
      <dl><dt>Invoice No</dt><dd>: {b.invoiceNo}</dd><dt>Invoice Date</dt><dd>: {b.date}</dd><dt>E-Way Bill No</dt><dd>: {b.eway}</dd><dt>GSTN No</dt><dd>: {h.gstin}</dd><dt>SAC Code</dt><dd>: {h.sac}</dd><dt>Place of Supply</dt><dd>: {b.place} &nbsp; Code: {b.placeCode}</dd></dl>
      <div><strong>Bill To:</strong><br />{b.client.name}<br />{(b.client.address ?? '').split('\n').map((x, n) => <span key={n}>{x}<br /></span>)}GSTN No: {b.client.gstin}<br />Site Code: {b.client.site_code || '-'}</div>
    </div>
    <p><strong>Particulars &amp; Description</strong> : {GMI_SUBJECT}</p>
    <table className="lines" data-nopage><thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead><tbody>
      {b.lines.map((l) => <tr key={l.lr_no}>{gmiCells(b, l).map((v, n) => <td key={n} style={{ textAlign: typeof v === 'bigint' ? 'right' : undefined }}>{typeof v === 'bigint' ? formatInr(v) : v}</td>)}</tr>)}
      <tr><td colSpan={cols.length - 1} /><td style={{ textAlign: 'right' }}><strong>{formatInr(t.base)}</strong></td></tr>
      {tax.map(([k, v]) => <tr key={k}><td colSpan={cols.length - 1} style={{ textAlign: 'right' }}>{k} :</td><td style={{ textAlign: 'right' }}>{v ? formatInr(v) : '-'}</td></tr>)}
      <tr><td colSpan={cols.length - 1} style={{ textAlign: 'right' }}><strong>Total Amount :</strong></td><td style={{ textAlign: 'right' }}><strong>{formatInr(t.gross)}</strong></td></tr>
    </tbody></table>
    <p><strong>Amount (in words)</strong> : {b.words}</p>
    <div className="gmi-head">
      <dl className="gmi-bank" style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 10px' }}>{[['A/C NAME', h.bank_account_name], ['BANK', h.bank_name], ['ACCOUNT NO', h.bank_account_no], ['IFSC CODE', h.bank_ifsc], ['BRANCH', h.bank_branch], ['PAN NO', h.pan]].map(([k, v]) => <span key={k} style={{ display: 'contents' }}><dt><strong>{k}</strong></dt><dd style={{ margin: 0 }}>: {v}</dd></span>)}</dl>
      <div><strong>For {h.company_name.toUpperCase()}</strong><br /><br /><br /><br />Authorised Signatory</div>
    </div>
    <p><strong>T&amp;C:</strong><br />{(h.terms ?? '').split('\n').map((x, n) => <span key={n}>{x}<br /></span>)}</p>
  </div>);
}
