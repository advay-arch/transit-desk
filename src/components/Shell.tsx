import type { NavItem } from './NavGroup';
import { SideNav } from './SideNav';
import { NotifyBell } from './NotifyBell';
import { signOut } from '@/app/actions';
import { ROLE_LABEL, can, type Actor } from '@/lib/access';

export function Shell({ actor, name, unread, children }: { actor: Actor; name: string; unread: number; children: React.ReactNode }) {
  const c = (a: Parameters<typeof can>[1]) => can(actor, a); const admin = c('employee.manage');
  const it = (show: boolean, href: string, label: string, exact?: boolean): NavItem[] => (show ? [{ href, label, exact }] : []);
  const groups: { title: string; open: boolean; items: NavItem[] }[] = [
    { title: 'Home', open: true, items: [...it(true, '/work', 'Work'), ...it(true, '/calendar', 'Calendar'), ...it(!admin, '/admin/work-allocation', 'Work allocation')] },
    { title: 'Trips & POD', open: true, items: [...it(true, '/trips', 'Trips'), ...it(c('trip.create'), '/trips/new', 'New requisition'), ...it(c('trip.create'), '/imports', 'Import daily trips'), ...it(c('reading.view'), '/fleet/readings', 'Fixed vehicle kms'), ...it(c('advance.view'), '/advances', 'Advances'), ...it(c('report.counts'), '/pods', 'POD register')] },
    { title: 'Billing & Receipts', open: true, items: [...it(c('report.counts'), '/billing', 'POD & billing'), ...it(c('invoice.view'), '/invoices', 'Client invoices'), ...it(c('receipt.record'), '/collections', 'Collections'), ...it(c('report.money'), '/overdue', 'Overdue')] },
    { title: 'Finance & Settlements', open: true, items: [...it(c('settlement.view'), '/settlements', 'Vendor settlement'), ...it(c('report.money') || c('report.vendor_payments'), '/ledger', 'Ledger'), ...it(c('bank.view'), '/bank', 'Bank payments'), ...it(c('tally.view'), '/tally', 'Tally export'), ...it(c('archive.prepare') && !admin, '/archive', 'Year archive')] },
    { title: 'Reports', open: true, items: it(c('report.money'), '/reports', 'Reports') },
    { title: 'Masters', open: false, items: [...it(true, '/masters', 'Setup order', true), ...it(true, '/masters/client', 'Clients'), ...it(true, '/masters/rate_line', 'Client Rate Master'), ...it(true, '/masters/place', 'Places'), ...it(true, '/masters/route', 'Routes'), ...it(true, '/masters/vendor', 'Vendors'), ...it(true, '/masters/driver', 'Drivers'), ...it(true, '/masters/vehicle', 'Vehicles'), ...it(true, '/masters/petrol_pump', 'Petrol Pumps'), ...it(true, '/fuel', 'Diesel Master'), ...it(!admin, '/imports', 'Import (CSV)'), ...it(c('import.history'), '/history', 'Old trips')] },
    { title: 'Admin', open: true, items: admin ? [...it(true, '/admin', 'Overview', true), ...it(true, '/admin/access', 'People & access'), ...it(true, '/admin/work-allocation', 'Work allocation'), ...it(true, '/admin/settings', 'Settings'), ...it(true, '/imports', 'Imports'), ...it(c('archive.prepare'), '/archive', 'Audit & archive')] : [] },
  ];
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <SideNav groups={groups.filter((g) => g.items.length)} />
      <main id="main">
        <header className="top"><form action="/search" role="search" className="topsearch"><input name="q" placeholder="Search masters" aria-label="Search masters" /></form><NotifyBell initial={unread} />
          <details className="acct"><summary aria-label={`Account: ${name}, ${ROLE_LABEL[actor.role]}`}>{name}</summary><div className="acctpanel"><p><strong>{name}</strong><br /><span className="muted">{ROLE_LABEL[actor.role]} · staging</span></p><p className="scope" title="Client scope applied on the server">{actor.assignedClientIds?.length ? `${actor.assignedClientIds.length} assigned client(s)` : 'All clients'}</p><form action={signOut}><button className="secondary sm">Sign out</button></form></div></details></header>
        {children}
      </main>
    </div>
  );
}
