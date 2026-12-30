-- A cancelled scheduled access change is a marker row at the same time. Its own column, so typed reason text is never read as one.
alter table employee_access_revisions add column cancellation boolean not null default false;
