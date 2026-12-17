-- For a database created before the "New site" button existed. Safe to run more than once.
alter table public.leads add column if not exists website_ready boolean not null default false;
