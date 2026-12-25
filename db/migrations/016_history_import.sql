-- Read-only history of trips from before go-live, loaded from CSV/Excel. Never enters the live trip, rate or approval flow.
create table historic_trips (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  lr_no text not null,
  trip_date date not null,
  client_name text not null,
  vendor_name text,
  vehicle_no text,
  from_place text,
  to_place text,
  tonnes numeric(10,3) check (tonnes is null or tonnes > 0),
  freight_paise bigint check (freight_paise is null or freight_paise >= 0),
  vendor_cost_paise bigint check (vendor_cost_paise is null or vendor_cost_paise >= 0),
  advance_paise bigint check (advance_paise is null or advance_paise >= 0),
  status text,
  legacy_id text,
  batch_id uuid not null references import_batches(id),
  created_by uuid not null, created_at timestamptz not null default now()
);
create unique index historic_trips_lr_uq on historic_trips (org_id, lower(lr_no));
create index historic_trips_date_idx on historic_trips (org_id, trip_date desc);
alter table historic_trips enable row level security;
create policy org_isolation on historic_trips using (org_id = app_org()) with check (org_id = app_org());
grant select, insert on historic_trips to td_app;
