-- Truck types become a managed list; the vehicle keeps the chosen name as text.
create table truck_types (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  name text not null,
  status text not null default 'active' check (status in ('active','archived')),
  revision int not null default 1,
  created_by uuid, created_at timestamptz not null default now(),
  updated_by uuid, updated_at timestamptz not null default now()
);
create unique index truck_types_name_uq on truck_types (org_id, lower(name));
alter table truck_types enable row level security;
create policy org_isolation on truck_types using (org_id = app_org()) with check (org_id = app_org());
grant select, insert, update, delete on truck_types to td_app;

-- Keep every type already typed on a vehicle (first spelling wins, matched without letter case) and make the vehicle use that spelling.
insert into truck_types (org_id, name)
  select distinct on (org_id, lower(btrim(vehicle_type))) org_id, btrim(vehicle_type) from vehicles
  where btrim(coalesce(vehicle_type, '')) <> '' order by org_id, lower(btrim(vehicle_type)), created_at;
update vehicles v set vehicle_type = t.name from truck_types t
  where t.org_id = v.org_id and lower(t.name) = lower(btrim(v.vehicle_type)) and v.vehicle_type is distinct from t.name;
