-- Owner decisions (2026-12-21): rate lines are keyed by Invoicing and approved by Finance/Administrator;
-- CSV uploads by Invoicing are approved by Finance before they are applied.
alter table rate_lines
  add column approval_status text not null default 'pending' check (approval_status in ('pending','approved','rejected')),
  add column approved_by uuid, add column approved_at timestamptz, add column approval_note text;
alter table import_batches
  add column requires_approval boolean not null default false,
  add column approved_by uuid, add column approved_at timestamptz;
