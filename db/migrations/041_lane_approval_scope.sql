-- A route made from a screen carried no approval region or city, so a region- or city-scoped Operations Manager never matched it.
-- Both now come from where the load starts (state = region, city = dispatch location). A value typed on the route is kept.
create or replace function route_approval_scope() returns trigger language plpgsql as $$
begin
  if new.approval_region is null or new.approval_location is null then
    select coalesce(new.approval_region, p.state), coalesce(new.approval_location, case when p.kind = 'city' then p.name else coalesce(p.district, p.name) end)
      into new.approval_region, new.approval_location from places p where p.id = new.origin_place_id;
  end if;
  return new;
end $$;
create trigger routes_approval_scope before insert or update on routes for each row execute function route_approval_scope();
update routes set origin_place_id = origin_place_id where approval_region is null or approval_location is null;

-- Two-step approval: reviews already waiting move to the step they belong to.
update trips set review_level = 'operations_head', review_manager_id = null where status = 'trip_submitted' and review_level = 'manager';
update trips t set review_level = 'manager' where t.status = 'requisition_submitted' and t.review_level = 'operations_head'
  and not exists (select 1 from trip_events e where e.trip_id = t.id and e.kind = 'review_escalated');
