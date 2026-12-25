// Pure money/tax helpers shared by the invoice form (browser) and the server.
/** "18" or "18.5" -> hundredths of a percent, exactly. */
export function pctToBp(pct: string | number): bigint {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(pct).trim()); if (!m) throw new Error(`bad percentage ${pct}`);
  return BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0') || '0');
}
/** One rounding policy for tax: half-up, once per invoice on the pre-tax base. */
export const taxOn = (basePaise: bigint, pct: string) => (basePaise * pctToBp(pct) + 5000n) / 10000n;
