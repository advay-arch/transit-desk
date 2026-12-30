// The General Mills tax invoice: columns as on the client's sheet, filled from the invoice's own trips. One model for the print page and the Excel file.
import ExcelJS from 'exceljs';
import type { Db } from './db';
import { billTotals, rupeesInWords, type GmiLine } from './bill';
import { intraState, type getInvoice } from './invoices';
import { effectiveSettings } from './workflow';
import { safeText } from './xl';

export const GMI_COLUMNS = ['LR No', 'LR Date', 'From', 'To', 'Vehicle No', 'Goods', 'Party Invoice No', 'Arriving Date', 'Unloading Date', 'Eway Bill No', 'No of Package', 'Weight M.T./kg', 'Rate per Vehicle', 'Unloading Charges', 'Detention Charges', 'Amount'];
export const GMI_SUBJECT = 'Goods transport agency services for road transport';
const STATES: Record<string, string> = { '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh' };
export const dmy = (d: string) => d ? d.slice(0, 10).split('-').reverse().join('-') : '-';
/** "( RUPEES : FOUR LAKH … ONLY )" as the client writes it: "Rupees Four Lac … Only." */
export const gmiWords = (paise: bigint) => rupeesInWords(paise).replace(/^\( RUPEES : | ONLY \)$/g, '').toLowerCase().replace(/\blakh\b/g, 'lac').replace(/\b\w/g, (c) => c.toUpperCase()).replace(/^/, 'Rupees ') + ' Only.';

export async function gmiDoc(db: Db, g: Awaited<ReturnType<typeof getInvoice>>) {
  const i = g.invoice;
  const frozen = i.status === 'approved' ? i.snapshot : null; // an issued invoice never changes with later master or settings edits
  const letterhead = (frozen?.letterhead ?? (await effectiveSettings(db)).letterhead) as Record<string, string>;
  const client = (frozen?.client ?? { ...(await db.query('select name, address, site_code from clients where id=$1', [i.client_id])).rows[0], gstin: i.billing_gstin }) as { name: string; address: string | null; gstin: string | null; site_code: string | null };
  const lines = g.lrs.filter((l: any) => l.active || i.status === 'rejected').map((l: any) => {
    const b = l.bill as GmiLine;
    return { ...b, lr_no: l.lr_no as string, amount: BigInt(l.base_paise) + BigInt(l.adjustments_paise) };
  }).map((l) => ({ ...l, other: l.amount - BigInt(l.rate_paise) - BigInt(l.unloading_paise) - BigInt(l.detention_paise) }));
  const base = BigInt(i.base_paise);
  const totals = billTotals(base, String(i.tax_pct), i.bill_format, intraState(letterhead.gstin, i.billing_gstin));
  const code = (i.billing_gstin ?? letterhead.gstin ?? '').slice(0, 2);
  const eway = [...new Set(lines.map((l) => l.eway_bill).filter(Boolean))];
  return {
    invoiceNo: i.invoice_no as string, date: dmy(String(i.invoice_date)), eway: eway.length === 1 ? eway[0] : 'N.A.', placeCode: code, place: STATES[code] ?? '-',
    pct: Number(i.tax_pct), letterhead, client, lines, totals, words: gmiWords(totals.gross), hasOther: lines.some((l) => l.other !== 0n),
  };
}
export type GmiDoc = Awaited<ReturnType<typeof gmiDoc>>;
/** One printed row, in column order. Charges the sheet has no column for get their own, only when there are any. */
export const gmiColumns = (b: GmiDoc) => b.hasOther ? [...GMI_COLUMNS.slice(0, 15), 'Other Charges', 'Amount'] : GMI_COLUMNS;
export const gmiCells = (b: GmiDoc, l: GmiDoc['lines'][number]): (string | bigint)[] => [l.lr_no, dmy(l.lr_date), l.from, l.to, l.vehicle_no, l.goods || '-', l.party_invoice_no || '-', dmy(l.arriving_date), dmy(l.unloading_date), l.eway_bill || '-', l.packages || '-', l.weight,
  BigInt(l.rate_paise), BigInt(l.unloading_paise), BigInt(l.detention_paise), ...(b.hasOther ? [l.other] : []), l.amount];

export async function gmiWorkbook(b: GmiDoc): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Invoice', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.2, right: 0.2, top: 0.3, bottom: 0.3, header: 0, footer: 0 } } });
  [2, 11, 17, 10, 12.5, 17, 17, 12.5, 11, 13, 12, 12, 12, 13, 13, 13, 14.5, 14.5].forEach((w, n) => { ws.getColumn(n + 1).width = w; });
  const thin = { style: 'thin' as const }; const box = { top: thin, left: thin, bottom: thin, right: thin };
  const put = (ref: string, v: ExcelJS.CellValue, o: { bold?: boolean; fmt?: string; box?: boolean; wrap?: boolean; center?: boolean } = {}) => {
    const c = ws.getCell(ref);
    c.value = typeof v === 'string' ? safeText(v) : v;
    if (o.bold) c.font = { bold: true };
    if (o.fmt) c.numFmt = o.fmt;
    if (o.wrap || o.center) c.alignment = { wrapText: o.wrap, vertical: 'middle', horizontal: o.center ? 'center' : undefined };
    if (o.box) c.border = box;
  };
  const rs = (p: bigint) => Number(p) / 100;
  const cols = gmiColumns(b); const col = (n: number) => String.fromCharCode(66 + n); const lastCol = col(cols.length - 1);
  const h = b.letterhead;
  ws.mergeCells(`G3:${lastCol}5`); put('G3', [h.company_name.toUpperCase(), h.address, [h.phone && `Mob No: ${h.phone}`, h.email && `e-mail - ${h.email}`].filter(Boolean).join('. ')].filter(Boolean).join('\n'), { bold: true, wrap: true, center: true });
  [['Invoice No', b.invoiceNo], ['Invoice Date', b.date], ['E-Way Bill No', b.eway], ['GSTN No', h.gstin], ['SAC Code', h.sac], ['Place of Supply', b.place]].forEach(([k, v], n) => { put(`B${7 + n}`, k, { bold: true }); put(`D${7 + n}`, `: ${v ?? ''}`); });
  put('F12', 'Code', { bold: true }); put('G12', `: ${b.placeCode}`);
  put('J7', 'Bill To:', { bold: true });
  [b.client.name, ...(b.client.address ?? '').split('\n')].filter(Boolean).slice(0, 5).forEach((t, n) => put(`J${8 + n}`, t, { bold: n === 0 }));
  put('J13', 'GSTN No', { bold: true }); put('K13', `: ${b.client.gstin ?? ''}`); put('J14', 'Site Code:', { bold: true }); put('K14', b.client.site_code || '-');
  put('B16', 'Particulars & Description', { bold: true }); put('E16', `:   ${GMI_SUBJECT}`);
  cols.forEach((t, n) => put(`${col(n)}17`, t, { bold: true, wrap: true, center: true, box: true }));
  let row = 18;
  const firstMoney = 12; // "Rate per Vehicle"
  for (const l of b.lines) {
    gmiCells(b, l).forEach((v, n) => {
      const isAmount = n === cols.length - 1;
      put(`${col(n)}${row}`, isAmount ? { formula: `SUM(${col(firstMoney)}${row}:${col(n - 1)}${row})`, result: rs(v as bigint) } : typeof v === 'bigint' ? rs(v) : n === 11 ? Number(v) : v, { box: true, wrap: true, fmt: n >= firstMoney ? '#,##0.00' : n === 11 ? '#,##0.###' : undefined });
    });
    row++;
  }
  const amt = lastCol, label = col(cols.length - 3), labelEnd = col(cols.length - 2); const sum = row + 1; const t = b.totals;
  put(`${amt}${sum}`, { formula: `SUM(${amt}18:${amt}${row - 1})`, result: rs(t.base) }, { bold: true, fmt: '#,##0.00', box: true });
  const half = b.pct / 2;
  const money: [string, ExcelJS.CellValue][] = [
    [`CGST @${half}% :`, t.cgst ? { formula: `ROUND(${amt}${sum}*${half}%,2)`, result: rs(t.cgst) } : '-'],
    [`SGST @${half}% :`, t.sgst ? { formula: `ROUND(${amt}${sum}*${half}%,2)`, result: rs(t.sgst) } : '-'],
    [`IGST @${b.pct}% :`, t.igst ? { formula: `ROUND(${amt}${sum}*${b.pct}%,2)`, result: rs(t.igst) } : '-'],
    ['Total Amount :', { formula: `SUM(${amt}${sum}:${amt}${sum + 3})`, result: rs(t.gross) }],
  ];
  money.forEach(([k, v], n) => { ws.mergeCells(`${label}${sum + 1 + n}:${labelEnd}${sum + 1 + n}`); put(`${label}${sum + 1 + n}`, k, { bold: true, box: true }); put(`${amt}${sum + 1 + n}`, v, { bold: n === 3, fmt: '#,##0.00', box: true }); });
  let at = sum + 5;
  put(`B${at}`, 'Amount (in words)', { bold: true }); put(`D${at}`, `: ${b.words}`);
  [['A/C NAME', h.bank_account_name], ['BANK', h.bank_name], ['ACCOUNT NO', h.bank_account_no], ['IFSC CODE', h.bank_ifsc], ['BRANCH', h.bank_branch], ['PAN NO', h.pan]].forEach(([k, v], n) => { put(`B${at + 2 + n}`, k, { bold: true }); put(`D${at + 2 + n}`, `: ${v ?? ''}`); });
  put(`K${at + 2}`, `For ${h.company_name.toUpperCase()}`, { bold: true }); put(`K${at + 7}`, 'Authorised Signatory', { bold: true });
  at += 8;
  put(`B${at}`, 'T&C:', { bold: true });
  (h.terms ?? '').split('\n').filter(Boolean).forEach((x, n) => put(`B${at + 1 + n}`, x));
  ws.pageSetup.printArea = `A1:${lastCol}${at + 4}`;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
