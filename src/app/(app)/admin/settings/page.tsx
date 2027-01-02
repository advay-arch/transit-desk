import { Must } from '@/components/Must';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { runOrDenied } from '@/lib/server';
import { effectiveSettings, settingsHistory, OWN_DETAILS } from '@/lib/workflow';
import { GROUP_LABEL, TABS, changeLog, type Rev } from '@/lib/settings-labels';
import { requireAbility } from '@/lib/access';
import { ActionForm } from '@/components/MasterForm';
import { PageHead } from '@/components/ui';
import { settingsAction } from '@/app/actions';
import { runsOnDiesel } from '@/lib/business';
import { formatIst } from '@/lib/time';
import { Pager, pageOf } from '@/components/Pager';

/** One setting per row: what it is on the left, the box on the right. */
const Field = ({ label, hint, unit, must, children }: { label: string; hint?: string; unit?: string; must?: boolean; children: React.ReactNode }) => <label className="setrow"><span className="what">{must ? <Must>{label}</Must> : label}{hint && <span className="help">{hint}</span>}</span><span className="ctl">{children}{unit && <i>{unit}</i>}</span></label>;
const Later = () => <details className="later"><summary>Add a reason or start it later</summary>
  <label className="f">Reason (kept in the change log)<input name="reason" maxLength={200} /></label>
  <label className="f">Starts from (IST, blank = now)<input type="datetime-local" name="effective_from" /></label></details>;

/** One setting group: what it controls, who last changed it, what overrides it, and its form. */
const Card = ({ id, title, group, log, own, children }: { id: string; title: string; group: string; log: ReturnType<typeof changeLog>; own?: string | false; children: React.ReactNode }) => {
  const last = log.find((l) => l.setting_group === group && new Date(l.effective_from) <= new Date());
  return <section id={id} className="setcard"><header><h3>{title}</h3>
      <span className="stamp">{last ? `Changed ${formatIst(last.effective_from as Date)} by ${last.who ?? 'the system'}` : 'Built-in values'}</span>
      {own && <span className="stamp warn">{own}</span>}</header>
    <div className="setbody">{children}</div></section>;
};

export default async function Settings({ searchParams }: { searchParams: Promise<{ tab?: string; page?: string }> }) {
  const sp = await searchParams;
  const tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : 'trips';
  const d = await runOrDenied(async (db, a) => { requireAbility(a, 'workflow.write'); return { cur: await effectiveSettings(db), hist: await settingsHistory(db), types: (await db.query(`select name from business_types where status='active' order by name`)).rows.map((r) => r.name as string), own: (await db.query(`select count(*) filter (where default_advance_pct is not null)::int advance, count(*) filter (where gst_pct is not null)::int gst, count(*) filter (where pod_days is not null)::int pod from clients where status='active'`)).rows[0] as { advance: number; gst: number; pod: number } }; });
  if (!d) notFound();
  const c = d.cur; const ap = c.advance_policy;
  const types = [...new Set([...d.types, ...(ap.diesel_types ?? [])])]; // a type since archived stays until it is unticked
  const log = changeLog(d.hist as Rev[]);
  const co = Object.fromEntries(Object.entries(c.letterhead).map(([k, v]) => [k, v || (OWN_DETAILS as Record<string, string>)[k] || ''])) as typeof c.letterhead;
  const unsaved = !log.some((l) => l.setting_group === 'letterhead');
  const own = (n: number, what: string) => n > 0 && `${n} client(s) have their own ${what}, which wins over this`;
  const upcoming = log.filter((l) => new Date(l.effective_from) > new Date());
  const pg = pageOf(log, sp.page);
  return (<><PageHead title="Settings" />
    {upcoming.length > 0 && <div className="card" role="status"><strong>Scheduled changes</strong> (each replaces its whole group on that date): {upcoming.map((u) => `${GROUP_LABEL[u.setting_group]} from ${formatIst(u.effective_from as Date)}`).join('; ')}. <Link className="btn secondary sm" href="?tab=history">See details</Link></div>}
    <nav className="tabs" aria-label="Settings sections">{TABS.map(([k, l]) => <Link key={k} href={`/admin/settings?tab=${k}`} scroll={false} aria-current={tab === k ? 'page' : undefined}>{l}</Link>)}</nav>

    {tab === 'trips' && <Card id="lr" group="lr_numbering" log={log} title="LR numbers">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'lr_numbering')} label="Save LR numbers">
        <div className="setrows"><Field label="Prefix" must><input name="lr_prefix" defaultValue={c.lr_numbering.lr_prefix} /></Field>
          <Field label="Numbering restarts" must><select name="sequence_mode" defaultValue={c.lr_numbering.sequence_mode}><option value="fy">Every financial year (1 April)</option><option value="calendar_year">Every calendar year</option><option value="continuous">Never (continuous)</option></select></Field>
          <Field label="Digits" must><input name="digits" defaultValue={c.lr_numbering.digits} inputMode="numeric" /></Field>
          <Field label="First number" must><input name="start_seq" defaultValue={c.lr_numbering.start_seq} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>}

    {tab === 'advances' && <Card id="advance" group="advance_policy" log={log} own={own(d.own.advance, 'advance %')} title="Advances and margin">
      <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'advance_policy')} label="Save advance and margin rules">
        <h4>Advance paid up front (% of vendor cost)</h4>
        <div className="setrows"><Field label="Cement " must unit="%"><input name="cement_pct" defaultValue={ap.cement_pct} inputMode="decimal" /></Field><Field label="Non-cement " must unit="%"><input name="non_cement_pct" defaultValue={ap.non_cement_pct} inputMode="decimal" /></Field>
          <Field label="Fixed vehicles " must unit="%"><input name="fixed_pct" defaultValue={ap.fixed_pct} inputMode="decimal" /></Field><Field label="Ad hoc " must unit="%"><input name="adhoc_pct" defaultValue={ap.adhoc_pct} inputMode="decimal" /></Field></div>
        <h4>Who approves an advance</h4>
        <div className="setrows"><Field label="Per-trip approval limit" hint="Blank: every advance needs approval" unit="₹"><input name="trip_limit" defaultValue={ap.trip_limit} inputMode="decimal" /></Field>
        </div>
        <h4>Diesel rate rule</h4>
        <div className="setrow"><span className="what" id="diesel-types">Business type rule<span className="help">Ticked types run on diesel. The others have no diesel litres and never wait for a diesel rate. Tick a new type here if it needs diesel.</span></span>
          <div className="ctl checks" role="group" aria-labelledby="diesel-types">{types.length > 0 && <input type="hidden" name="diesel_types" value="" />}
            {types.map((t) => <label key={t} className="chk"><input type="checkbox" name="diesel_types" value={t} defaultChecked={!!runsOnDiesel(t, ap.diesel_types)} />{t}</label>)}{!types.length && <span className="muted">Add business types under Records first.</span>}</div></div>
        <div className="setrows"><Field label="Diesel rule" hint="Applies only to the business types ticked above"><select name="pump_rate_gate" defaultValue={ap.pump_rate_gate}><option value="all">Trips wait until today's diesel rates are approved</option><option value="off">Trips do not wait</option></select></Field></div>
        <h4>Minimum margin</h4>
        <p className="muted">On every trip, a vendor cost of 100% of the revenue or more goes to the Administrator. Fixed vehicles also need this much margin:</p>
        <div className="setrows"><Field label="Fixed vehicles (% of revenue)" must unit="%"><input name="min_margin_fixed_pct" defaultValue={ap.min_margin_fixed_pct ?? '5'} inputMode="decimal" /></Field></div>
        <h4>Vendor settlement</h4>
        <div className="setrows"><Field label="Vendor GST " hint="Blank: vendor settlement is blocked" unit="%"><input name="vendor_gst_pct" defaultValue={ap.vendor_gst_pct} inputMode="decimal" /></Field>
          <Field label="Due (days after approval)" must unit="days"><input name="settlement_due_days" defaultValue={ap.settlement_due_days} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>}

    {tab === 'billing' && <>
      <Card id="pod" group="pod_invoicing" log={log} own={[own(d.own.pod, 'POD days'), own(d.own.gst, 'GST %')].filter(Boolean).join(' · ')} title="POD and invoices">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'pod_invoicing')} label="Save POD and invoice defaults">
          <div className="setrows"><Field label="Default POD days" must hint="At most 7" unit="days"><input name="default_pod_days" defaultValue={c.pod_invoicing.default_pod_days ?? ''} inputMode="numeric" /></Field>
            <Field label="Default client invoice GST " must unit="%"><input name="default_client_gst_pct" defaultValue={c.pod_invoicing.default_client_gst_pct ?? ''} inputMode="decimal" /></Field></div><Later /></ActionForm></Card>
      <Card id="series" group="billing" log={log} title="Invoice and note numbers">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'billing')} label="Save invoice numbers">
          <div className="setrows"><Field label="Invoice prefix" must><input name="invoice_prefix" defaultValue={c.billing.invoice_prefix ?? ''} /></Field><Field label="First invoice number" must><input name="invoice_start" defaultValue={c.billing.invoice_start} inputMode="numeric" /></Field>
            <Field label="Credit-note prefix" must><input name="credit_prefix" defaultValue={c.billing.credit_prefix ?? ''} /></Field><Field label="Debit-note prefix" must><input name="debit_prefix" defaultValue={c.billing.debit_prefix ?? ''} /></Field>
            <Field label="First note number" must><input name="note_start" defaultValue={c.billing.note_start} inputMode="numeric" /></Field></div><Later /></ActionForm></Card>
      <Card id="letterhead" group="letterhead" log={log} own={unsaved && 'Filled from your consignment note. Press Save to use them on freight bills too.'} title="Company details on bills and LR">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'letterhead')} label="Save company details">
          <div className="setrows"><Field label="Company name" must><input name="company_name" defaultValue={co.company_name} /></Field><Field label="Address" must><textarea name="address" rows={3} defaultValue={co.address} /></Field>
            <Field label="Mobile"><input name="phone" defaultValue={co.phone} /></Field><Field label="E-mail"><input name="email" defaultValue={co.email} /></Field>
            <Field label="Our GSTIN"><input name="gstin" defaultValue={co.gstin} /></Field><Field label="Our PAN"><input name="pan" defaultValue={co.pan} /></Field><Field label="SAC"><input name="sac" defaultValue={co.sac} /></Field>
            <Field label="Bank account name"><input name="bank_account_name" defaultValue={co.bank_account_name} /></Field><Field label="Bank"><input name="bank_name" defaultValue={co.bank_name} /></Field><Field label="Account number"><input name="bank_account_no" defaultValue={co.bank_account_no} inputMode="numeric" /></Field>
            <Field label="IFSC"><input name="bank_ifsc" defaultValue={co.bank_ifsc} /></Field><Field label="Branch"><input name="bank_branch" defaultValue={co.bank_branch} /></Field><Field label="Terms printed on invoices"><textarea name="terms" rows={3} defaultValue={co.terms} /></Field></div><Later /></ActionForm></Card>
      <Card id="options" group="p3_policy" log={log} title="Options awaiting owner approval">
        <ActionForm className="stack-form" primary action={settingsAction.bind(null, 'p3_policy')} label="Save options">
          <div className="setrows"><Field label="One receipt across several invoices"><select name="mixed_invoice_receipts" defaultValue={c.p3_policy.mixed_invoice_receipts ?? 'no'}><option value="no">Not enabled</option><option value="yes">Enabled</option></select></Field></div><Later /></ActionForm></Card></>}

    {tab === 'history' && <section className="fsec"><h3>Change log</h3>
      <div className="scrollx"><table className="cardrows"><thead><tr><th>Starts (IST)</th><th>Setting</th><th>What changed</th><th>By</th><th>Why</th></tr></thead><tbody>
        {pg.rows.map((l) => <tr key={`${l.setting_group}${l.seq}`}><td>{formatIst(l.effective_from as Date)}{new Date(l.effective_from) > new Date() && <> <span className="badge warn">Scheduled</span></>}</td><td>{GROUP_LABEL[l.setting_group] ?? l.setting_group}</td>
          <td>{l.changes.length ? l.changes.map((x) => <div key={x}>{x}</div>) : <span className="muted">Saved with no value changed</span>}</td><td>{l.who ?? 'system'}</td><td>{l.reason ?? '—'}</td></tr>)}
        {!log.length && <tr><td colSpan={5} className="muted">No change yet: the built-in values apply.</td></tr>}</tbody></table></div><Pager of={pg} path="/admin/settings" sp={sp} /></section>}</>);
}
