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
  category    text,                       -- e.g. "Auto repair": groups sites on the Health sphere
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

-- Results from the check-sites function (same as add-site-checks.sql)
alter table public.sites
  add column if not exists check_status  integer,
  add column if not exists check_ok      boolean,
  add column if not exists check_ms      integer,
  add column if not exists check_error   text,
  add column if not exists checked_at    timestamptz,
  add column if not exists failing_since timestamptz;

-- Website categories and new-site links (same as add-categories-and-links.sql)
-- e.g. "Auto repair": Nerve groups sites by category on the Health sphere
alter table public.sites add column if not exists category text;

-- The address of the site you built for a lead, pasted on the Leads board
alter table public.leads add column if not exists new_site_url text;

-- Pasting a link on a lead adds that lead's site to Websites, with the lead's name and category.
-- If the lead already has a site, its address follows the link, unless you have since changed it in Nerve.
-- Runs as the person saving the lead, so the usual row rules apply.
create or replace function public.lead_site_link() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.new_site_url is null or new.new_site_url !~* '^https?://' then return new; end if;
  if exists (select 1 from sites where lead_id = new.id) then
    update sites set url = new.new_site_url
      where lead_id = new.id
        and url is distinct from new.new_site_url
        and (url is null or (tg_op = 'UPDATE' and url = old.new_site_url));
  else
    insert into sites (user_id, name, url, lead_id, category)
      values (new.user_id, new.name, new.new_site_url, new.id, new.category);
  end if;
  return new;
end $$;

drop trigger if exists lead_site_link on public.leads;
create trigger lead_site_link after insert or update of new_site_url on public.leads
  for each row execute function public.lead_site_link();
