-- A client's rate list can be narrowed by business type, business sub type and vehicle type; empty means NA (not applicable, applies to all).
create table business_types (
  id uuid primary key default gen_random_uuid(), org_id uuid not null references organisations(id), legacy_id text, name text not null,
  status text not null default 'active' check (status in ('active','archived')), revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(), updated_by uuid, updated_at timestamptz not null default now()
);
create unique index business_types_name_uq on business_types (org_id, lower(name));
create table business_sub_types (like business_types including defaults);
alter table business_sub_types add primary key (id);
alter table business_sub_types add foreign key (org_id) references organisations(id);
alter table business_sub_types add check (status in ('active','archived'));
create unique index business_sub_types_name_uq on business_sub_types (org_id, lower(name));
alter table business_types enable row level security; alter table business_sub_types enable row level security;
create policy org_isolation on business_types using (org_id = app_org()) with check (org_id = app_org());
create policy org_isolation on business_sub_types using (org_id = app_org()) with check (org_id = app_org());
grant select, insert, update, delete on business_types, business_sub_types to td_app;

alter table rate_lines add column business_type text, add column business_sub_type text, add column vehicle_type text;
-- From and To may each be NA now (a rate for any origin, or for any destination).
alter table rate_lines drop constraint rate_lines_lane_pair;
