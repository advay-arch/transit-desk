-- Each vendor and client can carry its own new-trip hold limit (ex-GST revenue awaiting POD); empty keeps the standard one.
alter table vendors add column hold_limit_paise bigint check (hold_limit_paise >= 0);
alter table clients add column hold_limit_paise bigint check (hold_limit_paise >= 0);
