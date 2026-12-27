-- Admin-managed username and password for non-Admin staff, and a help-request path from the sign-in page.
-- Passwords are stored only as salted scrypt hashes in a table the app role cannot read the hash from; nobody can retrieve a password, only replace it.
create table employee_credentials (
  employee_id uuid primary key references employees(id),
  org_id uuid not null references organisations(id),
  username text not null,
  password_hash text not null,
  set_by uuid references employees(id),
  set_at timestamptz not null default now()
);
create unique index employee_credentials_username_uq on employee_credentials (lower(username));
alter table employee_credentials enable row level security;
create policy org_isolation on employee_credentials using (org_id = app_org()) with check (org_id = app_org());
grant select (employee_id, org_id, username, set_by, set_at), insert, update on employee_credentials to td_app;

create table credential_failures (
  username text primary key, failures int not null default 0, locked_until timestamptz, updated_at timestamptz not null default now()
);
revoke all on credential_failures from public;

-- Sign-in runs before any org context exists, so these run as the owner.
create function auth_credential_lookup(p_username text)
returns table (employee_id uuid, org_id uuid, password_hash text, locked boolean) language sql security definer set search_path = public as $$
  select c.employee_id, c.org_id, c.password_hash,
         coalesce((select f.locked_until > now() from credential_failures f where f.username = lower(p_username)), false)
    from employee_credentials c where lower(c.username) = lower(p_username)
$$;
create function auth_credential_locked(p_username text) returns boolean language sql security definer set search_path = public as $$
  select coalesce((select locked_until > now() from credential_failures where username = lower(p_username)), false)
$$;
create function auth_credential_fail(p_username text) returns void language plpgsql security definer set search_path = public as $$
begin
  insert into credential_failures (username, failures) values (lower(p_username), 1)
  on conflict (username) do update set
    failures = case when credential_failures.locked_until is not null and credential_failures.locked_until < now() then 1 else credential_failures.failures + 1 end,
    locked_until = case when (case when credential_failures.locked_until is not null and credential_failures.locked_until < now() then 1 else credential_failures.failures + 1 end) >= 5 then now() + interval '15 minutes' else null end,
    updated_at = now();
end $$;
create function auth_credential_clear(p_username text) returns void language sql security definer set search_path = public as $$
  delete from credential_failures where username = lower(p_username)
$$;

-- Help request from the sign-in page: tells the active Administrators of that person's organisation, once an hour per person. Reveals nothing to the caller.
alter table notifications drop constraint notifications_kind_check;
alter table notifications add constraint notifications_kind_check check (kind in ('trip_created','payment_recorded','final_settlement','help_request'));
create function auth_help_request(p_identifier text, p_note text) returns void language plpgsql security definer set search_path = public as $$
declare e employees%rowtype; k text;
begin
  select x.* into e from employees x where x.work_email = lower(trim(p_identifier))
     or x.id = (select c.employee_id from employee_credentials c where lower(c.username) = lower(trim(p_identifier))) limit 1;
  if not found then return; end if;
  k := 'help:' || e.id || ':' || to_char(now() at time zone 'Asia/Kolkata', 'YYYYMMDDHH24');
  insert into notifications (org_id, recipient_id, event_key, kind, title, body, link)
  select e.org_id, a.id, k, 'help_request', 'Sign-in help requested: ' || e.full_name,
         left(coalesce(nullif(trim(p_note), ''), 'No note given.'), 300), '/admin/access/' || e.id
    from employees a join lateral (select role, status from employee_access_revisions r where r.employee_id = a.id and r.effective_from <= clock_timestamp() order by r.effective_from desc, r.seq desc limit 1) r on true
   where a.org_id = e.org_id and r.role = 'administrator' and r.status = 'active'
  on conflict do nothing;
end $$;
revoke all on function auth_credential_lookup(text), auth_credential_locked(text), auth_credential_fail(text), auth_credential_clear(text), auth_help_request(text,text) from public;
grant execute on function auth_credential_lookup(text), auth_credential_locked(text), auth_credential_fail(text), auth_credential_clear(text), auth_help_request(text,text) to td_app;
