-- Phase 4C closeout: HDFC batch maker/checker with a frozen snapshot, advance-sheet lines with per-LR detail, and per-voucher Tally outcomes.

-- ---- bank batches: prepared -> approved (a different Finance user) -> released (file written, downloadable) ----
alter table bank_batches drop constraint bank_batches_status_check;
alter table bank_batches rename column generated_by to prepared_by;
alter table bank_batches rename column generated_at to prepared_at;
alter table bank_batches alter column status set default 'prepared';
update bank_batches set status = 'released' where status = 'generated';
alter table bank_batches add constraint bank_batches_status_check check (status in ('prepared','approved','released','cancelled'));
alter table bank_batches alter column file_name drop not null, alter column file_path drop not null, alter column file_sha256 drop not null;
alter table bank_batches add column frozen_hash text, add column approved_by uuid, add column approved_at timestamptz, add column released_by uuid, add column released_at timestamptz;
alter table bank_batches add constraint bank_batches_maker_checker check (approved_by is null or approved_by <> prepared_by);

alter table bank_batch_lines drop constraint bank_batch_lines_leg_check;
alter table bank_batch_lines add constraint bank_batch_lines_leg_check check (leg in ('base','gst','advance'));
alter table bank_batch_lines alter column settlement_id drop not null;
alter table bank_batch_lines add column advance_batch_id uuid references advance_batches(id),
  add column account_holder text, add column account_number_enc text, add column snapshot_hash text,
  add column diesel_paise bigint not null default 0;   -- shown for information only; never part of the bank total
alter table bank_batch_lines add constraint bank_batch_lines_source check ((leg = 'advance') = (advance_batch_id is not null) and (leg = 'advance') = (settlement_id is null));
create unique index bank_batch_lines_adv_live_uq on bank_batch_lines (advance_batch_id, beneficiary_id) where active and advance_batch_id is not null;

-- LR detail kept even where the bank pays one grouped amount
create table bank_batch_line_lrs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  line_id uuid not null references bank_batch_lines(id),
  trip_id uuid not null references trips(id),
  lr_no text,
  advance_id uuid,
  amount_paise bigint not null check (amount_paise >= 0)   -- advance: the bank part for this LR. settlement: the LR's gross vendor cost, a reference only (the net payable is per settlement)
);
alter table bank_batch_line_lrs enable row level security;
create policy org_isolation on bank_batch_line_lrs using (org_id = app_org()) with check (org_id = app_org());
grant select, insert on bank_batch_line_lrs to td_app;

-- ---- Tally: each voucher is exported, accepted or rejected ----
alter table tally_export_entries add column outcome text not null default 'exported' check (outcome in ('exported','accepted','rejected')),
  add column tally_ref text, add column reject_reason text, add column outcome_at timestamptz, add column outcome_by uuid;
alter table tally_export_entries add constraint tally_outcome_fields check ((outcome = 'accepted') = (tally_ref is not null) and (outcome <> 'rejected' or reject_reason is not null));
create unique index tally_accepted_ref_uq on tally_export_entries (org_id, tally_ref) where tally_ref is not null;
alter table tally_exports add column import_company text, add column import_evidence_ref text, add column import_recorded_at timestamptz, add column import_recorded_by uuid;
