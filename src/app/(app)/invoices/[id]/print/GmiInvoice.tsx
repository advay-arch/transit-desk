import { gmiSheet, type Cell, type GmiDoc } from '@/lib/gmi';
import { GMI_LOGO, GMI_STAMP } from '@/lib/gmi-logo';

const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const PT = 1.05; // sheet points to screen pixels once the sheet is scaled to A4 landscape

/** The printed General Mills invoice: the client's sheet, cell for cell. */
export function GmiInvoice({ b }: { b: GmiDoc }) {
  const s = gmiSheet(b); const n = s.widths.length; const total = s.widths.reduce((a, w) => a + w, 0);
  const at = new Map(s.cells.map((c) => [`${c.row}.${c.col}`, c]));
  const signRow = s.cells.find((c) => c.value === `For ${b.letterhead.company_name.toUpperCase()}`)!.row;
  const covered = new Set(s.cells.flatMap((c) => Array.from({ length: (c.rows ?? 1) * (c.cols ?? 1) }, (_, i) => `${c.row + Math.floor(i / (c.cols ?? 1))}.${c.col + (i % (c.cols ?? 1))}`).slice(1)));
  const border = (row: number, col: number, c?: Cell) => {
    if (c?.grid) return { border: '1px solid #000' };
    const rows = c?.rows ?? 1; const span = c?.cols ?? 1;
    return {
      borderTop: s.heavy.includes(row) ? '2px solid #000' : s.thin.includes(row) ? '1px solid #000' : undefined,
      borderBottom: row + rows - 1 === s.last ? '2px solid #000' : undefined,
      borderLeft: col === 0 && row >= s.heavy[0] ? '2px solid #000' : undefined,
      borderRight: col + span === n && row >= s.heavy[0] ? '2px solid #000' : undefined,
    };
  };
  return (<div className="print-sheet gmi-sheet">
    <style>{'@page { size: A4 landscape; margin: 8mm; } .gmi-sheet { color: #000; background: #fff; overflow-x: auto; } .gmi-sheet table { border-collapse: collapse; table-layout: fixed; width: 100%; min-width: 1000px; font-family: Calibri, Carlito, Arial, sans-serif; line-height: 1.2; } .gmi-sheet td { padding: 0 3px; white-space: pre-wrap; vertical-align: middle; overflow-wrap: anywhere; border: 0; } .gmi-sheet img { position: absolute; top: 2px; left: 6px; width: 140px; } .gmi-sheet img.gmi-sign { top: 0; left: 40%; width: 110px; } @media print { .gmi-sheet table { min-width: 0; } }'}</style>
    <table data-nopage><colgroup>{s.widths.map((w, i) => <col key={i} style={{ width: `${(w / total) * 100}%` }} />)}</colgroup><tbody>
      {Array.from({ length: s.last }, (_, r) => r + 1).map((row) => <tr key={row} style={{ height: (s.heights[row] ?? 15) * PT }}>
        {s.widths.map((_, col) => {
          if (covered.has(`${row}.${col}`)) return null;
          const c = at.get(`${row}.${col}`);
          return <td key={col} colSpan={c?.cols} rowSpan={c?.rows} style={{ ...border(row, col, c), fontWeight: c?.bold ? 700 : 400, fontSize: c?.grid && row === 17 ? 10 : (c?.size ?? 11) * PT, overflowWrap: c?.grid && row === 17 ? 'normal' : undefined, textAlign: c?.align, position: (row === 2 && col === 0) || (row === signRow + 1 && col === 11) ? 'relative' : undefined }}>
            {row === 2 && col === 0 ? <img src={GMI_LOGO} alt={b.letterhead.company_name} /> : null}
            {b.approved && row === signRow + 1 && col === 11 ? <img className="gmi-sign" src={GMI_STAMP} alt="Company stamp and authorised signature" /> : null}
            {c ? (c.money && typeof c.value === 'number' ? inr.format(c.value) : c.value) : null}</td>;
        })}
      </tr>)}
    </tbody></table>
  </div>);
}
