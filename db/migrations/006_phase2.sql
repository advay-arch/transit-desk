-- 006 Phase 2: requisition, trip, LR, quote, advances, batches, payments, fixed-vehicle readings.
-- Money is integer paise; business dates are IST dates; instants are UTC. History tables are append-only.

create table trips (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  status text not null default 'draft' check (status in ('draft','requisition_submitted','requisition_returned','trip_draft','trip_submitted','trip_returned','missing_head_review','missing_finance_review','issued','cancelled')),
  hard_lr_ref text not null,
  client_id uuid not null references clients(id),
  vehicle_id uuid not null references vehicles(id),
  driver_id uuid references drivers(id),
  route_id uuid not null references routes(id),
  origin_place_id uuid not null references places(id),
  destination_place_id uuid not null references places(id),
  trip_date date not null,
  consignee text not null,
  tonnes numeric(10,3) not null check (tonnes > 0),
  category text check (category in ('cement','non_cement')),
  goods jsonb not null default '[]',
  extra jsonb not null default '{}',
  charges jsonb not null default '{}',               -- paise by charge key (unloading, loading, fastag, ...)
  manual_vendor_cost_paise bigint check (manual_vendor_cost_paise is null or manual_vendor_cost_paise >= 0),
  rate_line_id uuid references rate_lines(id),
  primary_vendor_id uuid references vendors(id),
  allocating_vendor_id uuid references vendors(id),
  billing_vendor_id uuid references vendors(id),
  missing_reason text,
  quote jsonb,                                       -- frozen at issue
  trip_no text,
  lr_no text,
  lr_seq int,
  issued_at timestamptz,
  issued_by uuid,
  created_by uuid not null, created_at timestamptz not null default now(),
  requisition_submitted_by uuid, requisition_reviewed_by uuid, trip_submitted_by uuid,
  version int not null default 1,
  updated_at timestamptz not null default now(),
  check (status <> 'issued' or (trip_no is not null and lr_no is not null and quote is not null))
);
create unique index trips_hard_lr_uq on trips (org_id, upper(hard_lr_ref)) where status <> 'cancelled';
create unique index trips_lr_no_uq on trips (org_id, lr_no) where lr_no is not null;
create unique index trips_trip_no_uq on trips (org_id, trip_no) where trip_no is not null;
create index trips_status_idx on trips (org_id, status, trip_date);

create table trip_events (
  id bigserial primary key,
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  kind text not null,
  from_status text, to_status text,
  actor_id uuid not null, actor_role text not null,
  reason text, detail jsonb not null default '{}',
  at timestamptz not null default now()
);
create index trip_events_trip_idx on trip_events (trip_id, id);

create table lr_sequences (
  org_id uuid not null references organisations(id),
  scope text not null,                               -- 'all' or a calendar year
  last_seq int not null,
  primary key (org_id, scope)
);

create table advances (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  status text not null default 'draft' check (status in ('draft','finance_review','pending_manager','pending_admin','pending_finance','approved','returned','in_batch','verified','paid')),
  basis text not null default 'quote' check (basis in ('quote','actual')),
  basis_amount_paise bigint not null check (basis_amount_paise >= 0),
  pct numeric(5,2) not null, pct_source text not null,
  target_paise bigint not null check (target_paise >= 0),
  diesel_litres numeric(10,2) not null default 0 check (diesel_litres >= 0),
  diesel_rate_paise bigint, diesel_rate_source text, diesel_rate_id uuid, diesel_rate_reason text,
  pump_id uuid references petrol_pumps(id),
  diesel_paise bigint not null default 0,
  diesel_discount_paise bigint not null default 0,   -- tracked separately, never netted from the advance
  cash_trf_paise bigint not null default 0, fastag_paise bigint not null default 0, loading_paise bigint not null default 0,
  unloading_paise bigint not null default 0, bhatta_paise bigint not null default 0, other_paise bigint not null default 0,
  total_paise bigint not null default 0,
  bank_paise bigint not null default 0,              -- total - diesel
  vendor_id uuid not null references vendors(id),
  revision int not null default 1,
  requested_by uuid not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (total_paise = diesel_paise + cash_trf_paise + fastag_paise + loading_paise + unloading_paise + bhatta_paise + other_paise),
  check (bank_paise = total_paise - diesel_paise)
);
create unique index advances_trip_uq on advances (trip_id);

create table advance_events (
  id bigserial primary key,
  org_id uuid not null references organisations(id),
  advance_id uuid not null references advances(id),
  kind text not null, from_status text, to_status text,
  actor_id uuid not null, actor_role text not null, reason text, detail jsonb not null default '{}',
  at timestamptz not null default now()
);

-- Client-reimbursable actuals (toll/unloading) are staged for Finance review; never auto-posted.
create table reimbursable_actuals (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  advance_id uuid references advances(id),
  kind text not null check (kind in ('toll','unloading','other')),
  amount_paise bigint not null check (amount_paise > 0),
  status text not null default 'staged' check (status in ('staged','accepted','rejected')),
  note text, created_by uuid not null, created_at timestamptz not null default now(),
  reviewed_by uuid, reviewed_at timestamptz
);

create table advance_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  batch_no text not null,
  sheet_date date not null,
  status text not null default 'draft' check (status in ('draft','submitted','verified','returned','paid')),
  prepared_by uuid not null, verified_by uuid, verified_at timestamptz,
  return_reason text,
  created_at timestamptz not null default now()
);
create unique index advance_batches_no_uq on advance_batches (org_id, batch_no);

create table advance_batch_rows (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  batch_id uuid not null references advance_batches(id),
  advance_id uuid not null references advances(id),
  vendor_id uuid not null references vendors(id),
  total_paise bigint not null, diesel_paise bigint not null, bank_paise bigint not null,
  allocation_revision int not null,                  -- frozen at verification
  payee jsonb,                                       -- bank snapshot frozen at verification (account number encrypted at rest in vendor_banks; kept masked here)
  payee_hash text,
  unique (advance_id)
);

create table advance_payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  batch_id uuid not null references advance_batches(id),
  vendor_id uuid not null references vendors(id),
  utr text,                                          -- synthetic; null only for a diesel-only receipt
  paid_on date not null,
  amount_paise bigint not null check (amount_paise >= 0),
  kind text not null check (kind in ('bank','diesel_only')),
  status text not null default 'recorded' check (status in ('recorded','returned')),
  return_reason text,
  recorded_by uuid not null, recorded_at timestamptz not null default now(),
  check (kind = 'diesel_only' or utr is not null)
);
create unique index advance_payments_utr_uq on advance_payments (org_id, upper(utr)) where utr is not null and status = 'recorded';
create unique index advance_payments_group_uq on advance_payments (batch_id, vendor_id) where status = 'recorded';

create table payment_allocations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  payment_id uuid not null references advance_payments(id),
  batch_row_id uuid not null references advance_batch_rows(id),
  advance_id uuid not null references advances(id),
  amount_paise bigint not null check (amount_paise >= 0)
);

create table fixed_readings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  vehicle_id uuid not null references vehicles(id),
  reading_date date not null,
  opening_km numeric(10,1) not null check (opening_km >= 0),
  closing_km numeric(10,1) not null,
  derived_km numeric(10,1) generated always as (closing_km - opening_km) stored,
  opening_proof_id uuid, closing_proof_id uuid,
  status text not null default 'active' check (status in ('active','superseded')),
  supersedes_id uuid references fixed_readings(id),
  correction_reason text,
  created_by uuid not null, created_at timestamptz not null default now(),
  check (closing_km >= opening_km)
);
create unique index fixed_readings_active_uq on fixed_readings (org_id, vehicle_id, reading_date) where status = 'active';

do $$
declare t text;
begin
  foreach t in array array['trips','trip_events','lr_sequences','advances','advance_events','reimbursable_actuals','advance_batches','advance_batch_rows','advance_payments','payment_allocations','fixed_readings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert, update on %I to td_app', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to td_app;
-- history is append-only
revoke update on trip_events, advance_events from td_app;
-- a recorded payment and its allocations are never rewritten (a return flips status only)
revoke update on payment_allocations from td_app;

-- An issued trip is immutable at the database too: numbers, quote, rate, money inputs and parties cannot change.
create function trips_immutable_after_issue() returns trigger language plpgsql as $$
begin
  if old.status = 'issued' and (
       new.status <> 'issued' or new.trip_no is distinct from old.trip_no or new.lr_no is distinct from old.lr_no or new.lr_seq is distinct from old.lr_seq
    or new.quote is distinct from old.quote or new.rate_line_id is distinct from old.rate_line_id or new.charges is distinct from old.charges
    or new.manual_vendor_cost_paise is distinct from old.manual_vendor_cost_paise or new.tonnes is distinct from old.tonnes
    or new.client_id is distinct from old.client_id or new.vehicle_id is distinct from old.vehicle_id or new.route_id is distinct from old.route_id
    or new.hard_lr_ref is distinct from old.hard_lr_ref or new.billing_vendor_id is distinct from old.billing_vendor_id or new.trip_date is distinct from old.trip_date) then
    raise exception 'Issued trip % is immutable', old.id using errcode = '23514';
  end if;
  return new;
end $$;
create trigger trips_immutable before update on trips for each row execute function trips_immutable_after_issue();

grant delete on advance_batch_rows to td_app; -- a returned batch releases its rows
