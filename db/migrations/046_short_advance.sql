-- An advance paid below the calculated amount: the difference is either a discount (the vendor gives it up) or stays to be paid with the vendor's F&F.
alter table advance_payments add column short_paise bigint not null default 0 check (short_paise >= 0);
alter table advance_payments add column short_treatment text check (short_treatment in ('discount','later'));
alter table payment_allocations add column discount_paise bigint not null default 0 check (discount_paise >= 0);
alter table settlement_lrs add column advance_discount_paise bigint not null default 0 check (advance_discount_paise >= 0);
