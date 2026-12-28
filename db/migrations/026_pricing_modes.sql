-- Client revenue method (contract rate or ad hoc), the ad hoc revenue typed on a requisition, and the kind of vehicles a vendor supplies.
alter table clients add column revenue_mode text default 'contract_rate' check (revenue_mode in ('contract_rate','adhoc_rate'));
alter table trips add column manual_revenue_paise bigint check (manual_revenue_paise is null or manual_revenue_paise >= 0);
alter table vendors add column supply_type text default 'both' check (supply_type in ('fixed','adhoc','both'));

create or replace function trips_immutable_after_issue() returns trigger language plpgsql as $$
begin
  if old.lr_no is not null and old.status in ('issued', 'trip_submitted') and (
       new.status not in ('issued', 'trip_submitted') or new.trip_no is distinct from old.trip_no or new.lr_no is distinct from old.lr_no or new.lr_seq is distinct from old.lr_seq
    or new.quote is distinct from old.quote or new.rate_line_id is distinct from old.rate_line_id or new.charges is distinct from old.charges
    or new.manual_vendor_cost_paise is distinct from old.manual_vendor_cost_paise or new.manual_revenue_paise is distinct from old.manual_revenue_paise or new.tonnes is distinct from old.tonnes
    or new.client_id is distinct from old.client_id or new.vehicle_id is distinct from old.vehicle_id or new.route_id is distinct from old.route_id
    or new.hard_lr_ref is distinct from old.hard_lr_ref or new.billing_vendor_id is distinct from old.billing_vendor_id or new.trip_date is distinct from old.trip_date) then
    raise exception 'Issued trip % is immutable', old.id using errcode = '23514';
  end if;
  return new;
end $$;
