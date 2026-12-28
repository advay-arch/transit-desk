-- Routes no longer have a screen: a rate row names its origin and destination, and the lane record behind it is kept automatically.
alter table rate_lines add column origin_place_id uuid references places(id);
alter table rate_lines add column destination_place_id uuid references places(id);
alter table rate_lines add column transit_days int check (transit_days is null or transit_days >= 0);
alter table rate_lines add column pod_days int check (pod_days is null or pod_days >= 0);
alter table rate_lines add column distance_km numeric(10,2) check (distance_km is null or distance_km >= 0);
alter table rate_lines add column default_consignee text;
alter table rate_lines add column approval_region text;
alter table rate_lines add column approval_location text;
alter table rate_lines add constraint rate_lines_lane_pair check ((origin_place_id is null) = (destination_place_id is null));
update rate_lines r set origin_place_id = x.origin_place_id, destination_place_id = x.destination_place_id, transit_days = x.transit_days, pod_days = x.pod_days, distance_km = x.distance_km, default_consignee = x.default_consignee, approval_region = x.approval_region, approval_location = x.approval_location
  from routes x where x.id = r.route_id;
