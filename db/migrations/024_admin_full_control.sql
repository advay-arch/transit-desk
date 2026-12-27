-- Owner decision (2026-12-27): the Administrator can do everything, including acting as their own second person,
-- and what the Administrator edits cannot be changed by any other role.

create table admin_locks (
  org_id uuid not null references organisations(id),
  entity_type text not null,
  entity_id uuid not null,
  field text not null,
  locked_by uuid not null,
  locked_at timestamptz not null default now(),
  primary key (entity_type, entity_id, field)
);
alter table admin_locks enable row level security;
create policy org_isolation on admin_locks using (org_id = app_org()) with check (org_id = app_org());
grant select, insert, delete on admin_locks to td_app;

-- Second-person rules: still enforced for everyone except an active Administrator.
do $$
declare c record;
begin
  for c in select conrelid::regclass t, conname n from pg_constraint
    where contype = 'c' and conrelid in ('diesel_rates'::regclass, 'edit_requests'::regclass, 'vendor_settlements'::regclass, 'bank_batches'::regclass)
      and pg_get_constraintdef(oid) ~ '(reviewed_by <> submitted_by|approver_id <> requested_by|approved_by <> prepared_by)'
  loop execute format('alter table %s drop constraint %I', c.t, c.n); end loop;
end $$;

create function td_second_person() returns trigger language plpgsql as $$
declare maker uuid := (to_jsonb(new) ->> tg_argv[0])::uuid; checker uuid := (to_jsonb(new) ->> tg_argv[1])::uuid;
begin
  if checker is not null and checker = maker and coalesce((select r.role = 'administrator' and r.status = 'active' from employee_access_revisions r
       where r.employee_id = checker and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1), false) is not true then
    raise exception 'A different person must approve this' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger second_person before insert or update on diesel_rates for each row execute function td_second_person('submitted_by', 'reviewed_by');
create trigger second_person before insert or update on edit_requests for each row execute function td_second_person('requested_by', 'approver_id');
create trigger second_person before insert or update on vendor_settlements for each row execute function td_second_person('prepared_by', 'approved_by');
create trigger second_person before insert or update on bank_batches for each row execute function td_second_person('prepared_by', 'approved_by');

-- A person who never acted can be deleted outright; anyone with history is blocked instead. Sign-in rows are not
-- writable by the app role, hence security definer, pinned to the caller's organisation.
create function td_delete_employee(p_employee uuid) returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from employees where id = p_employee and org_id = app_org()) then raise exception 'unknown employee'; end if;
  delete from sessions where employee_id = p_employee;
  delete from auth_tokens where employee_id = p_employee;
  delete from employee_credentials where employee_id = p_employee;
  delete from notifications where recipient_id = p_employee;
  delete from reporting_managers where employee_id = p_employee or manager_id = p_employee;
  delete from employee_access_revisions where employee_id = p_employee;
  delete from employees where id = p_employee;
end $$;
revoke all on function td_delete_employee(uuid) from public;
grant execute on function td_delete_employee(uuid) to td_app;
