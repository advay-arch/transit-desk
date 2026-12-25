-- Email one-time-code sign-in. The code is stored only as a hash of "employee:code"; wrong guesses are counted and a code dies after 5.
alter table auth_tokens add column attempts int not null default 0;

create function auth_issue_otp(p_employee uuid, p_hash text, p_ttl_minutes int)
returns boolean language plpgsql security definer set search_path = public as $$
declare o uuid;
begin
  select org_id into o from employees where id = p_employee;
  if o is null then raise exception 'unknown employee'; end if;
  -- at most 5 codes per employee in 15 minutes: stops mail flooding and endless fresh guesses
  if (select count(*) from auth_tokens where employee_id = p_employee and purpose = 'signin' and created_at > now() - interval '15 minutes') >= 5 then return false; end if;
  update auth_tokens set used_at = now() where employee_id = p_employee and purpose = 'signin' and used_at is null;
  insert into auth_tokens (org_id, employee_id, token_hash, purpose, expires_at)
  values (o, p_employee, p_hash, 'signin', now() + make_interval(mins => p_ttl_minutes));
  insert into outbox_emails (org_id, to_email, template, payload)
  select o, e.work_email, 'auth_signin_code', jsonb_build_object('employee_id', e.id) from employees e where e.id = p_employee;
  return true;
end $$;

-- True only when the newest live code matches. A wrong guess adds an attempt; the fifth burns the code.
create function auth_verify_otp(p_employee uuid, p_hash text)
returns boolean language plpgsql security definer set search_path = public as $$
declare t auth_tokens%rowtype;
begin
  select * into t from auth_tokens where employee_id = p_employee and purpose = 'signin' and used_at is null and expires_at > now()
   order by created_at desc limit 1 for update;
  if not found then return false; end if;
  if t.token_hash = p_hash then update auth_tokens set used_at = now() where id = t.id; return true; end if;
  update auth_tokens set attempts = attempts + 1, used_at = case when attempts + 1 >= 5 then now() else null end where id = t.id;
  return false;
end $$;

revoke all on function auth_issue_otp(uuid,text,int), auth_verify_otp(uuid,text) from public;
grant execute on function auth_issue_otp(uuid,text,int), auth_verify_otp(uuid,text) to td_app;
