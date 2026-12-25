-- Revamp items that belong to Phase 1: vendor KYC/contacts, dated pump discounts, dated client charge policy, import update + source tracking.
alter table vendors
  add column pan text,
  add column kyc_status text not null default 'pending' check (kyc_status in ('pending','verified','rejected')),
  add column kyc_note text, add column kyc_by uuid, add column kyc_at timestamptz,
  add column secondary_contact_name text, add column secondary_contact_mobile text;

create table petrol_pump_discounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  pump_id uuid not null references petrol_pumps(id),
  effective_from date not null,
  discount_paise bigint not null check (discount_paise >= 0),
  reason text,
  created_by uuid not null, created_at timestamptz not null default now(),
  unique (pump_id, effective_from)
);
create table client_charge_policies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  client_id uuid not null references clients(id),
  effective_from date not null,
  charge_rules jsonb not null,
  reason text,
  created_by uuid not null, created_at timestamptz not null default now(),
  unique (client_id, effective_from)
);
alter table import_rows add column action text check (action in ('create','update','unchanged')), add column legacy_id text;

do $$ declare t text; begin
  foreach t in array array['petrol_pump_discounts','client_charge_policies'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert on %I to td_app', t);
  end loop;
end $$;

alter table attachments drop constraint attachments_kind_check;
alter table attachments add constraint attachments_kind_check check (kind in ('vehicle_document','bank_proof','contract','kyc','import_source','odometer','pod','other'));
