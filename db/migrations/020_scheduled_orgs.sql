-- Lists organisation IDs for the scheduled reminder runner without needing owner credentials in the app runtime.
create function scheduled_org_ids() returns table (id uuid) language sql security definer set search_path = public as $$
  select id from organisations order by id
$$;
grant execute on function scheduled_org_ids() to td_app;
