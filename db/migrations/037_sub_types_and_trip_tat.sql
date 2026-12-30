-- A business sub type belongs to one business type; names only need to be unique inside it. Older sub types have no type yet and match any.
alter table business_sub_types add column business_type_id uuid references business_types(id);
drop index business_sub_types_name_uq;
create unique index business_sub_types_name_uq on business_sub_types (org_id, coalesce(business_type_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name));
-- Delivery days (TAT) are keyed on the requisition; the lane value stays only as the fallback for older trips.
alter table trips add column transit_days int check (transit_days is null or transit_days between 0 and 99);
-- General Mills bills in its own GST tax-invoice layout.
alter table clients drop constraint clients_bill_format_check;
alter table clients add constraint clients_bill_format_check check (bill_format in ('standard','jsw_cement','gmi'));
alter table clients add column site_code text;
