// Money is integer paise. Parsing is exact (no floats).
export function rupeesToPaise(input: string | number): bigint | null {
  const s = String(input).trim().replace(/,/g, '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
}
export function paiseToRupees(p: bigint | number | string | null | undefined): string {
  if (p === null || p === undefined || p === '') return '';
  const n = BigInt(p);
  const neg = n < 0n; const a = neg ? -n : n;
  return `${neg ? '-' : ''}${a / 100n}.${String(a % 100n).padStart(2, '0')}`;
}
export function formatInr(p: bigint | number | string | null | undefined): string {
  if (p === null || p === undefined || p === '') return '';
  const s = paiseToRupees(p); const [i, f] = s.split('.');
  const neg = i.startsWith('-'); const digits = neg ? i.slice(1) : i;
  const last3 = digits.slice(-3); const rest = digits.slice(0, -3);
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3 : last3;
  return `${neg ? '-' : ''}₹${grouped}.${f}`;
}
