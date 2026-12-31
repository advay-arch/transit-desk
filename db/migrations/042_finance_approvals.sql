-- A step entered by someone who cannot approve it waits: nothing posts, counts or reopens until it is approved.
-- A requested return leaves the payment recorded until it is approved.
alter table advance_payments add column return_requested_by uuid;
alter table vendor_onboarding_advances add column status text not null default 'approved' check (status in ('pending','approved','rejected')),
  add column decided_by uuid;
grant update (status, decided_by) on vendor_onboarding_advances to td_app;
grant update (return_requested_by) on advance_payments to td_app;
-- A Tally export cannot be downloaded or marked imported until it is approved. Existing exports were already released.
alter table tally_exports add column approved_by uuid;
update tally_exports set approved_by = generated_by;
grant update (approved_by) on tally_exports to td_app;
