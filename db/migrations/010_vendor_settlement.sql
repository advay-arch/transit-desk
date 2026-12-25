-- Phase 4A: monthly vendor settlement. Local/synthetic only; no bank call, no outside message.
-- The vendor is the GST-billing vendor; the beneficiary (Finance-selected payee) is a separate field.
create table vendor_onboarding_advances (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  vendor_id uuid not null references vendors(id),
  amount_paise bigint not null check (amount_paise > 0),
  reference text, note text,
  recorded_by uuid not null, created_at timestamptz not null default now()
);

create table vendor_settlements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  settlement_no text not null,
  vendor_id uuid not null references vendors(id),          -- GST-billing vendor
  beneficiary_id uuid not null references vendors(id),     -- Finance-selected payee
  beneficiary_reason text,
  month text not null check (month ~ '^\d{4}-\d{2}$'),
  status text not null default 'prepared' check (status in ('prepared','approved','cancelled')),
  lr_count int not null check (lr_count > 0),
  cost_paise bigint not null, extras_paise bigint not null, recoveries_paise bigint not null,
  advance_bank_paise bigint not null, advance_diesel_paise bigint not null, extras_paid_paise bigint not null,
  onboarding_recovery_paise bigint not null default 0 check (onboarding_recovery_paise >= 0),
  tds_pct text, tds_paise bigint not null default 0,
  gross_base_paise bigint not null,                        -- cost + extras - recoveries (pre-GST)
  balance_before_deductions_paise bigint not null,         -- gross - advances - extras already paid
  base_payable_paise bigint not null check (base_payable_paise >= 0),
  gst_pct text, gst_paise bigint not null default 0 check (gst_paise >= 0),
  due_date date,
  snapshot jsonb not null, calc_hash text not null,
  prepared_by uuid not null, prepared_at timestamptz not null default now(),
  approved_by uuid, approved_at timestamptz, frozen_hash text,
  cancelled_by uuid, cancelled_at timestamptz, cancel_reason text,
  hold_reason text, held_by uuid, held_at timestamptz,
  check (status <> 'approved' or (approved_by is not null and frozen_hash is not null and due_date is not null)),
  check (approved_by is null or approved_by <> prepared_by)
);
create unique index vendor_settlements_no_uq on vendor_settlements (org_id, settlement_no);
-- one open draft per vendor and month; approved ones may coexist (a later supplementary settlement)
create unique index vendor_settlements_open_uq on vendor_settlements (org_id, vendor_id, month) where status = 'prepared';

create table settlement_lrs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  settlement_id uuid not null references vendor_settlements(id),
  trip_id uuid not null references trips(id),
  beneficiary_id uuid, billing_vendor_id uuid not null,
  vendor_cost_paise bigint not null, extras_paise bigint not null, recoveries_paise bigint not null,
  advance_bank_paise bigint not null, advance_diesel_paise bigint not null, extras_paid_paise bigint not null,
  active boolean not null default true
);
-- an LR can be in only one live settlement: a duplicate cannot be created even by a race
create unique index settlement_lrs_trip_uq on settlement_lrs (trip_id) where active;

create table settlement_gst_verifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  settlement_id uuid not null references vendor_settlements(id),
  vendor_invoice_no text not null, vendor_invoice_date date not null, vendor_gstin text not null,
  gstr2b_period text not null check (gstr2b_period ~ '^\d{4}-\d{2}$'),
  gst_paise bigint not null check (gst_paise > 0), note text,
  verified_by uuid not null, verified_at timestamptz not null default now()
);
create unique index settlement_gst_ver_uq on settlement_gst_verifications (settlement_id);

create table settlement_payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  settlement_id uuid not null references vendor_settlements(id),
  leg text not null check (leg in ('base','gst')),
  amount_paise bigint not null check (amount_paise > 0),
  beneficiary_id uuid not null, utr text not null, paid_on date not null,
  recorded_by uuid not null, recorded_at timestamptz not null default now()
);
create unique index settlement_payments_leg_uq on settlement_payments (settlement_id, leg);
create unique index settlement_payments_utr_uq on settlement_payments (org_id, upper(utr));

alter table ledger_entries drop constraint ledger_entries_entry_type_check;
alter table ledger_entries add constraint ledger_entries_entry_type_check check (entry_type in ('credit_note','debit_note','vendor_charge','vendor_recovery','extra_payment',
  'vendor_settlement','vendor_advance_applied','vendor_tds','vendor_onboarding_recovery','vendor_gst','vendor_payment'));
alter table ledger_entries add column settlement_id uuid;

-- The approved calculation is frozen: only the hold fields may change after approval, and approval cannot be undone.
create function freeze_settlement() returns trigger language plpgsql as $$
begin
  if old.status = 'approved' and (
       new.status <> 'approved'
       or (to_jsonb(new) - 'hold_reason' - 'held_by' - 'held_at') is distinct from (to_jsonb(old) - 'hold_reason' - 'held_by' - 'held_at')) then
    raise exception 'An approved vendor settlement is frozen' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger vendor_settlements_freeze before update on vendor_settlements for each row execute function freeze_settlement();

do $$
declare t text;
begin
  foreach t in array array['vendor_onboarding_advances','vendor_settlements','settlement_lrs','settlement_gst_verifications','settlement_payments'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert on %I to td_app', t);
  end loop;
end $$;
grant update on vendor_settlements, settlement_lrs to td_app;
grant select, insert on settlement_months to td_app;
grant update on pod_records to td_app;
