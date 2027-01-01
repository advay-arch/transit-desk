-- A deduction waiting for the next F&F that the vendor paid back directly: recorded, then confirmed by a second person. Until it is confirmed or turned down the amount is not deducted.
create table carry_collections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  trip_id uuid not null references trips(id),
  kind text not null check (kind in ('recovery','forfeited_advance')),
  amount_paise bigint not null check (amount_paise > 0),
  received_on date not null, reference text not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  recorded_by uuid not null, recorded_at timestamptz not null default now(),
  decided_by uuid, decided_at timestamptz
);
create index carry_collections_trip on carry_collections (trip_id);
create unique index carry_collections_open_uq on carry_collections (trip_id, kind) where status = 'pending';
alter table carry_collections enable row level security;
create policy org_isolation on carry_collections using (org_id = app_org()) with check (org_id = app_org());
grant select, insert on carry_collections to td_app;
grant update (status, decided_by, decided_at) on carry_collections to td_app;

alter table ledger_entries drop constraint ledger_entries_entry_type_check;
alter table ledger_entries add constraint ledger_entries_entry_type_check check (entry_type in ('credit_note','debit_note','vendor_charge','vendor_recovery','extra_payment',
  'vendor_settlement','vendor_advance_applied','vendor_tds','vendor_onboarding_recovery','vendor_gst','vendor_payment','balance_adjustment','invoice','receipt','vendor_refund'));
