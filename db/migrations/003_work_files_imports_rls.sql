-- 003 work allocation, edit requests, attachments, import batches, then RLS + grants.

create table work_allocations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  item_type text not null check (item_type in ('daily_reading','milestone','pod','invoice_submission')),
  subject_type text not null,
  subject_id text not null,
  assignee_id uuid not null references employees(id),
  approver_id uuid not null references employees(id),
  assigned_by uuid not null references employees(id),
  status text not null default 'open' check (status in ('open','done','cancelled')),
  created_at timestamptz not null default now(),
  check (assignee_id <> approver_id)
);
create unique index work_alloc_open_uq on work_allocations (org_id, item_type, subject_type, subject_id) where status = 'open';

create table edit_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  allocation_id uuid references work_allocations(id),
  target_type text not null,
  target_id text not null,
  requested_by uuid not null references employees(id),
  reason text not null check (length(btrim(reason)) > 0),
  requested_at timestamptz not null default now(),
  decision text not null default 'pending' check (decision in ('pending','approved','rejected')),
  approver_id uuid references employees(id),
  decided_at timestamptz,
  decision_reason text,
  expires_at timestamptz,
  consumed_at timestamptz,
  consumed_by uuid references employees(id),
  check (approver_id is null or approver_id <> requested_by),
  check (consumed_at is null or decision = 'approved')
);

create table attachments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  owner_type text not null,
  owner_id uuid not null,
  kind text not null check (kind in ('vehicle_document','bank_proof','contract','import_source','odometer','pod','other')),
  original_name text not null,
  stored_name text not null,
  mime text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null,
  uploaded_by uuid not null,
  captured_at timestamptz not null default now()
);
create index attachments_owner_idx on attachments (org_id, owner_type, owner_id);

create table import_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  master text not null,
  filename text not null,
  source_hash text not null,
  status text not null default 'previewed' check (status in ('previewed','committed')),
  total_rows int not null default 0,
  valid_rows int not null default 0,
  error_rows int not null default 0,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  committed_by uuid,
  committed_at timestamptz,
  unique (org_id, master, source_hash)
);

create table import_rows (
  id bigserial primary key,
  org_id uuid not null references organisations(id),
  batch_id uuid not null references import_batches(id) on delete cascade,
  row_no int not null,
  raw jsonb not null,
  ok boolean not null,
  errors jsonb not null default '[]',
  entity_id uuid,
  unique (batch_id, row_no)
);

-- ===== Row level security =====
do $$
declare t text;
begin
  for t in select c.table_name from information_schema.columns c
           join information_schema.tables tb on tb.table_name = c.table_name and tb.table_schema = c.table_schema
           where c.table_schema = 'public' and c.column_name = 'org_id' and tb.table_type = 'BASE TABLE'
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
  end loop;
end $$;
alter table organisations enable row level security;
create policy org_isolation on organisations using (id = app_org());

-- ===== Grants for the application role =====
grant usage on schema public to td_app;
grant select, insert, update, delete on all tables in schema public to td_app;
grant usage, select on all sequences in schema public to td_app;
revoke update, delete on audit_events from td_app;
revoke update, delete on master_revisions from td_app;
revoke all on auth_tokens, sessions from td_app;
revoke insert, update, delete on outbox_emails from td_app;
grant execute on function auth_find_employee_by_email(text), auth_consume_token(text),
  auth_issue_token(uuid,text,text,int), auth_session_employee(uuid), auth_create_session(uuid,int),
  auth_revoke_sessions(uuid), app_org() to td_app;
