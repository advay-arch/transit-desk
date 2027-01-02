// The Records tabs, in the order a new setup is entered. Saving a new record opens the next tab the person can add to.
import { type Actor, can } from './access';
import { IMPORT_ORDER } from './masters/registry';
import { canAdd, canImport, canSee } from './masters/service';

export const RECORD_TABS: { key: string; label: string; href: string }[] = [
  { key: 'client', label: 'Client', href: '/masters/client' }, { key: 'business_type', label: 'Business Type', href: '/masters/business_type' },
  { key: 'truck_type', label: 'Vehicle Type', href: '/masters/truck_type' }, { key: 'driver', label: 'Driver', href: '/masters/driver' },
  { key: 'vehicle', label: 'Vehicle', href: '/masters/vehicle' }, { key: 'vendor', label: 'Vendor', href: '/masters/vendor' },
  { key: 'diesel', label: 'Diesel', href: '/fuel' }, { key: 'place', label: 'Place', href: '/masters/place' }, { key: 'import', label: 'Import Data', href: '/imports' },
];
/** Rates sit under Client and petrol pumps under Diesel. */
const UNDER: Record<string, string> = { rate_line: 'client', petrol_pump: 'diesel' };

/** The tabs someone may open. Client opens on Rates for a person who sees rates but not clients. */
export const tabsFor = (a: Actor) => RECORD_TABS.flatMap((t) => t.key === 'import' ? (can(a, 'trip.create') || can(a, 'import.history') || IMPORT_ORDER.some((e) => canImport(a, e)) ? [t] : [])
  : t.key === 'client' && !canSee(a, 'client') ? (canSee(a, 'rate_line') ? [{ ...t, href: '/masters/rate_line' }] : [])
    : canSee(a, t.key === 'diesel' ? 'petrol_pump' : t.key) ? [t] : []);

const formOf = (a: Actor, key: string): string | null =>
  key === 'import' ? (IMPORT_ORDER.some((e) => canImport(a, e)) ? '/imports' : null)
    : key === 'diesel' ? (can(a, 'diesel.submit') ? '/fuel' : null)
      : canAdd(a, key) ? `/masters/${key}/new` : null;

/** The tabs after this one that this person can use, nearest first. A saved petrol pump leads to the diesel price, its own tab's other form. */
export function nextTabs(a: Actor, entity: string): { label: string; href: string }[] {
  const at = RECORD_TABS.findIndex((t) => t.key === (UNDER[entity] ?? entity));
  if (at < 0) return [];
  return RECORD_TABS.slice(entity === 'petrol_pump' ? at : at + 1).flatMap((t) => { const href = formOf(a, t.key); return href ? [{ label: t.label, href }] : []; });
}
