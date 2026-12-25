-- Phase 4B: overdue alerts (closures), retention/archive workflow. Local and synthetic only; nothing is deleted by this migration.
create table overdue_closures (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  item_type text not null check (item_type in ('invoice','settlement')),
  item_id uuid not null,
  reason text not null check (length(trim(reason)) > 0),
  closed_by uuid not null, closed_at timestamptz not null default now(),
  reopened_by uuid, reopened_at timestamptz, reopen_reason text
);
-- one open closure per item; a reopened one stays as history
create unique index overdue_closures_open_uq on overdue_closures (org_id, item_type, item_id) where reopened_at is null;

create table archive_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  fy text not null check (fy ~ '^\d{4}-\d{2}$'),
  status text not null default 'prepared' check (status in ('prepared','incomplete','verified','removal_approved')),
  package_dir text not null, manifest jsonb not null, manifest_hash text not null,
  prepared_by uuid not null, prepared_at timestamptz not null default now(),
  backup_ref text, verify_note text, verified_by uuid, verified_at timestamptz,
  removal_note text, removal_approved_by uuid, removal_approved_at timestamptz,
  dry_run_report jsonb, dry_run_at timestamptz
);
create unique index archive_runs_fy_uq on archive_runs (org_id, fy);

-- balances that stay online across an archive, with their original FY and the archive that holds their history
create table archive_carry_forward (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  archive_id uuid not null references archive_runs(id),
  item_type text not null check (item_type in ('invoice','settlement')),
  item_id uuid not null, original_fy text not null, outstanding_paise bigint not null
);
create unique index archive_carry_uq on archive_carry_forward (archive_id, item_type, item_id);

do $$
declare t text;
begin
  foreach t in array array['overdue_closures','archive_runs','archive_carry_forward'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert on %I to td_app', t);
  end loop;
end $$;
grant update on overdue_closures, archive_runs, archive_carry_forward to td_app;
