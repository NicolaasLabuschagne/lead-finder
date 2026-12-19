-- Adds three client sites from the mainstreet repo to the Websites card in Nerve, each with the
-- questions its client.json says to check with the owner (as edits to do).
-- Run once: SQL Editor -> New query -> paste -> Run. Running it again adds nothing twice.
-- The two sample clients (Doña Chelo, Fenwick & Daughters) are made up, so they're left out.
do $$
declare
  me uuid := (select user_id from public.leads group by user_id order by count(*) desc limit 1); -- whoever owns the leads
  s record;
  sid bigint;
  ask text;
begin
  if me is null then
    raise exception 'No leads found, so it is not clear whose sites these are. Import a leads CSV first.';
  end if;

  for s in select * from (values
    ('Auto Body 911', '9194000911',
     'Mainstreet demo: clients/auto-body-911, at /demo/auto-body-911. Not live yet: add its web address once it is online.' || chr(10) ||
     'Their old site, autobody911.com, is offline.',
     array['Ask the owner: is there a lifetime guarantee on repairs?',
           'Ask the owner: do they offer towing?',
           'Ask the owner: Friday closing time (the demo says 5 PM)',
           'Ask the owner: holiday hours']),
    ('Cary Collision Center', '9193876837',
     'Mainstreet demo: clients/cary-collision-center, at /demo/cary-collision-center. Not live yet: add its web address once it is online.' || chr(10) ||
     'They already have a site, carycollisionnc.com (GoDaddy builder), so this is a replacement pitch.',
     array['Ask the owner: free estimates (listed on Carwise)',
           'Ask the owner: lifetime warranty (listed on Carwise)',
           'Ask the owner: frame straightening (listed on Yellow Pages)',
           'Ask the owner: 43 years in business (listed on Yellow Pages)',
           'Ask the owner: insurance help (listed on Carwise)']),
    ('Mission Valley Service Station', '9198325383',
     'Mainstreet demo: clients/mission-valley-service-station, at /demo/mission-valley-service-station. Not live yet: add its web address once it is online.' || chr(10) ||
     'Older listings call them "Mission Valley 66".',
     array['Ask the owner: confirm the service list',
           'Ask the owner: Saturday hours',
           'Ask the owner: holiday hours',
           'Ask the owner: their real colours (red and pale blue are a guess, not from a logo)'])
  ) as v(name, phone, notes, asks) loop
    continue when exists (select 1 from public.sites where user_id = me and name = s.name);

    insert into public.sites (user_id, name, notes, lead_id)
    values (me, s.name, s.notes,
      (select id from public.leads l  -- link the lead it came from, matched by name or phone
        where l.user_id = me and (l.name = s.name or regexp_replace(coalesce(l.phone, ''), '\D', '', 'g') = s.phone)
        order by id limit 1))
    returning id into sid;

    foreach ask in array s.asks loop
      insert into public.site_items (user_id, site_id, kind, title) values (me, sid, 'edit', ask);
    end loop;
  end loop;
end $$;

-- What was added:
select s.name, l.name as from_lead, count(i.id) as edits
from public.sites s
left join public.leads l on l.id = s.lead_id
left join public.site_items i on i.site_id = s.id
group by s.id, s.name, l.name
order by s.id;
