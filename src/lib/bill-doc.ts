// A client's freight bill, laid out as the client's own sheet: one model for the Excel file and the printed page.
import ExcelJS from 'exceljs';
import type { Db } from './db';
import { billTotals, rupeesInWords, shortQty, type BillLine } from './bill';
import { intraState, type getInvoice } from './invoices';
import { effectiveSettings } from './workflow';
import { safeText } from './xl';

export const BILL_COLUMNS = ['SR NO', 'INVOICE NO', 'DATE', 'SALES DOCUMENT', 'LR NO', 'SH NO', 'VEHICLE NO.', 'CONSIGNEE NAME', 'CITY CODE', 'DESTINATION', 'PRODUCT BAG/BULK', 'Loading/ DISPATCHED QTY', 'Unloading/ DELIVERED QTY', 'SHORT QTY', 'RATE PER MT', 'FREIGHT', 'TOTAL FRT AMT'];
const dmy = (d: string) => d ? d.slice(0, 10).split('-').reverse().join('.') : '';

export async function billDoc(db: Db, g: Awaited<ReturnType<typeof getInvoice>>) {
  const i = g.invoice;
  const frozen = i.status === 'approved' ? i.snapshot : null; // an issued bill never changes with later master or settings edits
  const letterhead = frozen?.letterhead ?? (await effectiveSettings(db)).letterhead;
  const c = frozen?.client ?? { ...(await db.query('select name, address, vendor_code from clients where id=$1', [i.client_id])).rows[0], gstin: i.billing_gstin };
  const lrs = g.lrs.filter((l: any) => l.active || i.status === 'rejected');
  const lines = lrs.map((l: any, n: number) => {
    const b = l.bill as BillLine;
    return { ...b, sr: n + 1, lr_no: l.lr_no as string, consignor_invoice_date: dmy(b.consignor_invoice_date), short: shortQty(b.loaded, b.delivered), freight: BigInt(b.freight_paise), total: BigInt(l.base_paise) + BigInt(l.adjustments_paise) };
  });
  const base = BigInt(i.base_paise);
  const totals = billTotals(base, String(i.tax_pct), i.bill_format, intraState(letterhead.gstin, i.billing_gstin));
  return {
    invoiceNo: i.invoice_no as string, date: dmy(String(i.invoice_date)), letterhead: letterhead as Record<string, string>, client: c as { name: string; address: string | null; gstin: string | null; vendor_code: string | null },
    pct: Number(i.tax_pct), lines, totals, freight: lines.reduce((s: bigint, l) => s + l.freight, 0n), words: rupeesInWords(totals.gross),
    qty: (k: 'loaded' | 'delivered' | 'short') => (lines.reduce((s: number, l) => s + Math.round(Number(l[k]) * 1000), 0) / 1000).toFixed(3),
  };
}
export type BillDoc = Awaited<ReturnType<typeof billDoc>>;

export async function billWorkbook(b: BillDoc): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Freight bill', { pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.2, right: 0.2, top: 0.3, bottom: 0.3, header: 0, footer: 0 } } });
  [3.6, 5.4, 18.4, 13.1, 17.1, 14.9, 13.9, 17, 42.7, 9.6, 20.6, 17.3, 15.7, 13.3, 12.6, 14.3, 17.1, 18.4].forEach((w, n) => { ws.getColumn(n + 1).width = w; });
  const thin = { style: 'thin' as const }; const box = { top: thin, left: thin, bottom: thin, right: thin };
  const put = (ref: string, v: ExcelJS.CellValue, o: { bold?: boolean; fmt?: string; center?: boolean; box?: boolean; wrap?: boolean } = {}) => {
    const c = ws.getCell(ref);
    c.value = typeof v === 'string' ? safeText(v) : v;
    if (o.bold) c.font = { bold: true };
    if (o.fmt) c.numFmt = o.fmt;
    if (o.center || o.wrap) c.alignment = { horizontal: o.center ? 'center' : undefined, vertical: 'middle', wrapText: o.wrap };
    if (o.box) c.border = box;
  };
  const rs = (p: bigint) => Number(p) / 100;
  ws.mergeCells('B2:R2'); put('B2', b.letterhead.company_name.toUpperCase(), { bold: true, center: true });
  ws.mergeCells('B3:R3'); put('B3', 'FREIGHT BILL', { bold: true, center: true });
  put('B5', `BILL NO: ${b.invoiceNo}`, { bold: true }); put('B6', `DATE: ${b.date}`, { bold: true });
  [...(b.letterhead.address ?? '').split('\n'), b.letterhead.phone && `Mob No: ${b.letterhead.phone}`, b.letterhead.email && `E-mail: ${b.letterhead.email}`].filter(Boolean).slice(0, 6).forEach((t, n) => put(`P${5 + n}`, t as string, { bold: true }));
  [b.client.name, ...(b.client.address ?? '').split('\n')].filter(Boolean).slice(0, 4).forEach((t, n) => put(`B${8 + n}`, t, { bold: true }));
  put('B12', `GSTIN : ${b.client.gstin ?? ''}`, { bold: true }); put('P12', `GSTIN : ${b.letterhead.gstin}`, { bold: true });
  if (b.client.vendor_code) { put('J13', 'Transporter code', { bold: true }); put('K13', b.client.vendor_code, { bold: true }); }
  if (b.letterhead.sac) put('B14', `SAC: ${b.letterhead.sac}`, { bold: true });
  const col = (n: number) => String.fromCharCode(66 + n); // B..R
  BILL_COLUMNS.forEach((h, n) => put(`${col(n)}15`, h, { bold: true, center: true, wrap: true, box: true }));
  let row = 16;
  for (const l of b.lines) {
    const vals: ExcelJS.CellValue[] = [l.sr, l.consignor_invoice_no, l.consignor_invoice_date, l.sales_document, l.lr_no, l.shipment_no, l.vehicle_no, l.consignee, l.city_code, l.destination, l.product,
      Number(l.loaded), Number(l.delivered), { formula: `M${row}-N${row}`, result: Number(l.short) }, l.rate_paise ? rs(BigInt(l.rate_paise)) : null,
      l.rate_paise ? { formula: `ROUND(N${row}*P${row},2)`, result: rs(l.freight) } : rs(l.freight),
      l.total === l.freight ? { formula: `Q${row}`, result: rs(l.total) } : rs(l.total)];
    vals.forEach((v, n) => put(`${col(n)}${row}`, v, { box: true, fmt: n >= 11 && n <= 13 ? '#,##0.000' : n === 14 ? '#,##0' : n >= 15 ? '#,##0.00' : undefined }));
    row++;
  }
  const last = row - 1; const sum = row + 1;
  const total = (c: string, result: number, fmt: string) => put(`${c}${sum}`, { formula: `SUM(${c}16:${c}${last})`, result }, { bold: true, fmt, box: true });
  total('M', Number(b.qty('loaded')), '#,##0.000'); total('N', Number(b.qty('delivered')), '#,##0.000'); total('O', Number(b.qty('short')), '#,##0.000');
  total('Q', rs(b.freight), '#,##0.00'); total('R', rs(b.totals.base), '#,##0.00');
  put(`C${sum + 2}`, 'GST PAYABLE UNDER REVERSE CHARGES BASIS -NO', { bold: true });
  const t = b.totals; const at = sum + 4;
  const money: [string, ExcelJS.CellValue][] = [['Bill Amount', { formula: `R${sum}`, result: rs(t.base) }],
    ...(t.igst ? [[`IGST ${b.pct}%`, rs(t.igst)] as [string, ExcelJS.CellValue]] : [['SGST', rs(t.sgst)], ['CGST', rs(t.cgst)]] as [string, ExcelJS.CellValue][]),
    ['Round off+/-', rs(t.roundOff)]];
  money.forEach(([label, v], n) => { ws.mergeCells(`M${at + n}:Q${at + n}`); put(`M${at + n}`, label, { bold: true, box: true }); put(`R${at + n}`, v, { bold: true, fmt: '#,##0.00', box: true }); });
  const end = at + money.length;
  ws.mergeCells(`M${end}:Q${end}`); put(`M${end}`, 'Total Bill Amount', { bold: true, box: true });
  put(`R${end}`, { formula: `SUM(R${at}:R${end - 2})-R${end - 1}`, result: rs(t.gross) }, { bold: true, fmt: '#,##0.00', box: true });
  put(`B${at + 1}`, b.words, { bold: true });
  put(`N${end + 3}`, `For ${b.letterhead.company_name}`, { bold: true }); put(`N${end + 6}`, 'Authorised Signatory', { bold: true });
  ws.pageSetup.printArea = `A1:S${end + 8}`;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
