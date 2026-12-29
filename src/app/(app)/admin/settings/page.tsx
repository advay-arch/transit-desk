import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { effectiveSettings, settingsHistory } from '@/lib/workflow';
import { GROUP_LABEL, TABS, changeLog, summary, type Rev } from '@/lib/settings-labels';
import { requireAbility } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { PageHead } from '@/components/ui';
import { settingsAction } from '@/app/actions';
import { formatIst } from '@/lib/time';

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => <label className="f">{label}{children}{hint && <span className="help">{hint}</span>}</label>;
const Later = () => <details className="later"><summary>Why, and when it starts</summary>
  <label className="f">Why are you changing it? (optional, kept in the change log)<input name="reason" maxLength={200} /></label>
  <label className="f">Starts from (IST, blank = now)<input type="datetime-local" name="effective_from" /></label></details>;

/** One setting group: what is in force now, the form, and who last changed it. */
const Card = ({ id, title, desc, group, cur, log, children }: { id: string; title: string; desc: string; group: string; cur: Record<string, unknown>; log: ReturnType<typeof changeLog>; children: React.ReactNode }) => {
  const last = log.find((l) => l.setting_group === group && new Date(l.effective_from) <= new Date());
  return <section id={id} className="fsec"><h3>{title}</h3><p className="muted">{desc}</p>
    <p className="meta" role="note"><strong>In force now:</strong> {summary(group, cur).join(' · ')}.{' '}
      {last ? <>Last changed {formatIst(last.effective_from as Date)} by {last.who ?? 'the system'}.</> : 'Never changed: the built-in values apply.'}</p>
    {children}</section>;
};

export default async function Settings({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams;
  const tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : 'trips';
  const d = await runOrDenied(async (db, a) => { requireAbility(a, 'workflow.write'); return { cur: await effectiveSettings(db), hist: await settingsHistory(db) }; });
  if (!d) notFound();
  const c = d.cur; const ap = c.advance_policy;
  const log = changeLog(d.hist as Rev[]);
  const upcoming = log.filter((l) => new Date(l.effective_from) > new Date());
  return (<><PageHead title="Settings" desc="The rules the whole team works to. Only the Administrator can change them; work already approved keeps the values it was approved with." />
    {upcoming.length > 0 && <div className="card" role="status"><strong>Scheduled changes:</strong> {upcoming.map((u) => `${GROUP_LABEL[u.setting_group]} from ${formatIst(u.effective_from as Date)}`).join('; ')}. <Link href="?tab=history">See details</Link></div>}
    <nav className="tabs" aria-label="Settings sections">{TABS.map(([k, l]) => <Link key={k} href={`/admin/settings?tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}</Link>)}<Link href="/admin/access-control">Access Control Levels</Link></nav>

    {tab === 'trips' && <Card id="lr" group="lr_numbering" cur={c.lr_numbering} log={log} title="LR numbers" desc="How new LR numbers look, for example ADV/2627/0001.">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'lr_numbering')} label="Save LR numbers">
        <div className="grid2"><Field label="Prefix"><input name="lr_prefix" defaultValue={c.lr_numbering.lr_prefix} /></Field>
          <Field label="Numbering restarts"><select name="sequence_mode" defaultValue={c.lr_numbering.sequence_mode}><option value="fy">Every financial year (1 April)</option><option value="calendar_year">Every calendar year</option><option value="continuous">Never (continuous)</option></select></Field>
          <Field label="Digits" hint="Zero-padded length"><input name="digits" defaultValue={c.lr_numbering.digits} inputMode="numeric" /></Field>
          <Field label="First number"><input name="start_seq" defaultValue={c.lr_numbering.start_seq} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>}

    {tab === 'advances' && <Card id="advance" group="advance_policy" cur={ap} log={log} title="Advances, cost limit and margin" desc="How much of the vendor cost is paid up front, who must approve it, and the limits a trip must stay inside.">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'advance_policy')} label="Save advance and margin rules">
        <h4>Advance paid up front (% of vendor cost)</h4>
        <div className="grid2"><Field label="Cement (%)"><input name="cement_pct" defaultValue={ap.cement_pct} inputMode="decimal" /></Field><Field label="Non-cement (%)"><input name="non_cement_pct" defaultValue={ap.non_cement_pct} inputMode="decimal" /></Field>
          <Field label="Fixed vehicles (%)"><input name="fixed_pct" defaultValue={ap.fixed_pct} inputMode="decimal" /></Field><Field label="Ad hoc (%)"><input name="adhoc_pct" defaultValue={ap.adhoc_pct} inputMode="decimal" /></Field></div>
        <h4>Who approves an advance</h4>
        <div className="grid2"><Field label="Per-trip approval limit (₹)" hint="Above this an advance goes to the Manager, then the Administrator. Blank: every advance does."><input name="trip_limit" defaultValue={ap.trip_limit} inputMode="decimal" /></Field>
          <Field label="Diesel rate rule"><select name="pump_rate_gate" defaultValue={ap.pump_rate_gate}><option value="all">Today's diesel rates must be approved first</option><option value="off">No such rule</option></select></Field></div>
        <h4>Vendor cost limit (% of base freight)</h4>
        <div className="grid2"><Field label="Cement (%)" hint="Above this only the Administrator can let the LR issue. Blank: no limit."><input name="cap_cement" defaultValue={ap.cap_cement} inputMode="decimal" /></Field><Field label="Non-cement (%)"><input name="cap_non_cement" defaultValue={ap.cap_non_cement} inputMode="decimal" /></Field><Field label="Ad hoc (%)"><input name="cap_ad_hoc" defaultValue={ap.cap_ad_hoc} inputMode="decimal" /></Field></div>
        <h4>Minimum margin</h4>
        <div className="grid2"><Field label="Fixed vehicles (% of revenue)" hint="Below this a fixed-vehicle requisition cannot go forward. An ad hoc trip whose revenue is not above its cost goes to the Administrator."><input name="min_margin_fixed_pct" defaultValue={ap.min_margin_fixed_pct ?? '5'} inputMode="decimal" /></Field></div>
        <h4>Vendor settlement</h4>
        <div className="grid2"><Field label="Vendor GST (%)" hint="For GST-billing vendors. Blank: settlement is refused."><input name="vendor_gst_pct" defaultValue={ap.vendor_gst_pct} inputMode="decimal" /></Field>
          <Field label="Due (days after approval)"><input name="settlement_due_days" defaultValue={ap.settlement_due_days} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>}

    {tab === 'billing' && <>
      <Card id="pod" group="pod_invoicing" cur={c.pod_invoicing} log={log} title="POD and invoices" desc="Defaults used when a client has no rule of its own.">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'pod_invoicing')} label="Save POD and invoice defaults">
          <div className="grid2"><Field label="Default POD days" hint="At most 7"><input name="default_pod_days" defaultValue={c.pod_invoicing.default_pod_days ?? ''} inputMode="numeric" /></Field>
            <Field label="Default client invoice GST (%)"><input name="default_client_gst_pct" defaultValue={c.pod_invoicing.default_client_gst_pct ?? ''} inputMode="decimal" /></Field></div><Later /></ActionForm></Card>
      <Card id="series" group="billing" cur={c.billing} log={log} title="Invoice and note numbers" desc="Numbers read PREFIX/FY/0001, restart each financial year (April to March) and are never used by rejected drafts. An invoice or note cannot be approved until its prefix is set.">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'billing')} label="Save invoice numbers">
          <div className="grid2"><Field label="Invoice prefix"><input name="invoice_prefix" defaultValue={c.billing.invoice_prefix ?? ''} /></Field><Field label="First invoice number"><input name="invoice_start" defaultValue={c.billing.invoice_start} inputMode="numeric" /></Field>
            <Field label="Credit-note prefix"><input name="credit_prefix" defaultValue={c.billing.credit_prefix ?? ''} /></Field><Field label="Debit-note prefix"><input name="debit_prefix" defaultValue={c.billing.debit_prefix ?? ''} /></Field>
            <Field label="First note number"><input name="note_start" defaultValue={c.billing.note_start} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>
      <Card id="letterhead" group="letterhead" cur={c.letterhead} log={log} title="Company details on bills" desc="Printed at the head of a client's freight bill. A freight bill cannot be approved until the name and address are filled in.">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'letterhead')} label="Save company details">
          <div className="grid2"><Field label="Company name"><input name="company_name" defaultValue={c.letterhead.company_name} /></Field><Field label="Address"><textarea name="address" rows={3} defaultValue={c.letterhead.address} /></Field>
            <Field label="Mobile"><input name="phone" defaultValue={c.letterhead.phone} /></Field><Field label="E-mail"><input name="email" defaultValue={c.letterhead.email} /></Field>
            <Field label="Our GSTIN"><input name="gstin" defaultValue={c.letterhead.gstin} /></Field><Field label="SAC"><input name="sac" defaultValue={c.letterhead.sac} /></Field></div><Later /></ActionForm></Card>
      <Card id="options" group="p3_policy" cur={c.p3_policy} log={log} title="Options awaiting owner approval" desc="Off until the owner approves them. Tax-note variants, on-account cash and automatic waivers have no switch because they are not built.">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'p3_policy')} label="Save options">
          <div className="grid2"><Field label="One receipt across several invoices"><select name="mixed_invoice_receipts" defaultValue={c.p3_policy.mixed_invoice_receipts ?? 'no'}><option value="no">Not enabled</option><option value="yes">Enabled</option></select></Field></div><Later /></ActionForm></Card></>}

    {tab === 'retention' && <section className="fsec"><h3>What stays online</h3><p className="muted">Fixed by the owner, not a setting: nothing here can be edited.</p>
      <ul><li>Lists show the latest <strong>15 months</strong> and anything unresolved; Retrieve History shows the current financial year plus the previous two.</li><li>An unresolved balance stays online with its original financial year.</li><li>Older years are packaged, verified against a backup and retrieved on request. Real removal is disabled. <Link href="/archive">Open Archive</Link></li></ul></section>}

    {tab === 'history' && <section className="fsec"><h3>Change log</h3><p className="muted">Every change to every setting, newest first: what it was, what it became, who changed it and why.</p>
      <div className="scrollx"><table><thead><tr><th>Starts (IST)</th><th>Setting</th><th>What changed</th><th>By</th><th>Why</th></tr></thead><tbody>
        {log.map((l) => <tr key={`${l.setting_group}${l.seq}`}><td>{formatIst(l.effective_from as Date)}{new Date(l.effective_from) > new Date() && <> <span className="badge warn">Scheduled</span></>}</td><td>{GROUP_LABEL[l.setting_group] ?? l.setting_group}</td>
          <td>{l.changes.length ? l.changes.map((x) => <div key={x}>{x}</div>) : <span className="muted">Saved with no value changed</span>}</td><td>{l.who ?? 'system'}</td><td>{l.reason ?? '—'}</td></tr>)}
        {!log.length && <tr><td colSpan={5} className="muted">No change yet: the built-in values apply.</td></tr>}</tbody></table></div></section>}</>);
}
