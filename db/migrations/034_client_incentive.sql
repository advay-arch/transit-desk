-- 034 Client incentive: a fixed amount a month, or an amount per tonne on the month's deliveries.
alter table clients add column incentive_basis text check (incentive_basis in ('fixed','tonnage'));
alter table clients add column incentive_amount_paise bigint check (incentive_amount_paise is null or incentive_amount_paise >= 0);
alter table clients add column incentive_min_tonnes numeric(12,3) check (incentive_min_tonnes is null or incentive_min_tonnes >= 0);
