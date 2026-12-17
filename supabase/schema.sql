-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.

create table public.leads (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  lead_key       text not null,           -- Google listing id; stops re-imports creating duplicates
  status         text,
  score          integer,
  name           text not null,
  category       text,
  phone          text,
  address        text,
  website        text,
  copyright_year text,                    -- text because the finder can write "dynamic"
  issues         text,
  rating         numeric(2,1),
  reviews        integer,
  maps_url       text,
  query          text,
  -- call tracking, edited on the site
  outcome        text,
  follow_up      date,
  last_called    date,
  notes          text,
  website_ready  boolean not null default false, -- is the site being built for them ready?
  created_at     timestamptz not null default now(),
  unique (user_id, lead_key)
);

-- Signed-in users can only touch their own rows; anonymous visitors get nothing.
alter table public.leads enable row level security;

create policy "own leads" on public.leads
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

revoke all on public.leads from anon;
grant select, insert, update, delete on public.leads to authenticated;
