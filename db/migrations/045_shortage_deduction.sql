-- The amount held back from the vendor for goods short on an LR, typed when the settlement is prepared. It is part of recoveries_paise.
alter table settlement_lrs add column shortage_paise bigint not null default 0 check (shortage_paise >= 0);
