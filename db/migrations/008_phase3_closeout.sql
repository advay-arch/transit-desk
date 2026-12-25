-- 008 Phase 3 closeout: owner decision workbook (P3-01..P3-16). Adds to 007; nothing is dropped.
alter table workflow_setting_revisions drop constraint if exists workflow_setting_revisions_setting_group_check;
alter table workflow_setting_revisions add constraint workflow_setting_revisions_setting_group_check
  check (setting_group in ('lr_numbering','advance_policy','pod_invoicing','p3_policy','billing'));

-- POD: forecast labelling, 45-day cutoff, closed-period roll
alter table pod_records drop constraint if exists pod_records_base_source_check;
alter table pod_records add constraint pod_records_base_source_check check (base_source in ('delivery','forecast','trip_date'));
alter table pod_records add column delivery_missing boolean not null default false,
  add column cutoff_date date,                 -- actual delivery + 45 days; null while no actual delivery
  add column rolled_from_month text;           -- set when the eligible month moved because a settlement month was closed

-- Settlement months closed by Phase 4; a late POD rolls to the next open month. Phase 3 only reads this.
create table settlement_months (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  closed_at timestamptz not null default now(), closed_by uuid
);
create unique index settlement_months_uq on settlement_months (org_id, month);

-- Vendor F&F forfeiture facts for Phase 4 (no payment, no change to advances). Separate from invoice eligibility.
create table vendor_forfeitures (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  vendor_id uuid, delivery_date date not null, cutoff_date date not null, qualifying_date date not null, days_after_delivery int not null,
  reason text not null, evidence_ref text, recorded_by uuid not null, created_at timestamptz not null default now(),
  check (qualifying_date > cutoff_date)
);
create unique index vendor_forfeitures_trip_uq on vendor_forfeitures (trip_id);

-- Billing GSTIN per LR (null = the client's GSTIN); an invoice carries one client and one billing GSTIN.
alter table trips add column billing_gstin text;
alter table clients add column gst_pct numeric(5,2);   -- null = default treatment; a different value is a Finance-approved client setting

-- Invoices: sent date (existing submitted_on) is separate from the date the client records it; only the latter starts credit days.
alter table invoices add column client_recorded_on date, add column client_recorded_by uuid, add column gst_source text not null default 'default', add column fy text, add column numbered_at timestamptz;
alter table notes add column fy text, add column numbered_at timestamptz;

-- Extras: verification basis, Admin approval for non-reimbursed, separate payment facts
alter table adjustments add column verification_basis text check (verification_basis in ('contract','client_approval')), add column verification_ref text,
  add column admin_approved_by uuid, add column admin_approved_at timestamptz, add column admin_reason text;
create table adjustment_payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  adjustment_id uuid not null references adjustments(id),
  amount_paise bigint not null check (amount_paise > 0),
  channel text not null check (channel in ('advance','final_settlement')),
  reference text, request_key text not null, paid_by uuid not null, created_at timestamptz not null default now()
);
create unique index adjustment_payments_key_uq on adjustment_payments (org_id, request_key);

-- Ledger facts (signed, once per source). Client ledger: + increases what the client owes. Vendor ledger: + increases what we owe.
create table ledger_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  party_type text not null check (party_type in ('client','vendor')), party_id uuid not null,
  entry_type text not null check (entry_type in ('credit_note','debit_note','vendor_charge','vendor_recovery','extra_payment')),
  amount_paise bigint not null check (amount_paise <> 0),
  source_key text not null, invoice_id uuid, trip_id uuid, adjustment_id uuid, note_id uuid,
  posted_by uuid not null, posted_at timestamptz not null default now()
);
create unique index ledger_entries_once_uq on ledger_entries (org_id, source_key);

-- Vendor settlement finalisation (Phase 4 writes this). Gross margin includes a trip only when a row exists.
create table settlement_finalisations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id), vendor_cost_paise bigint not null check (vendor_cost_paise >= 0),
  finalised_at timestamptz not null default now(), source text not null default 'phase4'
);
create unique index settlement_finalisations_trip_uq on settlement_finalisations (trip_id);

-- Reminders: resolution and escalation tracking
alter table reminders add column resolved_at timestamptz, add column assignee_id uuid, add column escalation boolean not null default false;

do $$
declare t text;
begin
  foreach t in array array['settlement_months','vendor_forfeitures','adjustment_payments','ledger_entries','settlement_finalisations'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert on %I to td_app', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to td_app;
