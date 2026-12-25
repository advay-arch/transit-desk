-- 007 Phase 3: delivery, POD, post-delivery adjustments, client invoices, receipts, notes, follow-ups, reminders.
-- Money is integer paise; business dates are IST dates; instants are UTC. History tables are append-only.

-- A reviewed policy group for owner-gated treatments (absent = not enabled, and the workflow says so).
alter table workflow_setting_revisions drop constraint if exists workflow_setting_revisions_setting_group_check;
alter table workflow_setting_revisions add constraint workflow_setting_revisions_setting_group_check
  check (setting_group in ('lr_numbering','advance_policy','pod_invoicing','p3_policy'));

create table deliveries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  delivered_at timestamptz not null,
  delivery_date date not null,
  outcome text not null default 'delivered' check (outcome in ('delivered','partial','failed')),
  exception_kind text check (exception_kind in ('shortage','damage','other')),
  exception_note text,
  exception_cleared_by uuid, exception_cleared_reason text, exception_cleared_at timestamptz,
  commitment_days int,                         -- route transit days at the time of recording
  recorded_by uuid not null, revision int not null default 1,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (outcome = 'delivered' and exception_kind is null or exception_note is not null)
);
create unique index deliveries_trip_uq on deliveries (trip_id);

create table pod_records (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  mode text not null check (mode in ('soft','hard')),
  tat_days int, tat_source text,                -- client | route | default | null (policy missing)
  base_date date not null, base_source text not null check (base_source in ('delivery','trip_date')),
  due_date date,
  policy_revision text,
  status text not null default 'missing' check (status in ('missing','submitted','insufficient','rejected','accepted')),
  reference text, received_date date, soft_copy boolean not null default false,
  physical_received_date date, physical_verifier uuid,
  recorded_by uuid, reviewed_by uuid, review_reason text, accepted_date date,
  service_month text not null,                  -- YYYY-MM of the trip date
  qualifying_received_date date, eligible_month text, late boolean,
  settlement_locked boolean not null default false,   -- set by Phase 4 when a settlement posts for the month
  follow_up_owner uuid, follow_up_comment text, next_action text, next_action_date date,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  check (status <> 'accepted' or (accepted_date is not null and reviewed_by is not null and eligible_month is not null))
);
create unique index pod_trip_uq on pod_records (trip_id);

-- one append-only audit stream for every Phase 3 object
create table p3_events (
  id bigserial primary key,
  org_id uuid not null references organisations(id),
  entity_type text not null, entity_id uuid not null,
  kind text not null,
  actor_id uuid not null, actor_role text not null,
  reason text, detail jsonb not null default '{}',
  effective_date date,
  at timestamptz not null default now()
);
create index p3_events_entity_idx on p3_events (entity_type, entity_id, id);

-- restricted correction of a recorded delivery or an accepted POD: requested, then decided by someone else
create table corrections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  target text not null check (target in ('delivery','pod')),
  proposed jsonb not null, reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_by uuid not null, decided_by uuid, decided_reason text,
  created_at timestamptz not null default now(), decided_at timestamptz
);

create table adjustments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  category text not null check (category in ('loading','unloading','fastag_toll','detention','bhatta','diesel','damage','shortage','other')),
  client_effect text not null default 'none' check (client_effect in ('none','charge','credit')),
  client_amount_paise bigint not null default 0 check (client_amount_paise >= 0),
  vendor_effect text not null default 'none' check (vendor_effect in ('none','charge','recovery')),
  vendor_amount_paise bigint not null default 0 check (vendor_amount_paise >= 0),
  payer text check (payer in ('company','vendor','client','driver')),      -- who pays upfront
  liable text check (liable in ('client','vendor','company')),            -- who owes it
  quoted_paise bigint, actual_paise bigint, approved_paise bigint, reconciled_paise bigint,
  recovered_paise bigint not null default 0 check (recovered_paise >= 0),
  advance_linked boolean not null default false,
  is_additional boolean not null default false,
  reason text not null, evidence_ref text,
  status text not null default 'proposed' check (status in ('proposed','approved','rejected','returned')),
  event_key text not null,
  invoice_id uuid,                                                        -- set while a client charge is on an invoice
  proposed_by uuid not null, reviewed_by uuid, review_reason text, decided_at timestamptz,
  created_at timestamptz not null default now(),
  check (client_effect <> 'none' or client_amount_paise = 0), check (vendor_effect <> 'none' or vendor_amount_paise = 0),
  check (client_effect <> 'none' or vendor_effect <> 'none')
);
create unique index adjustments_key_uq on adjustments (org_id, event_key);

create table invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  invoice_no text not null,
  client_id uuid not null references clients(id),
  invoice_date date not null,
  prepared_on date not null,                        -- IST business date the invoice was prepared (age basis)
  billing_name text not null, billing_gstin text,
  status text not null default 'pending_approval' check (status in ('pending_approval','approved','rejected')),
  base_paise bigint not null check (base_paise >= 0),
  tax_pct numeric(5,2) not null, tax_paise bigint not null check (tax_paise >= 0), gross_paise bigint not null check (gross_paise >= 0),
  credit_days int not null, credit_start text not null,
  created_by uuid not null, approved_by uuid, approved_at timestamptz, reject_reason text, rejected_by uuid,
  snapshot jsonb,                                  -- frozen at approval
  submitted_on date, channel text, submission_ref text, due_date date, submission_count int not null default 0,
  version int not null default 1,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index invoices_no_uq on invoices (org_id, upper(invoice_no)) where status <> 'rejected';

create table invoice_lrs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  invoice_id uuid not null references invoices(id),
  trip_id uuid not null references trips(id),
  base_paise bigint not null check (base_paise >= 0),          -- LR revenue from the frozen quote (includes charges the LR already carries)
  adjustments_paise bigint not null default 0 check (adjustments_paise >= 0),
  active boolean not null default true,
  released_at timestamptz, release_reason text,
  created_at timestamptz not null default now()
);
-- an LR reserves at most one active invoice: the database, not the application, decides a race
create unique index invoice_lrs_active_uq on invoice_lrs (trip_id) where active;
create index invoice_lrs_invoice_idx on invoice_lrs (invoice_id);

create table notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  kind text not null check (kind in ('credit','debit')),
  source text not null default 'manual' check (source in ('manual','system')),
  client_id uuid not null references clients(id),
  invoice_id uuid not null references invoices(id),
  trip_id uuid references trips(id),
  adjustment_id uuid references adjustments(id),
  note_no text not null, note_date date not null,
  amount_paise bigint not null check (amount_paise > 0),
  tax_treatment text not null default 'none' check (tax_treatment in ('none')),   -- other variants stay disabled until the owner approves them
  reason text not null,
  status text not null default 'proposed' check (status in ('proposed','approved','rejected')),
  event_key text not null,
  proposed_by uuid not null, reviewed_by uuid, review_reason text, decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index notes_key_uq on notes (org_id, event_key);
create unique index notes_no_uq on notes (org_id, upper(note_no)) where status <> 'rejected';

create table receipts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  client_id uuid not null references clients(id),
  received_date date not null,
  bank_paise bigint not null check (bank_paise >= 0), tds_paise bigint not null default 0 check (tds_paise >= 0),
  bank_ref text, tds_ref text, proof_ref text,
  request_key text not null,
  status text not null default 'active' check (status in ('active','reversal_pending','reversed')),
  recorded_by uuid not null,
  reversal_reason text, reversal_requested_by uuid, reversed_by uuid, reversed_at timestamptz,
  created_at timestamptz not null default now(),
  check (bank_paise + tds_paise > 0)
);
create unique index receipts_key_uq on receipts (org_id, request_key);
create unique index receipts_bank_ref_uq on receipts (org_id, client_id, upper(bank_ref)) where bank_ref is not null and status <> 'reversed';

create table receipt_allocations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  receipt_id uuid not null references receipts(id),
  invoice_id uuid not null references invoices(id),
  bank_paise bigint not null check (bank_paise >= 0), tds_paise bigint not null default 0 check (tds_paise >= 0),
  reversed boolean not null default false,
  created_at timestamptz not null default now(),
  check (bank_paise + tds_paise > 0)
);
create index receipt_alloc_invoice_idx on receipt_allocations (invoice_id);

create table collection_followups (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  invoice_id uuid not null references invoices(id),
  owner_id uuid not null, comment text not null, next_action text, next_date date,
  created_by uuid not null, created_at timestamptz not null default now()
);

create table reminders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  kind text not null, item_id uuid not null, owner_id uuid not null, for_date date not null,
  message text not null, created_at timestamptz not null default now(),
  read_at timestamptz
);
create unique index reminders_once_uq on reminders (org_id, kind, item_id, owner_id, for_date);

do $$
declare t text;
begin
  foreach t in array array['deliveries','pod_records','p3_events','corrections','adjustments','invoices','invoice_lrs','notes','receipts','receipt_allocations','collection_followups','reminders'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert, update on %I to td_app', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to td_app;
revoke update on p3_events from td_app;
revoke update on receipt_allocations from td_app;
grant update (reversed) on receipt_allocations to td_app;

-- Over-allocation is refused by the database: allocations and approved notes can never exceed the invoice gross,
-- whichever session writes them. The invoice row lock serialises simultaneous allocations.
create function receipt_allocation_guard() returns trigger language plpgsql as $$
declare g bigint; alloc bigint; cr bigint; dr bigint;
begin
  if new.reversed then return new; end if;
  select gross_paise into g from invoices where id = new.invoice_id for update;
  select coalesce(sum(bank_paise + tds_paise), 0) into alloc from receipt_allocations where invoice_id = new.invoice_id and not reversed and id is distinct from new.id;
  select coalesce(sum(amount_paise) filter (where kind = 'credit'), 0), coalesce(sum(amount_paise) filter (where kind = 'debit'), 0)
    into cr, dr from notes where invoice_id = new.invoice_id and status = 'approved';
  if alloc + new.bank_paise + new.tds_paise > g - cr + dr then
    raise exception 'Allocation exceeds the invoice balance' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger receipt_allocation_guard before insert or update on receipt_allocations for each row execute function receipt_allocation_guard();

-- An approved invoice's money and identity never change (submission fields and status bookkeeping still can).
create function invoices_frozen_after_approval() returns trigger language plpgsql as $$
begin
  if old.status = 'approved' and (
       new.status <> 'approved' or new.invoice_no is distinct from old.invoice_no or new.client_id is distinct from old.client_id
    or new.invoice_date is distinct from old.invoice_date or new.base_paise is distinct from old.base_paise or new.tax_paise is distinct from old.tax_paise
    or new.gross_paise is distinct from old.gross_paise or new.tax_pct is distinct from old.tax_pct or new.snapshot is distinct from old.snapshot
    or new.credit_days is distinct from old.credit_days or new.billing_gstin is distinct from old.billing_gstin) then
    raise exception 'Approved invoice % is frozen', old.id using errcode = '23514';
  end if;
  return new;
end $$;
create trigger invoices_frozen before update on invoices for each row execute function invoices_frozen_after_approval();
