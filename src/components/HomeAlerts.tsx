import Link from 'next/link';
import { OverduePopup } from './OverduePopup';

type Alerts = Parameters<typeof OverduePopup>[0]['data'];
/** The overdue pop-up and the year-end archive reminder, shown on both home pages. */
export function HomeAlerts({ alerts, archive }: { alerts: Alerts; archive: { fy: string; days_left: number; next: string }[] }) {
  return (<>{(alerts.sections.receipts || alerts.sections.payables) && <OverduePopup data={alerts} />}
    {archive.map((p) => <div key={p.fy} role="status" className="card" style={{ borderColor: '#b54708' }}><strong>Archive {p.fy} before 1 April ({p.days_left >= 0 ? `${p.days_left} day(s) left` : `${-p.days_left} day(s) overdue`}).</strong> {p.next}. <Link href="/archive">Open the archive workflow →</Link></div>)}
  </>);
}
