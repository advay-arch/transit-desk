-- The same place name may exist in two states (Aurangabad in Maharashtra and Bihar, Bilaspur in Chhattisgarh and Himachal). Unique per state instead of across all states.
drop index places_name_uq;
create unique index places_name_uq on places (org_id, lower(name), lower(state));
