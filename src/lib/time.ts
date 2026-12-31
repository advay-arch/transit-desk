// Business dates and effective times are IST (UTC+05:30, no DST). Stored instants are UTC.
export const IST_OFFSET_MIN = 330;

export function istDateToUtcStart(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`bad date ${date}`);
  return new Date(`${date}T00:00:00+05:30`);
}

/** 'YYYY-MM-DDTHH:mm' (IST wall clock, e.g. from datetime-local) -> UTC Date. */
export function istLocalToUtc(local: string): Date {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::(\d{2}))?$/.exec(local);
  if (!m) throw new Error(`bad datetime ${local}`);
  return new Date(`${m[1]}T${m[2]}:${m[3] ?? '00'}+05:30`);
}

export function utcToIstParts(d: Date): { date: string; time: string } {
  const t = new Date(d.getTime() + IST_OFFSET_MIN * 60000).toISOString();
  return { date: t.slice(0, 10), time: t.slice(11, 16) };
}
export function istDate(d: Date): string { return utcToIstParts(d).date; }
/** A requisition is for today. Earlier days belong to a missing trip (`saved` keeps an old draft editable); later days never. */
export function tripDateProblem(date: string, today: string, missing: boolean, saved?: string | null): string {
  if (!date) return '';
  if (date > today) return 'The trip date cannot be in the future';
  return date < today && !missing && date !== saved ? 'A past date is only allowed on a missing trip (tick \u201cMissing trip\u201d on a new requisition)' : '';
}
export function formatIst(d: Date | string | null | undefined): string {
  if (!d) return '';
  const p = utcToIstParts(new Date(d));
  return `${p.date} ${p.time} IST`;
}

export function isValidDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** April–March financial year label of an IST date, e.g. 2027-03-31 -> 2026-27. */
export function fyOf(d: string): string { const y = Number(d.slice(0, 4)); const start = Number(d.slice(5, 7)) >= 4 ? y : y - 1; return `${start}-${String((start + 1) % 100).padStart(2, '0')}`; }
