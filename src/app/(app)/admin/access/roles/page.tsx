import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { ABILITIES, ROLE_LABEL, requireAbility, type Role } from '@/lib/access';
import { PageHead, Panel } from '@/components/ui';
import { AccessTabs } from '@/components/AccessTabs';

const GROUPS: [string, RegExp][] = [['Masters', /^(master|client|vendor|rate|place|route|driver|vehicle|petrol_pump)\./], ['Trips, advances and POD', /^(trip|advance|pod|delivery|fuel|work|editrequest)/], ['Billing and collections', /^(invoice|collection|receipt|note|fy|adjustment|resolution)/], ['Settlement, bank and Tally', /^(settlement|bank|tally|gst)/], ['Reports and archive', /^(report|archive|history|overdue)/], ['Administration', /^(employee|workflow|import|admin)/]];
const ROLES = Object.keys(ROLE_LABEL) as Role[];
export default async function RolePermissions() {
  const d = await runOrDenied(async (_db, a) => { requireAbility(a, 'employee.manage'); return true; });
  if (!d) notFound();
  const all = Object.keys(ABILITIES) as (keyof typeof ABILITIES)[]; const used = new Set<string>();
  const groups = GROUPS.map(([t, re]) => ({ t, rows: all.filter((k) => re.test(k) && !used.has(k)) })); groups.forEach((g) => g.rows.forEach((k) => used.add(k)));
  groups.push({ t: 'Other', rows: all.filter((k) => !used.has(k)) });
  return (<><PageHead title="People & access" desc="What each role may do. The Administrator can do everything. Read-only: permissions are fixed in the system and change only with an approved release, so nobody can widen a role by editing a setting. Scope (assigned clients, manager scope) is set per person." /><AccessTabs current="roles" />
    {groups.filter((g) => g.rows.length).map((g) => <Panel key={g.t} title={g.t}><div className="scrollx"><table><thead><tr><th>Ability</th>{ROLES.map((r) => <th key={r}>{ROLE_LABEL[r]}</th>)}</tr></thead><tbody>
      {g.rows.map((k) => <tr key={k}><td><code>{k}</code></td>{ROLES.map((r) => <td key={r}>{r === 'administrator' || (ABILITIES[k] as readonly Role[]).includes(r) ? <span aria-label="allowed">✓</span> : <span className="muted" aria-label="not allowed">–</span>}</td>)}</tr>)}</tbody></table></div></Panel>)}</>);
}
