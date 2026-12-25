-- 009 Phase 2 alignment with the owner decision map (2026-12-22). Additive only; issued records and history are untouched.

-- Reporting-manager route: an executive may have several managers; the creator picks one per requisition.
create table reporting_managers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  employee_id uuid not null references employees(id),
  manager_id uuid not null references employees(id),
  created_by uuid, created_at timestamptz not null default now(),
  check (employee_id <> manager_id),
  unique (employee_id, manager_id)
);
alter table trips
  add column review_manager_id uuid,                                   -- the reporting manager chosen at submission (null = none, goes to the Operations Head)
  add column review_level text not null default 'manager' check (review_level in ('manager','operations_head','administrator')),
  add column cap_exception_by uuid, add column cap_exception_at timestamptz, add column cap_exception_reason text,   -- Admin-only exception above the base-freight cap
  add column fixed_vendor_amount_paise bigint check (fixed_vendor_amount_paise is null or fixed_vendor_amount_paise > 0),
  add column fixed_amount_by uuid, add column fixed_amount_at timestamptz, add column fixed_amount_note text;
alter table advances
  add column contract_type text check (contract_type in ('cement','non_cement','fixed','ad_hoc')),
  add column payee_set_by uuid, add column payee_set_at timestamptz, add column payee_reason text;                       -- Finance-chosen beneficiary, separate from the GST-billing vendor

-- Finance closes a financial year; invoice and note numbering restart only after the close.
create table fy_closures (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  fy text not null check (fy ~ '^\d{4}-\d{2}$'),
  closed_by uuid not null, closed_at timestamptz not null default now(), note text,
  unique (org_id, fy)
);

-- A payment that predates a missing trip is linked to its existing UTR (not a new payment).
alter table advance_payments add column linked_existing boolean not null default false;
alter table advance_batches add column kind text not null default 'sheet' check (kind in ('sheet','existing_utr'));

do $$
declare t text;
begin
  foreach t in array array['reporting_managers','fy_closures'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert on %I to td_app', t);
  end loop;
end $$;
grant delete on reporting_managers to td_app;
