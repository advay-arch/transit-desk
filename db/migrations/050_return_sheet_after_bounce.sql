-- A sheet whose payment bounced could not be returned: the old payment's allocation held on to the sheet row.
-- The allocation keeps its payment, advance and amount; only the link to the removed row is cleared.
alter table payment_allocations alter column batch_row_id drop not null;
alter table payment_allocations drop constraint payment_allocations_batch_row_id_fkey;
alter table payment_allocations add constraint payment_allocations_batch_row_id_fkey foreign key (batch_row_id) references advance_batch_rows(id) on delete set null;
