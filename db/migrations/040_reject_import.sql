-- An upload waiting for approval can now be turned down, so it leaves the approver's queue. Nothing from it is ever written.
alter table import_batches drop constraint import_batches_status_check;
alter table import_batches add constraint import_batches_status_check check (status in ('previewed', 'committed', 'rejected'));
alter table import_batches add column reject_reason text;
