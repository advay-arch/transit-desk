-- 1. An issued LR can be cancelled: asked for with a reason, decided by the Administrator. The LR number stays used.
create table lr_cancellations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  reason text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_by uuid not null, requested_at timestamptz not null default now(),
  decided_by uuid, decided_at timestamptz, decided_reason text
);
create unique index lr_cancellations_open_uq on lr_cancellations (trip_id) where status = 'pending';

alter table advances drop constraint advances_status_check;
alter table advances add constraint advances_status_check check (status in ('draft','finance_review','pending_manager','pending_admin','pending_finance','approved','returned','in_batch','verified','paid','cancelled'));

create or replace function trips_immutable_after_issue() returns trigger language plpgsql as $$
begin
  if old.lr_no is not null and old.status = 'cancelled' and new.status <> 'cancelled' then
    raise exception 'Cancelled LR % stays cancelled', old.id using errcode = '23514';
  end if;
  if old.lr_no is not null and old.status in ('issued', 'trip_submitted') and (
       new.status not in ('issued', 'trip_submitted', 'cancelled') or new.trip_no is distinct from old.trip_no or new.lr_no is distinct from old.lr_no or new.lr_seq is distinct from old.lr_seq
    or new.quote is distinct from old.quote or new.rate_line_id is distinct from old.rate_line_id or new.charges is distinct from old.charges
    or new.manual_vendor_cost_paise is distinct from old.manual_vendor_cost_paise or new.manual_revenue_paise is distinct from old.manual_revenue_paise or new.tonnes is distinct from old.tonnes
    or new.client_id is distinct from old.client_id or new.vehicle_id is distinct from old.vehicle_id or new.route_id is distinct from old.route_id
    or new.hard_lr_ref is distinct from old.hard_lr_ref or new.billing_vendor_id is distinct from old.billing_vendor_id or new.trip_date is distinct from old.trip_date) then
    raise exception 'Issued trip % is immutable', old.id using errcode = '23514';
  end if;
  return new;
end $$;

-- 2. What a vendor still owes from earlier LRs, taken from a later settlement. Insert-only: a row counts while its settlement is prepared or approved.
-- A negative amount gives back something taken earlier that turned out not to be owed.
create table settlement_carries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  settlement_id uuid not null references vendor_settlements(id),
  trip_id uuid not null references trips(id),
  kind text not null check (kind in ('recovery','forfeited_advance')),
  amount_paise bigint not null check (amount_paise <> 0),
  created_at timestamptz not null default now(),
  unique (settlement_id, trip_id, kind)
);
create index settlement_carries_trip on settlement_carries (trip_id);
create table carry_postponements (
  id bigserial primary key,
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  kind text not null check (kind in ('recovery','forfeited_advance')),
  until_date date,                                   -- null = deduct again from now on
  reason text not null, created_by uuid not null, created_at timestamptz not null default now()
);
create index carry_postponements_trip on carry_postponements (trip_id);
alter table vendor_settlements add column brought_forward_paise bigint not null default 0;

-- 3. A settlement payment the bank returned: reported, confirmed by a second person, then paid again with a new UTR.
alter table settlement_payments add column status text not null default 'recorded' check (status in ('recorded','returned')),
  add column return_reason text, add column return_requested_by uuid, add column return_requested_at timestamptz, add column returned_by uuid, add column returned_at timestamptz;
drop index settlement_payments_leg_uq;
create unique index settlement_payments_leg_uq on settlement_payments (settlement_id, leg) where status = 'recorded';
grant update (status, return_reason, return_requested_by, return_requested_at, returned_by, returned_at) on settlement_payments to td_app;
create or replace function settlement_unpaid(sid uuid) returns bigint language sql stable as $$
  select s.base_payable_paise + s.gst_paise - coalesce((select sum(amount_paise) from settlement_payments p where p.settlement_id = s.id and p.status = 'recorded'), 0) from vendor_settlements s where s.id = sid $$;

-- 5. A partial delivery bills the delivered tonnes, or the amount Finance enters when the trip has one fixed price.
alter table deliveries add column delivered_tonnes numeric(10,3) check (delivered_tonnes > 0),
  add column partial_bill_paise bigint check (partial_bill_paise > 0), add column partial_bill_by uuid, add column partial_bill_note text;

-- 6. Why a vehicle that is still out on another LR is being used.
alter table trips add column vehicle_busy_reason text;

do $$
declare t text;
begin
  foreach t in array array['lr_cancellations','settlement_carries','carry_postponements'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert on %I to td_app', t);
  end loop;
end $$;
grant update (status, decided_by, decided_at, decided_reason) on lr_cancellations to td_app;
grant usage on sequence carry_postponements_id_seq to td_app;
