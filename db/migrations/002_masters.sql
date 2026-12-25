-- 002 masters. Column names equal registry field keys (src/lib/masters/registry.ts); a test enforces this.
-- Common audit columns: status (active|archived), revision, created_*/updated_*, legacy_id.

create table clients (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  name text not null,
  gstin text,
  address text,
  client_type text,
  billing_contact text,
  whatsapp_number text,
  credit_days int not null default 0 check (credit_days >= 0),
  credit_start text not null default 'invoice_submission' check (credit_start in ('invoice_date','invoice_submission','customer_acceptance')),
  pod_mode text not null default 'soft' check (pod_mode in ('soft','hard')),
  pod_days int check (pod_days is null or pod_days >= 0),
  default_advance_pct numeric(5,2) check (default_advance_pct is null or (default_advance_pct between 0 and 100)),
  vendor_cost_mode text not null default 'contract_rate' check (vendor_cost_mode in ('contract_rate','percent_of_revenue','manual')),
  vendor_share_pct numeric(5,2) check (vendor_share_pct is null or (vendor_share_pct between 0 and 100)),
  charge_rules jsonb not null default '{}',
  mandatory_fields jsonb not null default '{}',
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  check (vendor_cost_mode <> 'percent_of_revenue' or vendor_share_pct is not null)
);
create unique index clients_name_uq on clients (org_id, lower(name));
create unique index clients_legacy_uq on clients (org_id, legacy_id) where legacy_id is not null;

create table places (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  name text not null,
  state text not null,
  allowed_as text not null check (allowed_as in ('origin','destination','both')),
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);
create unique index places_name_uq on places (org_id, lower(name));

create table routes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  name text not null,
  origin_place_id uuid not null references places(id),
  destination_place_id uuid not null references places(id),
  default_consignee text,
  approval_region text,
  approval_location text,
  distance_km numeric(10,2) check (distance_km is null or distance_km >= 0),
  transit_days int check (transit_days is null or transit_days >= 0),
  pod_days int check (pod_days is null or pod_days >= 0),
  hard_copy_pod boolean not null default false,
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  check (origin_place_id <> destination_place_id)
);
create unique index routes_name_uq on routes (org_id, lower(name));

create table vendors (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  name text not null,
  supplier_code text,
  state text,
  address text,
  mobile text,
  email text,
  contact_person text,
  gst_registered boolean not null default false,
  gstin text,
  gst_registration_date date,
  trade_name text,
  gst_billing boolean not null default false,
  gst_effective_from timestamptz,
  tds_pct numeric(5,2) check (tds_pct is null or (tds_pct between 0 and 100)),
  placement_status text not null default 'pending' check (placement_status in ('pending','approved','suspended')),
  placement_reason text,
  placement_by uuid,
  placement_at timestamptz,
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  check (not gst_registered or (gstin is not null and gst_registration_date is not null))
);
create unique index vendors_name_uq on vendors (org_id, lower(name));
create unique index vendors_code_uq on vendors (org_id, lower(supplier_code)) where supplier_code is not null;

-- One bank record per vendor; each change is snapshotted in master_revisions (entity_type 'vendor_bank').
create table vendor_banks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  vendor_id uuid not null references vendors(id),
  account_holder text not null,
  account_number_enc text not null,
  account_last4 text not null,
  ifsc text not null,
  bank_name text not null,
  account_type text not null check (account_type in ('current','savings','cash_credit','overdraft','other')),
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  unique (vendor_id)
);

create table drivers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  name text not null,
  phone text not null,
  vendor_id uuid references vendors(id),
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);

create table vehicles (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  number text not null,
  primary_vendor_id uuid not null references vendors(id),
  vehicle_type text,
  rated_tonnes numeric(8,2) check (rated_tonnes is null or rated_tonnes > 0),
  insurance_valid_to date not null,
  permit_valid_to date not null,
  fitness_valid_to date not null,
  allocated_by_other boolean not null default false,
  allocating_vendor_id uuid references vendors(id),
  default_driver_id uuid references drivers(id),
  fixed_vehicle boolean not null default false,
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  check (not allocated_by_other or (allocating_vendor_id is not null and allocating_vendor_id <> primary_vendor_id))
);
create unique index vehicles_number_uq on vehicles (org_id, number);

create table diesel_rates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  rate_date date not null,
  location text not null,
  state text not null,
  rate_paise int not null check (rate_paise > 0),
  review_status text not null default 'pending' check (review_status in ('pending','approved','rejected')),
  submitted_by uuid not null,
  submitted_at timestamptz not null default now(),
  reviewed_by uuid,
  reviewed_at timestamptz,
  rejection_reason text,
  revision int not null default 1,
  check (reviewed_by is null or reviewed_by <> submitted_by),
  check (review_status <> 'rejected' or rejection_reason is not null)
);
create unique index diesel_open_uq on diesel_rates (org_id, rate_date, lower(location), lower(state))
  where review_status in ('pending','approved');

create table petrol_pumps (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  name text not null,
  location text not null,
  state text not null,
  discount_paise int not null default 0 check (discount_paise >= 0),
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);
create unique index petrol_pumps_uq on petrol_pumps (org_id, lower(name), lower(location));

-- Rate lines. Price fields are immutable once activation_at has passed; use a revision row (supersedes_id).
create table rate_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  line_ref text not null,
  signed_ref text,
  client_id uuid not null references clients(id),
  route_id uuid references routes(id),
  vehicle_id uuid references vehicles(id),
  vendor_id uuid references vendors(id),
  business_model text not null check (business_model in ('monthly_rental','flexible_per_tonne','fixed_term')),
  order_type text,
  advance_category text check (advance_category in ('cement','non_cement')),
  applicable_from date not null,
  applicable_to date,
  activation_at timestamptz not null,
  revenue_paise bigint check (revenue_paise is null or revenue_paise >= 0),
  vendor_payable_paise bigint check (vendor_payable_paise is null or vendor_payable_paise >= 0),
  advance_override_pct numeric(5,2) check (advance_override_pct is null or (advance_override_pct between 0 and 100)),
  invoice_prep_days int check (invoice_prep_days is null or invoice_prep_days >= 0),
  -- monthly rental
  customer_rent_paise bigint check (customer_rent_paise is null or customer_rent_paise >= 0),
  vendor_rent_paise bigint check (vendor_rent_paise is null or vendor_rent_paise >= 0),
  customer_maint_per_km_paise bigint check (customer_maint_per_km_paise is null or customer_maint_per_km_paise >= 0),
  vendor_maint_per_km_paise bigint check (vendor_maint_per_km_paise is null or vendor_maint_per_km_paise >= 0),
  customer_bonus_per_tonne_paise bigint check (customer_bonus_per_tonne_paise is null or customer_bonus_per_tonne_paise >= 0),
  proration_basis text check (proration_basis in ('calendar_days','contracted_days')),
  onboarding_recovery_terms text,
  -- flexible per tonne
  customer_rate_per_tonne_paise bigint check (customer_rate_per_tonne_paise is null or customer_rate_per_tonne_paise >= 0),
  vendor_rate_per_tonne_paise bigint check (vendor_rate_per_tonne_paise is null or vendor_rate_per_tonne_paise >= 0),
  -- fixed term
  billing_basis text check (billing_basis in ('per_trip','per_tonne','per_month','other')),
  customer_rate_paise bigint check (customer_rate_paise is null or customer_rate_paise >= 0),
  vendor_rate_per_trip_paise bigint check (vendor_rate_per_trip_paise is null or vendor_rate_per_trip_paise >= 0),
  supersedes_id uuid references rate_lines(id),
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now(),
  check (applicable_to is null or applicable_to >= applicable_from)
);
create unique index rate_lines_ref_uq on rate_lines (org_id, lower(line_ref));
create index rate_lines_client_idx on rate_lines (org_id, client_id, applicable_from);

-- Workflow settings: append-only revisions per policy group, resolved by effective_from.
create table workflow_setting_revisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  setting_group text not null check (setting_group in ('lr_numbering','advance_policy','pod_invoicing')),
  seq int not null,
  effective_from timestamptz not null,
  values jsonb not null,
  reason text,
  changed_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, setting_group, seq)
);
