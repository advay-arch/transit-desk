-- A place now says which district it is in, whether it is a city, a district or a taluka, and (for a client's own taluka) which client it belongs to.
alter table places add column district text;
alter table places add column kind text not null default 'city' check (kind in ('city','district','taluka'));
alter table places add column client_id uuid references clients(id);
