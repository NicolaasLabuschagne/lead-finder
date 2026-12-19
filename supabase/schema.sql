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

-- Websites: the client sites you look after, and the edits and problems on each.

create table if not exists public.sites (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null,
  url         text,
  lead_id     bigint references public.leads (id) on delete set null, -- the lead it came from, if any
  notes       text,
  created_at  timestamptz not null default now()
);

create table if not exists public.site_items (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  site_id     bigint not null references public.sites (id) on delete cascade,
  kind        text not null check (kind in ('edit', 'problem')),
  title       text not null,
  notes       text,
  status      text not null default 'open' check (status in ('open', 'doing', 'done')),
  due         date,
  created_at  timestamptz not null default now(),
  done_at     timestamptz
);
create index if not exists site_items_site_id on public.site_items (site_id);

-- Signed-in users only touch their own rows, and can only attach them to their own site or lead.
alter table public.sites enable row level security;
alter table public.site_items enable row level security;

drop policy if exists "own sites" on public.sites;
create policy "own sites" on public.sites
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id
    and (lead_id is null or exists (select 1 from public.leads l where l.id = lead_id and l.user_id = (select auth.uid()))));

drop policy if exists "own site items" on public.site_items;
create policy "own site items" on public.site_items
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id
    and exists (select 1 from public.sites s where s.id = site_id and s.user_id = (select auth.uid())));

revoke all on public.sites, public.site_items from anon;
grant select, insert, update, delete on public.sites, public.site_items to authenticated;
