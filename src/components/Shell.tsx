import { canImport } from '@/lib/masters/service';
import { IMPORT_ORDER } from '@/lib/masters/registry';
import { SideNav, type NavItem, type NavSection } from './SideNav';
import { NotifyBell } from './NotifyBell';
import { signOut } from '@/app/actions';
import { ROLE_LABEL, can, type Actor } from '@/lib/access';
import { fyOf, istDate } from '@/lib/time';

export function Shell({ actor, name, unread, children }: { actor: Actor; name: string; unread: number; children: React.ReactNode }) {
  const c = (a: Parameters<typeof can>[1]) => can(actor, a); const admin = c('employee.manage');
  const it = (show: boolean, href: string, label: string, exact?: boolean): NavItem[] => (show ? [{ href, label, exact }] : []);
  const fy = fyOf(istDate(new Date())); const y = Number(fy.slice(0, 4)); // "2026-27" -> 1 Apr 2026 to 31 Mar 2027
  const tripsFy = `/trips?from=${y}-04-01&to=${y + 1}-03-31`;
  const m = (e: string, label: string, extra?: Partial<NavItem>): NavItem[] => it(true, `/masters/${e}`, label).map((x) => ({ ...x, ...extra }));
  const importAny = c('trip.create') || c('import.history') || IMPORT_ORDER.some((e) => canImport(actor, e));
  // Order follows the work: request a trip, run it, advance it, bill the client, settle the vendor, pay.
  const sections: NavSection[] = [
    { title: 'Home', icon: 'check', items: [...it(true, '/time', 'Dashboard'), ...it(true, '/approvals', 'Approvals')] },
    { title: 'Operations', icon: 'truck', items: [...it(c('trip.create'), '/trips/new', 'New Requisition'), ...it(true, tripsFy, 'Current FY Trips'), ...it(c('trip.create'), '/imports?master=daily_trips', 'Import Trips'), ...it(c('reading.view'), '/fleet/readings', 'Fixed Vehicle Kms'), ...it(c('report.counts'), '/pods', 'POD Register')] },
    { title: 'Finance', icon: 'money', items: [...it(c('advance.view'), '/advances', 'Advance Approval'), ...it(c('report.vendor_payments'), '/ledger?party=vendor', 'Advance Ledger'), ...it(c('invoice.view'), '/invoices', 'Client Invoicing'), ...it(c('report.money'), '/ledger?party=client', 'Client Ledger'), ...it(c('report.money'), '/overdue', 'Client Overdue'), ...it(c('settlement.view'), '/settlements', 'Vendor F&F'), ...it(c('bank.view'), '/bank', 'Bank Payment')] },
    { title: 'Settings', icon: 'data', items: [
      ...it(admin, '/admin/access', 'Employee').map((x) => ({ ...x, head: 'Masters' })), ...m('client', 'Client', admin ? {} : { head: 'Masters' }), ...m('place', 'Place'), ...m('petrol_pump', 'Petrol Pump'), ...it(true, '/fuel', 'Diesel'), ...m('vendor', 'Vendor'), ...m('vehicle', 'Vehicle', { depth: 1 }), ...m('truck_type', 'Truck type', { depth: 1 }), ...m('business_type', 'Business type', { depth: 1 }), ...m('business_sub_type', 'Business sub type', { depth: 1 }), ...m('driver', 'Driver', { depth: 1 }),
      ...it(c('tally.view'), '/tally', 'Tally Export').map((x) => ({ ...x, head: 'Reports' })), ...it(c('report.counts'), '/billing?view=pod', 'POD Pending'), ...it(c('report.money'), '/collections?view=overdue', 'Overdue Statement'), ...it(c('report.money'), '/reports', 'Trip Report'),
      // Pages the list above does not name but the work still needs.
      ...it(c('receipt.record'), '/collections', 'Receipts').map((x) => ({ ...x, head: 'Also' })), ...it(importAny, '/imports', 'Import other data'), ...it(admin, '/admin', 'Admin overview', true), ...it(true, '/admin/work-allocation', 'Work allocation'), ...it(admin, '/admin/access-control', 'Access Control Levels'), ...it(admin, '/admin/settings', 'Settings'), ...it(c('import.history'), '/history', 'Old trips'), ...it(c('archive.prepare'), '/archive', 'Year archive')] },
  ];
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <SideNav sections={sections.filter((g) => g.items.length)} />
      <main id="main">
        <header className="top"><form action="/search" role="search" className="topsearch"><input name="q" placeholder="Search masters" aria-label="Search masters" /></form><NotifyBell initial={unread} />
          <details className="acct"><summary aria-label={`Account: ${name}, ${ROLE_LABEL[actor.role]}`}>{name}</summary><div className="acctpanel"><p><strong>{name}</strong><br /><span className="muted">{ROLE_LABEL[actor.role]} · staging</span></p><p className="scope" title="Client scope applied on the server">{actor.assignedClientIds?.length ? `${actor.assignedClientIds.length} assigned client(s)` : 'All clients'}</p><form action={signOut}><button className="secondary sm">Sign out</button></form></div></details></header>
        {children}
      </main>
    </div>
  );
}
