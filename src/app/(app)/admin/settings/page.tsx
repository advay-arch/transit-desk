import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { effectiveSettings, settingsHistory } from '@/lib/workflow';
import { ABILITIES, ROLE_LABEL, requireAbility, type Role } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { PageHead } from '@/components/ui';
import { settingsAction } from '@/app/actions';
import { formatIst } from '@/lib/time';

const Field = ({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) => <label className="f">{label}{children}{hint && <span className="help">{hint}</span>}</label>;
const Later = () => <details className="later"><summary>Schedule for later</summary><label className="f">Applies from (IST, blank = now)<input type="datetime-local" name="effective_from" /></label></details>;
const WHO = (ABILITIES['workflow.write'] as readonly Role[]).map((r) => ROLE_LABEL[r]).join(', ');
type Hist = { setting_group: string; seq: number; effective_from: Date | string; values: unknown };
/** Every setting says who may change it, when a change takes effect, and where its history is. */
const Card = ({ id, title, desc, group, hist, children }: { id: string; title: string; desc: string; group: string; hist: Hist[]; children: React.ReactNode }) => {
  const mine = hist.filter((h) => h.setting_group === group);
  return <section id={id} className="fsec"><h3>{title}</h3><p className="muted">{desc}</p>
    <p className="meta" role="note"><strong>Who can change it:</strong> {WHO}. <strong>Takes effect:</strong> from now, or the date you schedule; work already approved keeps the values it was approved with. <strong>Audit:</strong> every change is recorded with who and when.</p>
    {children}
    <details><summary>History of this setting<span className="count">{mine.length}</span></summary><table><thead><tr><th>#</th><th>Applies from</th><th>Values</th></tr></thead><tbody>{mine.map((h) => <tr key={h.seq}><td>{h.seq}</td><td>{formatIst(h.effective_from as Date)}</td><td><code>{JSON.stringify(h.values)}</code></td></tr>)}{!mine.length && <tr><td colSpan={3} className="muted">No change yet: the built-in default applies.</td></tr>}</tbody></table></details></section>;
};

export default async function Settings() {
  const d = await runOrDenied(async (db, a) => { requireAbility(a, 'workflow.write'); return { cur: await effectiveSettings(db), hist: await settingsHistory(db) }; });
  if (!d) notFound();
  const c = d.cur; const ap = c.advance_policy;
  return (<><PageHead title="Settings" desc="Rules the whole team works to. A change applies from now, or from a date you choose. Issued LRs keep the values they were approved with." />
    <nav className="tabs" aria-label="Settings sections"><a href="#trips">Trips</a><a href="#advances">Advances</a><a href="#billing">Billing</a><a href="#retention">Retention</a></nav>
    <h3 id="trips" className="grouphead">Trips</h3>

    <Card id="lr" group="lr_numbering" hist={d.hist} title="LR numbers" desc="How new LR numbers look, for example TD-000001.">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'lr_numbering')} label="Save LR numbers">
        <div className="grid2"><Field label="Prefix"><input name="lr_prefix" defaultValue={c.lr_numbering.lr_prefix} /></Field>
          <Field label="Numbering restarts"><select name="sequence_mode" defaultValue={c.lr_numbering.sequence_mode}><option value="fy">Every financial year (1 April)</option><option value="calendar_year">Every calendar year</option><option value="continuous">Never (continuous)</option></select></Field>
          <Field label="Digits" hint="Zero-padded length"><input name="digits" defaultValue={c.lr_numbering.digits} inputMode="numeric" /></Field>
          <Field label="First number"><input name="start_seq" defaultValue={c.lr_numbering.start_seq} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>

    <h3 id="advances" className="grouphead">Advances</h3>
    <Card id="advance" group="advance_policy" hist={d.hist} title="Advances" desc="How much of the vendor cost is paid up front, who must approve it, and the limits.">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'advance_policy')} label="Save advance rules">
        <h4>Advance as % of vendor cost</h4>
        <div className="grid2"><Field label="Cement"><input name="cement_pct" defaultValue={ap.cement_pct} inputMode="decimal" /></Field><Field label="Non-cement"><input name="non_cement_pct" defaultValue={ap.non_cement_pct} inputMode="decimal" /></Field>
          <Field label="Fixed vehicles"><input name="fixed_pct" defaultValue={ap.fixed_pct} inputMode="decimal" /></Field><Field label="Ad hoc"><input name="adhoc_pct" defaultValue={ap.adhoc_pct} inputMode="decimal" /></Field></div>
        <h4>Approval</h4>
        <div className="grid2"><Field label="Per-trip approval limit (₹)" hint="Above this an advance goes to Manager, then Admin. Blank: every advance does."><input name="trip_limit" defaultValue={ap.trip_limit} inputMode="decimal" /></Field>
          <Field label="Pump-rate rule"><select name="pump_rate_gate" defaultValue={ap.pump_rate_gate}><option value="all">Today's diesel rates must be approved first</option><option value="off">No such rule</option></select></Field></div>
        <h4>Cost cap (% of base freight)</h4>
        <div className="grid2"><Field label="Cement"><input name="cap_cement" defaultValue={ap.cap_cement} inputMode="decimal" /></Field><Field label="Non-cement"><input name="cap_non_cement" defaultValue={ap.cap_non_cement} inputMode="decimal" /></Field><Field label="Ad hoc"><input name="cap_ad_hoc" defaultValue={ap.cap_ad_hoc} inputMode="decimal" /></Field></div>
        <h4>Vendor settlement</h4>
        <div className="grid2"><Field label="Vendor GST %" hint="For GST-billing vendors. Blank: settlement is refused."><input name="vendor_gst_pct" defaultValue={ap.vendor_gst_pct} inputMode="decimal" /></Field>
          <Field label="Due days after approval"><input name="settlement_due_days" defaultValue={ap.settlement_due_days} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>

    <h3 id="billing" className="grouphead">Billing</h3>
    <Card id="pod" group="pod_invoicing" hist={d.hist} title="POD and invoices" desc="Defaults used when a client has no rule of its own.">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'pod_invoicing')} label="Save POD and invoice defaults">
        <div className="grid2"><Field label="Default POD days" hint="At most 7"><input name="default_pod_days" defaultValue={c.pod_invoicing.default_pod_days ?? ''} inputMode="numeric" /></Field>
          <Field label="Default client invoice GST %"><input name="default_client_gst_pct" defaultValue={c.pod_invoicing.default_client_gst_pct ?? ''} inputMode="decimal" /></Field></div><Later /></ActionForm></Card>

    <Card id="series" group="billing" hist={d.hist} title="Invoice and note numbers" desc="Numbers read PREFIX/FY/0001, restart each financial year (April–March) and are never used by rejected drafts. An invoice or note cannot be approved until its prefix is set.">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'billing')} label="Save invoice numbers">
        <div className="grid2"><Field label="Invoice prefix"><input name="invoice_prefix" defaultValue={c.billing.invoice_prefix ?? ''} /></Field><Field label="First invoice number"><input name="invoice_start" defaultValue={c.billing.invoice_start} inputMode="numeric" /></Field>
          <Field label="Credit-note prefix"><input name="credit_prefix" defaultValue={c.billing.credit_prefix ?? ''} /></Field><Field label="Debit-note prefix"><input name="debit_prefix" defaultValue={c.billing.debit_prefix ?? ''} /></Field>
          <Field label="First note number"><input name="note_start" defaultValue={c.billing.note_start} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>

    <Card id="options" group="p3_policy" hist={d.hist} title="Options awaiting owner approval" desc="Off until the owner approves them. Tax-note variants, on-account cash and automatic waivers have no switch because they are not built.">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'p3_policy')} label="Save options">
        <div className="grid2"><Field label="One receipt across several invoices"><select name="mixed_invoice_receipts" defaultValue={c.p3_policy.mixed_invoice_receipts ?? 'no'}><option value="no">Not enabled</option><option value="yes">Enabled</option></select></Field></div><Later /></ActionForm></Card>

    <h3 id="retention" className="grouphead">Retention</h3>
    <section className="fsec"><h3>What stays online</h3><p className="muted">Fixed by the owner, not a setting: nothing here can be edited.</p>
      <p className="meta" role="note"><strong>Who can change it:</strong> nobody in the app; a change needs an approved release. <strong>History:</strong> see Archive for what was packaged and verified.</p>
      <ul><li>Lists show the latest <strong>15 months</strong> and anything unresolved; Retrieve History shows the current financial year plus the previous two.</li><li>An unresolved balance stays online with its original financial year.</li><li>Older years are packaged, verified against a backup and retrieved on request. Real removal is disabled. <Link href="/archive">Open Archive</Link></li></ul></section>
    <details className="fsec"><summary>All changes, every setting<span className="count">{d.hist.length}</span></summary>
      <table><thead><tr><th>Setting</th><th>#</th><th>Applies from</th><th>Values</th></tr></thead><tbody>{d.hist.map((h, i) => <tr key={i}><td>{h.setting_group}</td><td>{h.seq}</td><td>{formatIst(h.effective_from)}</td><td><code>{JSON.stringify(h.values)}</code></td></tr>)}</tbody></table></details></>);
}
