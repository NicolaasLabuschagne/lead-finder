-- Website categories, and a "New site link" on each lead.
-- Run once: SQL Editor -> New query -> paste -> Run. Safe to run again.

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
