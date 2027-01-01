import { canImport } from '@/lib/masters/service';
import { IMPORT_ORDER } from '@/lib/masters/registry';
import Link from 'next/link';
import { Icon } from './Icons';
import { SideNav, SubNav, type NavItem, type NavSection } from './SideNav';
import { NotifyBell } from './NotifyBell';
import { FormMemory } from './FormMemory';
import { LiveCheck } from './LiveCheck';
import { signOut } from '@/app/actions';
import { ROLE_LABEL, can, type Actor, canVendorLedger } from '@/lib/access';
import { fyOf, istDate } from '@/lib/time';

export function Shell({ actor, name, unread, children }: { actor: Actor; name: string; unread: number; children: React.ReactNode }) {
  const c = (a: Parameters<typeof can>[1]) => can(actor, a); const admin = c('employee.manage');
  const it = (show: boolean, href: string, label: string, exact?: boolean): NavItem[] => (show ? [{ href, label, exact }] : []);
  // Operations never gets the Finance area: managers and the Head read price, UTR and balance on the trip, and sign off advances from Approvals.
  const opsNoFinance = actor.role.startsWith('operations_') && !Object.entries(actor.overrides ?? {}).some(([k, on]) => on && /^(advance\.(finance|prepare|verify|utr)|invoice|receipt|settlement|bank|tally)\./.test(`${k}.`));
  const seesRates = c('rate.write') || c('rate.approve') || c('trip.financials.view');
  const initials = name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const fy = fyOf(istDate(new Date())); const y = Number(fy.slice(0, 4)); // "2026-27" -> 1 Apr 2026 to 31 Mar 2027
  const tripsFy = `/trips?from=${y}-04-01&to=${y + 1}-03-31`;
  const m = (e: string, label: string): NavItem[] => it(true, `/masters/${e}`, label);
  const importAny = c('trip.create') || c('import.history') || IMPORT_ORDER.some((e) => canImport(actor, e));
  // One sidebar entry per area; an area's pages show as a single row above the page. Order follows the work.
  const sections: NavSection[] = [
    { title: 'Home', icon: 'grid', flat: true, items: [{ href: '/time', label: 'Dashboard', icon: 'grid' }, { href: '/approvals', label: 'Approvals', icon: 'check' }] },
    { title: 'Trips', icon: 'truck', items: [...it(true, tripsFy, 'Current FY Trips'), ...it(c('trip.create'), '/trips/new', 'New Requisition'), ...it(c('report.counts'), '/pods', 'POD Register'), ...it(c('reading.view'), '/fleet/readings', 'Fixed Vehicle Kms'), ...it(c('trip.create'), '/imports?master=daily_trips', 'Import Trips'), ...it(c('import.history'), '/history', 'Old trips')] },
    { title: 'Finance', icon: 'money', items: opsNoFinance ? [] : [...it(c('advance.view'), '/advances', 'Advance Approval'), ...it(canVendorLedger(actor), '/ledger?party=vendor', 'Advance Ledger'), ...it(c('invoice.view'), '/invoices', 'Client Invoicing'), ...it(c('receipt.record'), '/collections', 'Receipts'), ...it(c('report.money'), '/ledger?party=client', 'Client Ledger'), ...it(c('settlement.view'), '/settlements', 'Vendor F&F'), ...it(c('bank.view'), '/bank', 'Bank Payment'), ...it(c('tally.view'), '/tally', 'Tally Export')] },
    { title: 'Records', icon: 'data', items: [...m('client', 'Client'), ...(seesRates ? m('rate_line', 'Rates') : []), ...m('vendor', 'Vendor'), ...m('driver', 'Driver'), ...m('vehicle', 'Vehicle'), ...m('place', 'Place'), ...m('petrol_pump', 'Petrol Pump'), ...it(true, '/fuel', 'Diesel'), ...m('truck_type', 'Truck type'), ...m('business_type', 'Business type'), ...it(importAny, '/imports', 'Import data')] },
    { title: 'Reports', icon: 'chart', items: [...it(c('report.money'), '/reports', 'Trip Report'), ...it(c('report.counts'), '/billing?view=pod', 'POD Pending'), ...it(c('report.money'), '/overdue', 'Client Overdue'), ...it(c('receipt.record'), '/collections?view=overdue', 'Overdue Statement'), ...it(c('archive.prepare'), '/archive', 'Year archive')] },
    { title: 'Setup', icon: 'gear', items: [...it(admin, '/admin/access', 'Employee'), ...it(admin, '/admin/access-control', 'Access Control Levels'), ...it(true, '/admin/work-allocation', 'Work allocation'), ...it(admin, '/admin/settings', 'Settings'), ...it(admin, '/admin', 'Admin overview', true)] },
  ];
  return (
    <div className="shell">
      <a className="skip" href="#main">Skip to content</a>
      <SideNav sections={sections.filter((g) => g.items.length)} />
      <main id="main">
        <header className="top"><form action="/search" role="search" className="topsearch"><input name="q" placeholder="Search LR, client, vehicle…" aria-label="Search trips and records" /></form><NotifyBell initial={unread} />
          <details className="acct"><summary aria-label={`Account: ${name}, ${ROLE_LABEL[actor.role]}`}><span className="avatar" aria-hidden="true">{initials}</span><span className="acctname">{name}<small>{ROLE_LABEL[actor.role]}</small></span></summary>
            <div className="acctpanel">
              <div className="acctwho"><span className="avatar lg" aria-hidden="true">{initials}</span><p><strong>{name}</strong><span className="muted">{ROLE_LABEL[actor.role]}</span></p></div>
              <p className="acctchips"><span className="scope" title="Client scope applied on the server">{actor.assignedClientIds?.length ? `${actor.assignedClientIds.length} assigned client(s)` : 'All clients'}</span><span className="scope env">Staging</span></p>
              <ul><li><Link href="/notifications"><Icon name="bell" />Notifications{unread > 0 && <b>{unread}</b>}</Link></li>
                {admin && <li><Link href="/admin/settings"><Icon name="gear" />Settings</Link></li>}
                {c('employee.manage') && <li><Link href="/admin/access"><Icon name="grid" />People and access</Link></li>}</ul>
              <form action={signOut}><button className="secondary">Sign out</button></form></div></details></header>
        <SubNav sections={sections} />
        <FormMemory user={actor.employeeId} />
        <LiveCheck />
        {children}
      </main>
    </div>
  );
}
