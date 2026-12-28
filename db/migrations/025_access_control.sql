-- Editable access: role presets and per-person exceptions, and the Finance Executive job type.
do $$
declare c record;
begin
  for c in select conname n from pg_constraint where conrelid = 'employee_access_revisions'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~ 'invoicing' loop
    execute format('alter table employee_access_revisions drop constraint %I', c.n);
  end loop;
end $$;
alter table employee_access_revisions add constraint employee_access_revisions_role_check
  check (role in ('administrator','operations_executive','operations_manager','operations_head','finance_head','finance_executive','invoicing'));

create table role_abilities (
  org_id uuid not null references organisations(id),
  role text not null,
  ability text not null,
  allowed boolean not null,
  set_by uuid not null, set_at timestamptz not null default now(),
  primary key (org_id, role, ability)
);
create table employee_abilities (
  org_id uuid not null references organisations(id),
  employee_id uuid not null references employees(id),
  ability text not null,
  allowed boolean not null,
  reason text, set_by uuid not null, set_at timestamptz not null default now(),
  primary key (employee_id, ability)
);
alter table role_abilities enable row level security; alter table employee_abilities enable row level security;
create policy org_isolation on role_abilities using (org_id = app_org()) with check (org_id = app_org());
create policy org_isolation on employee_abilities using (org_id = app_org()) with check (org_id = app_org());
grant select, insert, update, delete on role_abilities, employee_abilities to td_app;

-- A person's individual access goes with them when a never-active person is deleted.
create or replace function td_delete_employee(p_employee uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from employees where id = p_employee and org_id = app_org()) then raise exception 'unknown employee'; end if;
  delete from sessions where employee_id = p_employee;
  delete from auth_tokens where employee_id = p_employee;
  delete from employee_credentials where employee_id = p_employee;
  delete from notifications where recipient_id = p_employee;
  delete from reporting_managers where employee_id = p_employee or manager_id = p_employee;
  delete from employee_abilities where employee_id = p_employee;
  delete from employee_access_revisions where employee_id = p_employee;
  delete from employees where id = p_employee;
end $$;
