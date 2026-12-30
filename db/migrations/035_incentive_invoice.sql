-- 035 A client incentive is billed on its own invoice: one live invoice per client per month.
alter table invoices add column incentive_month text check (incentive_month ~ '^\d{4}-\d{2}$');
alter table invoices add column incentive jsonb;
create unique index invoices_incentive_uq on invoices (org_id, client_id, incentive_month) where incentive_month is not null and status <> 'rejected';
