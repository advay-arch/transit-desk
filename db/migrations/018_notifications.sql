-- In-app inbox plus a delivery queue for the three operational emails (LR issued, payment recorded with UTR, final settlement).
-- (org_id, event_key, recipient) is unique, so retries and replays of an action can never create a second notice or email.
create table notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  recipient_id uuid not null references employees(id),
  event_key text not null,
  kind text not null check (kind in ('trip_created','payment_recorded','final_settlement')),
  title text not null, body text not null, link text,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (org_id, event_key, recipient_id)
);
create index notifications_inbox_idx on notifications (recipient_id, created_at desc);

create table email_queue (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organisations(id),
  event_key text not null, kind text not null,
  to_email text not null, subject text not null, body text not null, link text,
  status text not null default 'queued' check (status in ('queued','sent','captured','failed')),
  attempts int not null default 0, last_error text,
  created_at timestamptz not null default now(), sent_at timestamptz,
  unique (org_id, event_key, to_email)
);

alter table notifications enable row level security; alter table email_queue enable row level security;
create policy org_isolation on notifications using (org_id = app_org()) with check (org_id = app_org());
create policy org_isolation on email_queue using (org_id = app_org()) with check (org_id = app_org());
grant select, insert on notifications to td_app; grant update (read_at) on notifications to td_app;
grant select, insert, update on email_queue to td_app;
