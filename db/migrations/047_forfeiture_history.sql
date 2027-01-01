-- A corrected delivery date can change or undo a 45-day vendor forfeiture. The table stays insert-only for the app: each correction adds a fact,
-- and only the fact whose dates match the current delivery and POD counts (src/lib/delivery.ts LIVE_FORFEITURE).
drop index vendor_forfeitures_trip_uq;
create unique index vendor_forfeitures_fact_uq on vendor_forfeitures (trip_id, delivery_date, qualifying_date);
