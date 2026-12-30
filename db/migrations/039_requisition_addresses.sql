-- The hard-copy LR reference is optional, and each rate row can carry the pickup and delivery addresses a requisition picks from.
alter table trips alter column hard_lr_ref drop not null;
alter table rate_lines add column origin_address text, add column destination_address text;
