// Client bill formats: pure money and wording helpers, shared by the invoice form (browser) and the server.
import { pctToBp, taxOn } from './tax';

export const BILL_FORMATS = [{ value: 'standard', label: 'Standard invoice' }, { value: 'jsw_cement', label: 'JSW Cement freight bill' }, { value: 'gmi', label: 'General Mills tax invoice' }];
/** One trip row of a General Mills invoice, as stored on invoice_lrs.bill. Money is paise as text. */
export interface GmiLine {
  lr_date: string; from: string; to: string; vehicle_no: string; goods: string; party_invoice_no: string; arriving_date: string; unloading_date: string;
  eway_bill: string; packages: string; weight: string; rate_paise: string; unloading_paise: string; detention_paise: string;
}
/** Columns the preparer may correct before approval: none of them changes the money. */
export const GMI_EDIT: [keyof GmiLine, string][] = [['goods', 'Goods'], ['party_invoice_no', 'Party invoice no.'], ['arriving_date', 'Arriving date'], ['unloading_date', 'Unloading date'], ['eway_bill', 'E-way bill no.'], ['packages', 'Packages'], ['weight', 'Weight MT']];

/** An empty field on a General Mills invoice. `name` says where it is saved: company.*, client.* or line.<id>.*.
 * `optional` ones may simply not apply: left empty they print as a dash and do not hold up approval. */
export interface Blank { name: string; label: string; date?: boolean; optional?: boolean }
const OPTIONAL = new Set(['company.sac', 'client.gstin', 'client.site_code', 'line.eway_bill', 'line.packages', 'line.party_invoice_no']);
const COMPANY_FIELDS = [['company_name', 'Company name'], ['address', 'Company address'], ['phone', 'Mobile'], ['email', 'E-mail'], ['gstin', 'Company GSTIN'], ['pan', 'PAN'], ['sac', 'SAC code'], ['bank_account_name', 'Bank account name'], ['bank_name', 'Bank'], ['bank_account_no', 'Bank account number'], ['bank_ifsc', 'IFSC'], ['bank_branch', 'Branch'], ['terms', 'Invoice terms']];
const CLIENT_FIELDS = [['address', 'Client address'], ['gstin', 'Client GSTIN'], ['site_code', 'Site code']];
export function gmiBlanks(company: object, client: object, lines: { id: string; lr_no: string; bill: object }[]): Blank[] {
  const empty = (o: object, k: string) => !String((o as Record<string, unknown>)[k] ?? '').trim();
  const blank = (kind: string, field: string, name: string, label: string): Blank => ({ name, label, ...(field.endsWith('_date') ? { date: true } : {}), ...(OPTIONAL.has(`${kind}.${field}`) ? { optional: true } : {}) });
  return [
    ...COMPANY_FIELDS.filter(([k]) => empty(company, k)).map(([k, l]) => blank('company', k, `company.${k}`, l)),
    ...CLIENT_FIELDS.filter(([k]) => empty(client, k)).map(([k, l]) => blank('client', k, `client.${k}`, l)),
    ...lines.flatMap((x) => GMI_EDIT.filter(([k]) => empty(x.bill, k)).map(([k, l]) => blank('line', k, `line.${x.id}.${k}`, `${x.lr_no}: ${l}`))),
  ];
}

/** One LR row of a freight bill, as stored on invoice_lrs.bill. Money is paise as text. */
export interface BillLine {
  consignor_invoice_no: string; consignor_invoice_date: string; sales_document: string; shipment_no: string;
  vehicle_no: string; consignee: string; city_code: string; destination: string; product: string;
  loaded: string; delivered: string; rate_paise: string | null; freight_paise: string;
}

const milli = (t: string) => { const [a, b = ''] = String(t).split('.'); return BigInt(a) * 1000n + BigInt(b.padEnd(3, '0').slice(0, 3)); };
export const atRate = (ratePaise: bigint, tonnes: string) => (ratePaise * milli(tonnes) + 500n) / 1000n;
/** The per-tonne rate behind a saved freight amount, only if it reproduces that amount exactly (else it was a lump sum). */
export function rateOf(basePaise: bigint, tonnes: string): bigint | null {
  const m = milli(tonnes); if (m <= 0n) return null;
  const r = (basePaise * 1000n + m / 2n) / m;
  return atRate(r, tonnes) === basePaise ? r : null;
}
export const shortQty = (loaded: string, delivered: string) => { const d = milli(loaded) - milli(delivered); return `${d / 1000n}.${String(d % 1000n).padStart(3, '0')}`; };
/** Freight is rate x DELIVERED quantity; a lump-sum price does not change with quantity. */
export function freightFor(basePaise: bigint, loaded: string, delivered: string, lumpSum = false): { rate: bigint | null; freight: bigint } {
  const rate = lumpSum ? null : rateOf(basePaise, loaded);
  return { rate, freight: rate === null ? basePaise : atRate(rate, delivered) };
}
export const validQty = (q: string, loaded: string) => /^\d{1,7}(\.\d{1,3})?$/.test(q) && milli(q) <= milli(loaded);

/** Invoice totals. A freight bill splits GST in two equal halves (intra-state) and rounds the total to the rupee. */
export function billTotals(base: bigint, pct: string, format: string, intraState = true) {
  if (format === 'gmi') { // half the rate each as CGST and SGST, to the paisa, no rounding off
    const half = intraState ? (base * pctToBp(pct) + 10000n) / 20000n : 0n; const igst = intraState ? 0n : taxOn(base, pct);
    return { base, sgst: half, cgst: half, igst, tax: half * 2n + igst, roundOff: 0n, gross: base + half * 2n + igst };
  }
  if (format !== 'jsw_cement') { const tax = taxOn(base, pct); return { base, sgst: 0n, cgst: 0n, igst: tax, tax, roundOff: 0n, gross: base + tax }; }
  const half = intraState ? (base * pctToBp(pct) + 10000n) / 20000n : 0n;
  const igst = intraState ? 0n : taxOn(base, pct);
  const tax = half * 2n + igst; const gross = ((base + tax + 50n) / 100n) * 100n;
  return { base, sgst: half, cgst: half, igst, tax, roundOff: base + tax - gross, gross };
}

const ONES = ['', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE', 'TEN', 'ELEVEN', 'TWELVE', 'THIRTEEN', 'FOURTEEN', 'FIFTEEN', 'SIXTEEN', 'SEVENTEEN', 'EIGHTEEN', 'NINETEEN'];
const TENS = ['', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY'];
const small = (n: number): string => n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim();
const words = (n: number): string => [[10000000, 'CRORE'], [100000, 'LAKH'], [1000, 'THOUSAND'], [100, 'HUNDRED']].reduce<{ n: number; out: string[] }>((s, [size, name]) => {
  const q = Math.floor(s.n / (size as number));
  return q ? { n: s.n % (size as number), out: [...s.out, `${q >= 100 ? words(q) : small(q)} ${name}`] } : s;
}, { n, out: [] }).out.concat(small(n % 100)).filter(Boolean).join(' ');
export const rupeesInWords = (paise: bigint) => {
  const r = Number(paise / 100n), p = Number(paise % 100n);
  return `( RUPEES : ${words(r) || 'ZERO'}${p ? ` AND ${small(p)} PAISE` : ''} ONLY )`;
};

const EDIT_KEY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(consignor_invoice_no|consignor_invoice_date|sales_document|shipment_no|city_code|product|delivered|goods|party_invoice_no|arriving_date|unloading_date|eway_bill|packages|weight)$/i;
/** Form fields "<line id>.<column>" grouped by line. Only real ids and known columns, so a crafted name such as __proto__.x is ignored. */
export function billEdits(fields: Iterable<[string, unknown]>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [k, v] of fields) { const m = EDIT_KEY.exec(k); if (m) (out[m[1]] ??= {})[m[2]] = String(v); }
  return out;
}
