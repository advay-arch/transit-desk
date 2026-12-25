-- Signing out ends THIS session only. (Deactivating a person or resetting access still ends all of theirs via auth_revoke_sessions.)
create function auth_revoke_session(p_session uuid)
returns void language sql security definer set search_path = public as $$
  update sessions set revoked_at = now() where id = p_session and revoked_at is null
$$;
revoke all on function auth_revoke_session(uuid) from public;
grant execute on function auth_revoke_session(uuid) to td_app;
