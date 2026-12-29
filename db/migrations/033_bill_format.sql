-- 033 Client-specific bill formats. Null bill_format = the standard invoice.
alter table clients add column bill_format text check (bill_format in ('standard','jsw_cement'));
alter table clients add column vendor_code text;   -- the code this client knows us by ("Transporter code")
alter table clients add column bill_prefix text;   -- own bill series, e.g. JSW -> JSW/0264/26-27
alter table clients add column bill_start int check (bill_start is null or bill_start >= 1);
alter table places add column city_code text;      -- shortcut: one code per place; move to a client+place table when a second client needs its own codes
alter table invoices add column bill_format text not null default 'standard';
alter table invoice_lrs add column bill jsonb not null default '{}';  -- per-LR bill columns, editable until approval
alter table workflow_setting_revisions drop constraint if exists workflow_setting_revisions_setting_group_check;
alter table workflow_setting_revisions add constraint workflow_setting_revisions_setting_group_check
  check (setting_group in ('lr_numbering','advance_policy','pod_invoicing','p3_policy','billing','letterhead'));
