-- Phase 4B completion: overdue alerts are cleared only by a linked resolution (receipt, payment or an approved balance adjustment),
-- never by a reason alone; Finance can only acknowledge. Also: archive backup location, opening-balance proposals, and helper functions for retention windows.
drop table overdue_closures;

create table overdue_acknowledgements (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  item_type text not null check (item_type in ('invoice','settlement')),
  item_id uuid not null,
  note text not null check (length(trim(note)) > 0),
  acknowledged_by uuid not null, acknowledged_at timestamptz not null default now()
);
create index overdue_ack_item_idx on overdue_acknowledgements (item_type, item_id, acknowledged_at desc);

-- An approved balance adjustment on an invoice (write-off, contra or another approved resolution). It lowers the balance and posts a separate ledger entry.
create table balance_resolutions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  invoice_id uuid not null references invoices(id),
  kind text not null check (kind in ('write_off','contra','other')),
  amount_paise bigint not null check (amount_paise > 0),
  reason text not null check (length(trim(reason)) > 0), evidence_ref text not null check (length(trim(evidence_ref)) > 0),
  status text not null default 'proposed' check (status in ('proposed','approved','rejected','reversed')),
  proposed_by uuid not null, proposed_at timestamptz not null default now(),
  decided_by uuid, decided_at timestamptz, decision_reason text,
  reversed_by uuid, reversed_at timestamptz, reverse_reason text
);
create index balance_resolutions_inv_idx on balance_resolutions (invoice_id, status);

alter table ledger_entries drop constraint ledger_entries_entry_type_check;
alter table ledger_entries add constraint ledger_entries_entry_type_check check (entry_type in ('credit_note','debit_note','vendor_charge','vendor_recovery','extra_payment',
  'vendor_settlement','vendor_advance_applied','vendor_tds','vendor_onboarding_recovery','vendor_gst','vendor_payment','balance_adjustment'));

alter table archive_runs add column backup_dir text;
create table archive_opening_balances (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  archive_id uuid not null references archive_runs(id),
  party_type text not null check (party_type in ('client','vendor')), party_id uuid not null,
  original_fy text not null, amount_paise bigint not null,
  status text not null default 'proposed' check (status in ('proposed')),   -- posting an opening balance belongs to real removal, which is not built
  created_at timestamptz not null default now()
);
create unique index archive_opening_uq on archive_opening_balances (archive_id, party_type, party_id);

create function invoice_outstanding(inv uuid) returns bigint language sql stable as $$
  select i.gross_paise::bigint
    - coalesce((select sum(amount_paise) from notes n where n.invoice_id = i.id and n.status = 'approved' and n.kind = 'credit'), 0)
    + coalesce((select sum(amount_paise) from notes n where n.invoice_id = i.id and n.status = 'approved' and n.kind = 'debit'), 0)
    - coalesce((select sum(bank_paise + tds_paise) from receipt_allocations a where a.invoice_id = i.id and not a.reversed), 0)
    - coalesce((select sum(amount_paise) from balance_resolutions r where r.invoice_id = i.id and r.status = 'approved'), 0)
  from invoices i where i.id = inv $$;
create function settlement_unpaid(sid uuid) returns bigint language sql stable as $$
  select s.base_payable_paise + s.gst_paise - coalesce((select sum(amount_paise) from settlement_payments p where p.settlement_id = s.id), 0) from vendor_settlements s where s.id = sid $$;

do $$
declare t text;
begin
  foreach t in array array['overdue_acknowledgements','balance_resolutions','archive_opening_balances'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert on %I to td_app', t);
  end loop;
end $$;
grant update on balance_resolutions, archive_opening_balances to td_app;
grant execute on function invoice_outstanding(uuid), settlement_unpaid(uuid) to td_app;
