-- 001 core: organisations, employees, access revisions, auth, audit, idempotency, revisions.
-- Conventions: org_id on every business table (RLS), uuid PKs, UTC timestamptz, money in integer paise.

create table organisations (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);

create table employees (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  legacy_id text,
  code text not null,
  work_email text not null,
  full_name text not null,
  mobile text,
  department text,
  designation text,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, code),
  check (work_email = lower(work_email))
);
create unique index employees_email_uq on employees (work_email);

-- Role/status/scope history. The effective row is the latest revision with effective_from <= now().
create table employee_access_revisions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  employee_id uuid not null references employees(id),
  seq int not null,
  role text not null check (role in ('administrator','operations_executive','operations_manager','operations_head','finance_head','invoicing')),
  status text not null check (status in ('active','inactive')),
  effective_from timestamptz not null,
  assigned_client_ids uuid[] not null default '{}',
  manager_scope_type text check (manager_scope_type in ('all','client','region','location')),
  manager_scope_value text,
  finance_direct_limit_paise bigint check (finance_direct_limit_paise is null or finance_direct_limit_paise >= 0),
  reason text,
  changed_by uuid,
  created_at timestamptz not null default now(),
  unique (employee_id, seq),
  check (manager_scope_type is null or manager_scope_type = 'all' or manager_scope_value is not null)
);
create index employee_access_rev_idx on employee_access_revisions (employee_id, effective_from desc, seq desc);

create table auth_tokens (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  employee_id uuid not null references employees(id),
  token_hash text not null unique,
  purpose text not null check (purpose in ('invite','signin')),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  employee_id uuid not null references employees(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);

-- Local/staging mail capture. Nothing is ever sent from this table in Phase 1.
create table outbox_emails (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  to_email text not null,
  template text not null,
  payload jsonb not null default '{}',
  status text not null default 'captured' check (status in ('captured','sent')),
  created_at timestamptz not null default now()
);

create table audit_events (
  id bigserial primary key,
  org_id uuid not null references organisations(id),
  actor_employee_id uuid,
  entity_type text not null,
  entity_id text not null,
  action text not null,
  from_state text,
  to_state text,
  reason text,
  scope jsonb not null default '{}',
  revision int,
  request_id text,
  detail jsonb not null default '{}',
  at timestamptz not null default now()
);
create index audit_entity_idx on audit_events (org_id, entity_type, entity_id, id);

create function audit_events_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_events is append-only'; end $$;
create trigger audit_events_no_update before update or delete on audit_events
  for each row execute function audit_events_immutable();

create table idempotency_keys (
  org_id uuid not null references organisations(id),
  request_id text not null,
  action text not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  primary key (org_id, request_id)
);

create table master_revisions (
  id bigserial primary key,
  org_id uuid not null references organisations(id),
  entity_type text not null,
  entity_id uuid not null,
  revision int not null,
  snapshot jsonb not null,
  changed_by uuid,
  reason text,
  at timestamptz not null default now(),
  unique (entity_type, entity_id, revision)
);

-- Auth helpers run as the owner (SECURITY DEFINER) because sign-in happens before an org context exists.
create function auth_find_employee_by_email(p_email text)
returns table (employee_id uuid, org_id uuid) language sql security definer set search_path = public as $$
  select id, org_id from employees where work_email = lower(p_email)
$$;

create function auth_consume_token(p_hash text)
returns table (employee_id uuid, org_id uuid, purpose text) language plpgsql security definer set search_path = public as $$
declare t auth_tokens%rowtype;
begin
  update auth_tokens set used_at = now()
   where token_hash = p_hash and used_at is null and expires_at > now()
   returning * into t;
  if not found then return; end if;
  return query select t.employee_id, t.org_id, t.purpose;
end $$;

create function auth_issue_token(p_employee uuid, p_hash text, p_purpose text, p_ttl_minutes int)
returns void language plpgsql security definer set search_path = public as $$
declare o uuid;
begin
  select org_id into o from employees where id = p_employee;
  if o is null then raise exception 'unknown employee'; end if;
  insert into auth_tokens (org_id, employee_id, token_hash, purpose, expires_at)
  values (o, p_employee, p_hash, p_purpose, now() + make_interval(mins => p_ttl_minutes));
  insert into outbox_emails (org_id, to_email, template, payload)
  select o, e.work_email, 'auth_' || p_purpose, jsonb_build_object('employee_id', e.id)
    from employees e where e.id = p_employee;
end $$;

create function auth_session_employee(p_session uuid)
returns table (employee_id uuid, org_id uuid) language sql security definer set search_path = public as $$
  select s.employee_id, s.org_id from sessions s
   where s.id = p_session and s.revoked_at is null and s.expires_at > now()
$$;

create function auth_create_session(p_employee uuid, p_hours int)
returns uuid language plpgsql security definer set search_path = public as $$
declare sid uuid; o uuid;
begin
  select org_id into o from employees where id = p_employee;
  insert into sessions (org_id, employee_id, expires_at) values (o, p_employee, now() + make_interval(hours => p_hours))
  returning id into sid;
  return sid;
end $$;

create function auth_revoke_sessions(p_employee uuid)
returns void language sql security definer set search_path = public as $$
  update sessions set revoked_at = now() where employee_id = p_employee and revoked_at is null
$$;

-- Row level security: every business table is isolated by org via the transaction-local setting app.org_id.
create function app_org() returns uuid language sql stable as $$
  select nullif(current_setting('app.org_id', true), '')::uuid
$$;
