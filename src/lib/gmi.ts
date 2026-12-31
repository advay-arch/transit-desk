// The General Mills tax invoice: columns as on the client's sheet, filled from the invoice's own trips. One model for the print page and the Excel file.
import ExcelJS from 'exceljs';
import type { Db } from './db';
import { billTotals, rupeesInWords, type GmiLine } from './bill';
import { intraState, type getInvoice } from './invoices';
import { effectiveSettings } from './workflow';
import { safeText } from './xl';
import { GMI_LOGO, GMI_STAMP } from './gmi-logo';

export const GMI_COLUMNS = ['LR No', 'LR Date', 'From', 'To', 'Vehicle No', 'Goods', 'Party Invoice No', 'Arriving Date', 'Unloading Date', 'Eway Bill No', 'No of Package', 'Weight M.T./kg', 'Rate per Vehicle', 'Unloading Charges', 'Detention Charges', 'Amount'];
export const GMI_SUBJECT = 'Goods transport agency services for road transport';
const STATES: Record<string, string> = { '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim', '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya', '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh', '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka', '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry', '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh' };
export const dmy = (d: string) => d ? d.slice(0, 10).split('-').reverse().join('-') : '-';
/** The amount as the client writes it: "Rupees … One Hundred And Nineteen Rupees And Sixty Four Paise Only." */
export const gmiWords = (paise: bigint) => {
  const [rupees, p] = [paise - (paise % 100n), paise % 100n];
  const words = (x: bigint) => rupeesInWords(x).replace(/^\( RUPEES : | ONLY \)$/g, '').replace(/HUNDRED (?=(?!THOUSAND|LAKH|CRORE)[A-Z]+(?: (?!THOUSAND|LAKH|CRORE)[A-Z]+)?$)/, 'HUNDRED AND ');
  const paiseWords = p ? ` RUPEES AND ${words(p * 100n)} PAISE` : '';
  return 'Rupees ' + `${words(rupees)}${paiseWords}`.toLowerCase().replace(/\blakh\b/g, 'lac').replace(/\b\w/g, (c) => c.toUpperCase()) + ' Only.';
};

export async function gmiDoc(db: Db, g: Awaited<ReturnType<typeof getInvoice>>) {
  const i = g.invoice;
  const frozen = i.status === 'approved' ? i.snapshot : null; // an issued invoice never changes with later master or settings edits
  const letterhead = (frozen?.letterhead ?? (await effectiveSettings(db)).letterhead) as Record<string, string>;
  const client = (frozen?.client ?? { ...(await db.query('select name, address, site_code from clients where id=$1', [i.client_id])).rows[0], gstin: i.billing_gstin }) as { name: string; address: string | null; gstin: string | null; site_code: string | null };
  const lines = g.lrs.filter((l: any) => l.active || i.status === 'rejected').map((l: any) => {
    const b = l.bill as GmiLine;
    return { ...b, id: l.id as string, lr_no: l.lr_no as string, amount: BigInt(l.base_paise) + BigInt(l.adjustments_paise) };
  }).map((l) => ({ ...l, other: l.amount - BigInt(l.rate_paise) - BigInt(l.unloading_paise) - BigInt(l.detention_paise) }));
  const base = BigInt(i.base_paise);
  const totals = billTotals(base, String(i.tax_pct), i.bill_format, intraState(letterhead.gstin, i.billing_gstin));
  const code = (i.billing_gstin ?? letterhead.gstin ?? '').slice(0, 2);
  const eway = [...new Set(lines.map((l) => l.eway_bill).filter(Boolean))];
  return {
    approved: i.status === 'approved', invoiceNo: i.invoice_no as string, date: dmy(String(i.invoice_date)), eway: eway.length === 1 ? eway[0] : eway.length ? 'N.A.' : '-', placeCode: code, place: STATES[code] ?? '-',
    pct: Number(i.tax_pct), letterhead, client, lines, totals, words: gmiWords(totals.gross), hasOther: lines.some((l) => l.other !== 0n),
  };
}
export type GmiDoc = Awaited<ReturnType<typeof gmiDoc>>;
/** One printed row, in column order. Charges the sheet has no column for get their own, only when there are any. */
export const gmiColumns = (b: GmiDoc) => b.hasOther ? [...GMI_COLUMNS.slice(0, 15), 'Other Charges', 'Amount'] : GMI_COLUMNS;
export const gmiCells = (b: GmiDoc, l: GmiDoc['lines'][number]): (string | bigint)[] => [l.lr_no, dmy(l.lr_date), l.from, l.to, l.vehicle_no, l.goods || '-', l.party_invoice_no || '-', dmy(l.arriving_date), dmy(l.unloading_date), l.eway_bill || '-', l.packages || '-', l.weight,
  BigInt(l.rate_paise), BigInt(l.unloading_paise), BigInt(l.detention_paise), ...(b.hasOther ? [l.other] : []), l.amount];

// ---------- the sheet ----------
/** Widths of columns B to Q on the client's sheet, in Excel units. */
const WIDTHS = [10.57, 17.14, 9.14, 12.43, 17.29, 17, 12.29, 10.57, 12.86, 9.14, 9.14, 9.14, 9.14, 9.14, 9.14, 14.43];
export interface Cell { row: number; col: number; cols?: number; rows?: number; value: string | number; formula?: string; money?: boolean; bold?: boolean; size?: number; align?: 'center' | 'right'; grid?: boolean }
export interface Sheet { widths: number[]; heights: Record<number, number>; last: number; cells: Cell[]; heavy: number[]; thin: number[] }

/** One description of the client's sheet (same rows, columns, merges and lines), drawn by both the print page and the Excel file.
 * `col` 0 is sheet column B. `heavy` and `thin` are rows that carry a line along their top edge. */
export function gmiSheet(b: GmiDoc): Sheet {
  const cols = gmiColumns(b); const n = cols.length; const end = n - 1; const h = b.letterhead; const t = b.totals;
  const widths = b.hasOther ? [...WIDTHS.slice(0, 15), 9.14, WIDTHS[15]] : WIDTHS;
  const L = (i: number) => String.fromCharCode(66 + i);
  const rs = (p: bigint) => Number(p) / 100;
  const cells: Cell[] = [];
  const add = (row: number, col: number, value: string | number, o: Omit<Cell, 'row' | 'col' | 'value'> = {}) => cells.push({ row, col, value, ...o });
  const bold = { bold: true, size: 12 };

  add(3, 5, [h.company_name.toUpperCase(), h.address, [h.phone && `Mob No: ${h.phone}`, h.email && `e-mail - ${h.email}`].filter(Boolean).join('. ')].filter(Boolean).join('\n'), { cols: 9, rows: 3, bold: true, size: 14, align: 'center' });
  [['Invoice No', b.invoiceNo], ['Invoice Date', b.date], ['E-Way Bill No', b.eway], ['GSTN No', h.gstin], ['SAC Code', h.sac || '-'], ['Place of Supply', b.place]]
    .forEach(([k, v], i) => { add(7 + i, 0, k!, { cols: 2, ...bold }); add(7 + i, 2, `: ${v ?? ''}`, { cols: i === 5 ? 2 : 6, ...bold }); });
  add(12, 4, 'Code', bold); add(12, 5, `: ${b.placeCode}`, bold);
  const right = { cols: n - 8 };
  add(7, 8, 'Bill To:', { ...right, ...bold });
  [b.client.name, ...(b.client.address ?? '').split('\n')].filter(Boolean).slice(0, 5).forEach((x, i) => add(8 + i, 8, x, { ...right, bold: i === 0, size: i === 0 ? 12 : 11 }));
  add(13, 8, 'GSTN No', bold); add(13, 9, `: ${b.client.gstin || '-'}`, { cols: n - 9, ...bold });
  add(14, 8, 'Site Code:', bold); add(14, 9, b.client.site_code || '-', { cols: n - 9, ...bold });
  add(16, 0, 'Particulars & Description', { cols: 3, ...bold }); add(16, 3, `:   ${GMI_SUBJECT}`, { cols: n - 3 });
  cols.forEach((x, i) => add(17, i, x, { ...bold, align: 'center', grid: true }));

  let row = 18;
  for (const l of b.lines) { // each LR is two sheet rows, merged, as on the client's sheet
    gmiCells(b, l).forEach((v, i) => add(row, i, typeof v === 'bigint' ? rs(v) : i === 11 ? Number(v) : v, {
      rows: 2, align: 'center', grid: true, money: i === end, formula: i === end ? `SUM(${L(12)}${row}:${L(end - 1)}${row})` : undefined }));
    row += 2;
  }
  const sum = row + 1; const Q = L(end); const half = b.pct / 2;
  add(sum, end, rs(t.base), { formula: `SUM(${Q}18:${Q}${row - 1})`, money: true, bold: true, align: 'right' });
  ([[`CGST @${half}% :`, t.cgst, `ROUND(${Q}${sum}*${half}%,2)`], [`SGST @${half}% :`, t.sgst, `ROUND(${Q}${sum}*${half}%,2)`], [`IGST @${b.pct}% :`, t.igst, `ROUND(${Q}${sum}*${b.pct}%,2)`], ['Total Amount :', t.gross, `SUM(${Q}${sum}:${Q}${sum + 3})`]] as [string, bigint, string][])
    .forEach(([k, v, f], i) => { add(sum + 1 + i, end - 2, k, { cols: 2, align: 'right', ...bold }); add(sum + 1 + i, end, v ? rs(v) : '-', { formula: v ? f : undefined, money: true, bold: i === 3, align: 'right' }); });
  const words = sum + 5; add(words, 0, 'Amount (in words)', { cols: 2, ...bold }); add(words, 2, `: ${b.words}`, { cols: n - 2, ...bold });
  const bank = words + 2;
  [['A/C NAME', h.bank_account_name], ['BANK', h.bank_name], ['ACCOUNT NO', h.bank_account_no], ['IFSC CODE', h.bank_ifsc], ['BRANCH', h.bank_branch], ['PAN NO', h.pan]]
    .forEach(([k, v], i) => { add(bank + i, 0, k!, { cols: 2, ...bold }); add(bank + i, 2, `: ${v ?? ''}`, { cols: 6, ...bold }); });
  add(bank, 9, `For ${h.company_name.toUpperCase()}`, { cols: n - 9, align: 'center', ...bold });
  const terms = bank + 6; const lines = (h.terms ?? '').split('\n').filter(Boolean);
  add(terms, 0, 'T&C:', { cols: n });
  lines.forEach((x, i) => add(terms + 1 + i, 0, x, { cols: n }));
  return { widths, cells, last: terms + Math.max(lines.length, 2), heights: { 2: 14.45, 3: 18.6, 4: 18.75, 5: 18.75, 17: 46.5 }, heavy: [2, 7, 15, 16, bank, terms], thin: [17, sum, sum + 1, sum + 2, sum + 3, sum + 4, words, words + 1] };
}

export async function gmiWorkbook(b: GmiDoc): Promise<Buffer> {
  const s = gmiSheet(b); const n = s.widths.length;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Sheet1', { views: [{ showGridLines: false }], pageSetup: { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, horizontalCentered: true, margins: { left: 0.71, right: 0.71, top: 0.75, bottom: 0.75, header: 0.31, footer: 0.31 } } });
  [9.14, ...s.widths].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  Object.entries(s.heights).forEach(([r, h]) => { ws.getRow(Number(r)).height = h; });
  for (const c of s.cells) {
    const top = ws.getCell(c.row, c.col + 2);
    if (c.cols! > 1 || c.rows! > 1) ws.mergeCells(c.row, c.col + 2, c.row + (c.rows ?? 1) - 1, c.col + 1 + (c.cols ?? 1));
    const v = typeof c.value === 'string' && c.value !== '-' ? safeText(c.value) : c.value; // a lone dash is the sheet's blank, not a formula
    top.value = c.formula ? { formula: c.formula, result: c.value as number } : v;
    top.font = { name: 'Calibri', size: c.size ?? 11, bold: c.bold };
    top.alignment = { wrapText: c.grid || c.rows! > 1, vertical: 'middle', horizontal: c.align };
    if (c.money) top.numFmt = '_ * #,##0.00_ ;_ * -#,##0.00_ ;_ * "-"??_ ;_ @_ ';
  }
  const thin = { style: 'thin' as const }; const medium = { style: 'medium' as const };
  const edge = (r: number, col: number, side: 'top' | 'bottom' | 'left' | 'right', line: typeof thin | typeof medium) => { const c = ws.getCell(r, col); c.style = { ...c.style, border: { ...c.style.border, [side]: line } }; }; // a fresh style: merged cells share one object
  for (const r of s.thin) for (let i = 0; i < n; i++) edge(r, i + 2, 'top', thin);
  for (const c of s.cells.filter((x) => x.grid)) for (let r = c.row; r < c.row + (c.rows ?? 1); r++) for (const side of ['top', 'bottom', 'left', 'right'] as const) edge(r, c.col + 2, side, thin);
  for (const r of s.heavy) for (let i = 0; i < n; i++) edge(r, i + 2, 'top', medium);
  for (let r = s.heavy[0]; r <= s.last; r++) { edge(r, 2, 'left', medium); edge(r, n + 1, 'right', medium); }
  for (let i = 0; i < n; i++) edge(s.last, i + 2, 'bottom', medium);
  ws.addImage(wb.addImage({ base64: GMI_LOGO, extension: 'jpeg' }), { tl: { col: 1.1, row: 1.3 }, ext: { width: 170, height: 71 } });
  const signRow = s.cells.find((c) => c.value === `For ${b.letterhead.company_name.toUpperCase()}`)!.row; // the stamp sits just under it
  if (b.approved) ws.addImage(wb.addImage({ base64: GMI_STAMP, extension: 'jpeg' }), { tl: { col: 12.3, row: signRow }, ext: { width: 122, height: 79 } });
  ws.pageSetup.printArea = `A1:${String.fromCharCode(65 + n)}${s.last}`;
  return Buffer.from(await wb.xlsx.writeBuffer());
}
