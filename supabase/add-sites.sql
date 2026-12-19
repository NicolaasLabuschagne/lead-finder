-- Websites: the client sites you look after, and the edits and problems on each.
-- Run once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to run again: it only adds what's missing.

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
