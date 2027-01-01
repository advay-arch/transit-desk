import { formatIst } from '@/lib/time';
import { pendingReturn } from '@/lib/trips';

/** Why it came back, shown until it is sent forward again. */
export function ReturnNote({ events }: { events: { kind: string; actor_name: string; at: Date | string; reason: string | null }[] }) {
  const last = events.at(-1); // an advance that came back reopens the trip: its reason matters to whoever re-confirms it
  const e = pendingReturn(events) ?? (last?.kind === 'advance_returned_reopened' ? last : null);
  return e ? <div className="blocker" role="status"><strong>Returned by {e.actor_name}:</strong> {e.reason} <span className="muted">({formatIst(e.at)})</span></div> : null;
}
