-- Phase 4C: synthetic HDFC payment batch files and Tally voucher exports. Generating a file records NO payment; payments are still recorded
-- one by one with their UTR (settlement_payments). Files are labelled synthetic until Finance supplies the real templates and ledger mapping.

create table bank_batches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  batch_no text not null,
  template_label text not null,
  status text not null default 'generated' check (status in ('generated','cancelled')),
  line_count int not null check (line_count > 0),
  total_paise bigint not null check (total_paise > 0),
  file_name text not null, file_path text not null, file_sha256 text not null,
  generated_by uuid not null, generated_at timestamptz not null default now(),
  cancelled_by uuid, cancelled_at timestamptz, cancel_reason text,
  unique (org_id, batch_no)
);
create table bank_batch_lines (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  batch_id uuid not null references bank_batches(id),
  settlement_id uuid not null references vendor_settlements(id),
  leg text not null check (leg in ('base','gst')),
  beneficiary_id uuid not null references vendors(id),
  amount_paise bigint not null check (amount_paise > 0),
  account_last4 text not null, ifsc text not null, narration text not null, bank_ref text not null,
  active boolean not null default true
);
-- a payable line can sit in one live batch at a time
create unique index bank_batch_lines_live_uq on bank_batch_lines (settlement_id, leg) where active;

create table tally_exports (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  export_no text not null,
  mapping_label text not null,
  period_from date not null, period_to date not null,
  status text not null default 'generated' check (status in ('generated','cancelled')),
  voucher_count int not null check (voucher_count > 0),
  total_paise bigint not null,
  file_name text not null, file_path text not null, file_sha256 text not null,
  generated_by uuid not null, generated_at timestamptz not null default now(),
  cancelled_by uuid, cancelled_at timestamptz, cancel_reason text,
  unique (org_id, export_no)
);
create table tally_export_entries (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  export_id uuid not null references tally_exports(id),
  ledger_entry_id uuid not null references ledger_entries(id),
  voucher_no text not null, voucher_type text not null,
  debit_ledger text not null, credit_ledger text not null,
  amount_paise bigint not null check (amount_paise > 0),
  active boolean not null default true
);
-- a ledger entry can be exported once; cancelling an export frees its entries
create unique index tally_export_entries_live_uq on tally_export_entries (ledger_entry_id) where active;

do $$
declare t text;
begin
  foreach t in array array['bank_batches','bank_batch_lines','tally_exports','tally_export_entries'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy org_isolation on %I using (org_id = app_org()) with check (org_id = app_org())', t);
    execute format('grant select, insert, update on %I to td_app', t);
  end loop;
end $$;
