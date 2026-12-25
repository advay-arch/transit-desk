// Excel output for Phase 3 queues, ageing, invoices and sales. Identifiers are written as text; user-entered text cannot run as a formula.
import ExcelJS from 'exceljs';

export type Col = { header: string; key: string; kind?: 'text' | 'id' | 'money' | 'int' | 'date' };
export interface Sheet { name: string; columns: Col[]; rows: Record<string, unknown>[] }

/** Cells starting with = + - @ (or control characters) are prefixed so a spreadsheet shows them as text. */
export const safeText = (v: unknown): string => { const s = String(v ?? ''); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };

export async function buildWorkbook(title: string, asOf: string, sheets: Sheet[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const info = wb.addWorksheet('Info');
  info.addRows([['Report', safeText(title)], ['As-of date (IST)', asOf], ['Source', 'Transit Desk (synthetic data); amounts in rupees, derived from integer paise'], ['Note', 'Identifiers are stored as text; money is before GST unless stated']]);
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    ws.columns = s.columns.map((c) => ({ header: c.header, key: c.key, width: Math.max(12, c.header.length + 2) }));
    ws.getRow(1).font = { bold: true };
    for (const r of s.rows) {
      const row = ws.addRow(s.columns.map((c) => {
        const v = r[c.key];
        if (v === null || v === undefined || v === '') return null;
        if (c.kind === 'money') return Number(BigInt(v as string | number | bigint)) / 100;
        if (c.kind === 'int') return Number(v);
        return safeText(v);
      }));
      s.columns.forEach((c, i) => { const cell = row.getCell(i + 1); if (c.kind === 'money') cell.numFmt = '#,##0.00'; else if (c.kind === 'id' || c.kind === 'text' || c.kind === 'date' || !c.kind) { cell.numFmt = '@'; if (cell.value !== null) cell.value = String(cell.value); } });
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
