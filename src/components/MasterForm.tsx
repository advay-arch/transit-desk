'use client';
import { Fragment, useState, useEffect } from 'react';
import type { PublicDef } from '@/lib/public-def';
import type { FormState } from '@/lib/server';
import { PlaceSelect, type PlaceOpt } from './PlaceSelect';
import { CITIES } from '@/lib/masters/standard-lists';
import { DISTRICTS } from '@/lib/masters/districts';
import { useFormAction } from './useFormAction';
import { RateRows, LANE_KEYS } from './RateRows';
import { isNonCement } from '@/lib/business';
import { nonCementSkipped } from '@/lib/masters/registry';

export type RefOptions = Record<string, PlaceOpt[]>;

/** A phone photo of a document is several MB and one save carries about 4 MB, so large pictures are scaled down as they are chosen. */
async function shrink(input: HTMLInputElement) {
  const file = input.files?.[0];
  if (!file || !/^image\/(png|jpeg)$/.test(file.type) || file.size < 700 * 1024) return;
  try {
    const img = await createImageBitmap(file); const k = Math.min(1, 2000 / Math.max(img.width, img.height));
    const c = Object.assign(document.createElement('canvas'), { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.82));
    if (!blob || blob.size >= file.size || input.files?.[0] !== file) return;
    const dt = new DataTransfer(); dt.items.add(new File([blob], file.name.replace(/\.\w+$/, '') + '.jpg', { type: 'image/jpeg' })); input.files = dt.files;
  } catch { /* unreadable picture: it goes as chosen and the server says what is wrong */ }
}

function Err({ m }: { m?: string }) { return m ? <div className="err" role="alert">{m}</div> : null; }

function sections(fields: PublicDef['fields']) {
  const out: { title: string; fields: PublicDef['fields'] }[] = [];
  for (const f of fields) { if (f.hidden) continue; if (f.section || !out.length) out.push({ title: f.section ?? '', fields: [] }); out[out.length - 1].fields.push(f); }
  return out;
}

export function MasterForm({ def, values, action, refOptions, revision, editing, submitLabel, extraButton, readOnly, hiddenFields, multiLane, files, extraField, vendorTabs }: {
  def: PublicDef; values: Record<string, any>; action: (s: FormState, fd: FormData) => Promise<FormState>; refOptions: RefOptions;
  revision?: number; editing?: boolean; submitLabel?: string; extraButton?: { name: string; value: string; label: string }; readOnly?: boolean; hiddenFields?: Record<string, string>; multiLane?: boolean;
  files?: { id: string; kind: string; original_name: string }[];
  /** One box shown with the record's own fields but saved by the action, e.g. a business type's sub type. */
  extraField?: { name: string; label: string; value: string };
  /** A new vendor is entered in three tabs, bank details included; canBank is who may type them. */
  vendorTabs?: { canBank: boolean };
}) {
  const [tooBig, setTooBig] = useState('');
  const [state, formAction, pending, ref] = useFormAction(action);
  // One id per save attempt, so a double click saves once. It must be random: useId is the same on every page load, which made a second new record replay the first.
  const [requestId, setRequestId] = useState('');
  useEffect(() => setRequestId(`${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`), [state, revision]);
  const e = state?.errors ?? {};
  const [tab, setTab] = useState(0);
  const [st, setSt] = useState<string>(String((values as any).state ?? '')); // the chosen State drives the City and District suggestions
  const [cl, setCl] = useState<string>(String(hiddenFields?.client_id ?? (values as any).client_id ?? ''));
  const [bt, setBt] = useState<string>(String((values as any).business_type ?? '')); // the chosen business type narrows the sub types
  const skip = def.entity === 'rate_line' && isNonCement(bt) ? nonCementSkipped(def) : new Set<string>();
  // whole sections are dropped, heading and all
  const fields = def.fields.filter((f) => !skip.has(f.key) && !(multiLane && LANE_KEYS.includes(f.key)));
  const groups = sections(fields);
  // which tab each refused box sits on, so the first one with a problem is opened and marked
  const tabOf = (key: string): number => key.startsWith('bank.') || key === 'file.bank_proof' ? 2
    : /^file\.(kyc_|contract|other)/.test(key) || groups.some((s) => s.title === 'Tax' && s.fields.some((f) => f.key === key)) ? 1 : 0;
  const bad = vendorTabs ? Object.keys(e).map(tabOf) : [];
  useEffect(() => { if (bad.length) setTab(Math.min(...bad)); }, [state]);
  const upload = (kind: string, label: string) => <div className="field" key={kind}><label htmlFor={`file-${kind}`}>{label} (PDF or photo)</label><input id={`file-${kind}`} type="file" name={`file.${kind}`} accept=".pdf,.png,.jpg,.jpeg" /><Err m={e[`file.${kind}`]} /></div>;
  const panel = (n: number) => ({ role: 'tabpanel', hidden: !!vendorTabs && tab !== n });
  return (
    <form ref={ref} data-master={def.entity} action={formAction} onChange={(ev) => { const t = ev.target as unknown as HTMLInputElement; if (t.type === 'file') void shrink(t); }} onSubmit={(ev) => {
      // shortcut: the host accepts about 4 MB per save; larger files need the direct uploader on the saved record.
      const bytes = [...ev.currentTarget.querySelectorAll<HTMLInputElement>('input[type=file]')].reduce((n, i) => n + (i.files?.[0]?.size ?? 0), 0);
      const big = bytes > 4 * 1024 * 1024;
      setTooBig(big ? `The chosen files add up to ${(bytes / 1048576).toFixed(1)} MB and one save can carry 4 MB. Choose smaller files, or save now and add the rest afterwards.` : '');
      if (big) ev.preventDefault();
    }} className="form" aria-busy={pending} key={state?.values ? JSON.stringify(state.errors) : 'f'}>
      <input type="hidden" name="request_id" value={requestId ? `${def.entity}-${requestId}` : ''} />
      {hiddenFields && Object.entries(hiddenFields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {revision ? <input type="hidden" name="expected_revision" value={revision} /> : null}
      {state?.message && <div className={state.ok ? 'ok' : 'err'} role="status">{state.message}</div>}
      {vendorTabs && <div className="tabs" role="tablist">{['Vendor Details', 'KYC & Proofs', 'Bank Details'].map((t, i) => <button type="button" role="tab" key={t} aria-selected={tab === i} onClick={() => setTab(i)}>{t}{bad.includes(i) && <small className="err">!</small>}</button>)}</div>}
      {groups.map((s, si) => <Fragment key={s.title}><fieldset key={s.title} className="fsec" {...(vendorTabs ? panel(s.title === 'Tax' ? 1 : 0) : {})}>{s.title && <legend>{s.title}</legend>}<div className="grid">
        {s.fields.map((f) => {
          const dis = readOnly || (editing && f.readOnlyOnEdit);
          const v = (state?.values ?? values)[f.key];
          const id = `f-${f.key}`;
          let input: React.ReactNode;
          if (f.type === 'bool') input = <input id={id} type="checkbox" name={f.key} defaultChecked={!!v} disabled={dis} />;
          else if (f.type === 'enum') input = (
            <select id={id} name={f.key} defaultValue={v ?? ''} disabled={dis} onChange={f.key === 'state' ? (ev) => setSt(ev.target.value) : undefined}>{!f.required && <option value="">—</option>}{v && !f.options!.some((o) => o.value === v) && <option value={v}>{v} (not on the list)</option>}{f.options!.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>);
          else if (f.type === 'lookup') input = (
            <select id={id} name={f.key} key={f.key === 'business_sub_type' ? bt : f.key} defaultValue={v ?? (f.key === 'business_sub_type' && bt ? (refOptions[f.lookupEntity!] ?? []).find((o) => o.parent === bt)?.name ?? '' : '')} disabled={dis} onChange={f.key === 'business_type' ? (ev) => setBt(ev.target.value) : undefined}><option value="">{f.required ? 'Select…' : f.na ? 'NA (not applicable)' : '—'}</option>
              {v && !(refOptions[f.lookupEntity!] ?? []).some((o) => o.name === v) && <option value={v}>{v} (not on the list)</option>}
              {(refOptions[f.lookupEntity!] ?? []).filter((o) => f.key !== 'business_sub_type' || (bt && (!o.parent || o.parent === bt))).map((o) => <option key={o.id} value={o.name}>{o.name}</option>)}</select>);
          else if (f.type === 'ref' && f.refEntity === 'place') input = <PlaceSelect name={f.key} na={f.na} options={refOptions.place ?? []} defaultValue={v ?? ''} clientId={cl} disabled={dis} error={e[f.key]} required={f.required} />;
          else if (f.type === 'ref') input = (
            <select id={id} name={f.key} defaultValue={v ?? ''} disabled={dis} onChange={f.key === 'client_id' ? (ev) => setCl(ev.target.value) : undefined}><option value="">{f.required ? 'Select…' : '—'}</option>
              {(refOptions[f.refEntity!] ?? []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>);
          else if (f.type === 'group') input = (
            <div className="subgrid">{f.group!.map((s) => <label key={s.key} className="chk"><input type="checkbox" name={`${f.key}.${s.key}`} defaultChecked={!!v?.[s.key]} disabled={dis} /> {s.label}</label>)}</div>);
          else if (f.type === 'longtext') input = <textarea id={id} name={f.key} defaultValue={v ?? ''} disabled={dis} rows={3} />;
          else if (f.suggest) input = (<><input id={id} name={f.key} list={`${id}-l`} defaultValue={v ?? ''} disabled={dis} maxLength={f.maxLen} autoComplete="off" aria-invalid={!!e[f.key]} /><datalist id={`${id}-l`}>{((f.suggest === 'city' ? CITIES : DISTRICTS)[st] ?? []).map((n) => <option key={n} value={n} />)}</datalist></>);
          else input = <input id={id} name={f.key} type={f.type === 'date' ? 'date' : f.type === 'datetime' ? 'datetime-local' : 'text'} inputMode={['int', 'pct', 'decimal', 'money'].includes(f.type) ? 'decimal' : undefined}
            defaultValue={v ?? ''} disabled={dis} required={false} aria-invalid={!!e[f.key]} maxLength={f.maxLen} />;
          return (
            <div key={f.key} className={`field ${f.type === 'group' || f.type === 'longtext' ? 'wide' : ''} ${e[f.key] ? 'has-err' : ''}`}>
              <label htmlFor={id}>{f.label}{f.required ? <span className="req"> *</span> : null}</label>
              {input}
              <Err m={e[f.key]} />
              {f.attach && <div className="attach">
                {(files ?? []).filter((x) => x.kind === f.attach!.kind).map((x) => <a key={x.id} href={`/api/attachments/${x.id}`}>{x.original_name}</a>)}
                {!readOnly && <label>{f.attach.label} (PDF or photo{f.type === 'date' && !(files ?? []).some((x) => x.kind === f.attach!.kind) ? ', required' : ''})<input type="file" name={`file.${f.attach.kind}`} accept=".pdf,.png,.jpg,.jpeg" /></label>}
                <Err m={e[`file.${f.attach.kind}`]} />
              </div>}
            </div>);
        })}
      </div></fieldset>{multiLane && si === 0 && <RateRows options={refOptions.place ?? []} clientId={cl} initial={(state?.values as any)?.lanes ?? []} errors={e} />}</Fragment>)}
      {vendorTabs && <fieldset className="fsec" {...panel(1)}><legend>Other proofs</legend><div className="grid">{upload('contract', 'Contract')}{upload('other', 'Other document')}</div></fieldset>}
      {vendorTabs && <fieldset className="fsec" {...panel(2)}><legend>Bank details</legend>
        {vendorTabs.canBank ? <div className="grid">
          {[['account_holder', 'Account holder'], ['account_number', 'Account number'], ['ifsc', 'IFSC code'], ['bank_name', 'Bank name']].map(([k, label]) => <div key={k} className={`field ${e[`bank.${k}`] ? 'has-err' : ''}`}><label htmlFor={`bank-${k}`}>{label}</label><input id={`bank-${k}`} name={`bank.${k}`} autoComplete="off" /><Err m={e[`bank.${k}`]} /></div>)}
          <div className="field"><label htmlFor="bank-account_type">Type of account</label><select id="bank-account_type" name="bank.account_type" defaultValue="current"><option value="current">Current</option><option value="savings">Savings</option><option value="cash_credit">Cash credit</option><option value="overdraft">Overdraft</option><option value="other">Other</option></select><Err m={e['bank.account_type']} /></div>
          {upload('bank_proof', 'Cancelled cheque or bank proof')}
          <p className="muted wide">Optional now. If you fill any of these, fill them all.</p>
        </div> : <p className="muted">Your role cannot enter bank details. Finance adds them on the vendor’s page after you save.</p>}
      </fieldset>}
      {editing && !readOnly && <div className="field"><label htmlFor="reason">Reason for change (optional, recorded in the audit trail)</label><input id="reason" name="reason" /></div>}
      {extraField && <fieldset className="fsec"><div className="grid"><div className={`field ${e[extraField.name] ? 'has-err' : ''}`}><label htmlFor={`f-${extraField.name}`}>{extraField.label}</label><input id={`f-${extraField.name}`} name={extraField.name} defaultValue={(state?.values as any)?.[extraField.name] ?? extraField.value} disabled={readOnly} maxLength={80} /><Err m={e[extraField.name]} /></div></div></fieldset>}
      {tooBig && <div className="err" role="alert">{tooBig}</div>}
      {!readOnly && (
        <div className="actions sticky">
          <button type="submit" disabled={pending}>{pending ? 'Saving…' : submitLabel ?? 'Save'}</button>
          {extraButton && <button type="submit" name={extraButton.name} value={extraButton.value} disabled={pending} className="secondary">{extraButton.label}</button>}
        </div>)}
    </form>
  );
}

export function ActionForm({ action, children, label, danger, pendingLabel, className, primary }: { action: (s: FormState, fd: FormData) => Promise<FormState>; children?: React.ReactNode; label: string; danger?: boolean; pendingLabel?: string; className?: string; primary?: boolean }) {
  const [state, formAction, pending, ref] = useFormAction(action);
  return (
    <form ref={ref} action={formAction} className={className ?? 'inline-form'} aria-busy={pending}>
      {children}
      <button type="submit" disabled={pending} className={danger ? 'danger' : primary ? undefined : 'secondary'}>{pending ? pendingLabel ?? 'Working…' : label}</button>
      {/* the generic line adds nothing when the reason itself is shown beside it */}
      {state?.message && !(state.message === 'Please correct the highlighted fields' && Object.keys(state.errors ?? {}).length) && <span className={state.ok ? 'ok-inline' : 'err'} role="status">{state.message}</span>}
      {state?.errors && Object.entries(state.errors).map(([k, m]) => <span className="err" key={k}>{m}</span>)}
      {state?.devLink && <div className="devlink">Staging link (no email is sent): <a href={state.devLink}>{state.devLink}</a></div>}
    </form>
  );
}
