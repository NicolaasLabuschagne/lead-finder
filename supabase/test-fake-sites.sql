-- FAKE websites for trying out Nerve: 12 sites in 3 categories, 5 of them broken in different ways.
-- Run: SQL Editor -> New query -> paste -> Run. Running it again adds nothing twice.
-- Take them all out again with supabase/test-fake-sites-remove.sql.
--
-- The errors only show as codes (500, 404...) once the check-sites function is set up: from the browser, Nerve can
-- only tell whether a site answers at all, so there only the made-up address shows as failing.
do $$
declare
  me uuid := (select user_id from public.leads group by user_id order by count(*) desc limit 1); -- whoever owns the leads
  s record;
  sid bigint;
begin
  if me is null then
    raise exception 'No leads found, so it is not clear whose sites these are. Import a leads CSV first.';
  end if;

  for s in select * from (values
    -- name,                    category,        address
    ('Fake Sunrise Bakery',     'Test bakeries', 'https://example.com'),
    ('Fake Golden Crust',       'Test bakeries', 'https://example.org'),
    ('Fake Rolling Pin',        'Test bakeries', 'https://httpbin.org/status/500'),   -- server error
    ('Fake Sugar & Salt',       'Test bakeries', 'https://example.net'),
    ('Fake Morning Loaf',       'Test bakeries', 'https://httpbin.org/status/404'),   -- page not found
    ('Fake Pipe Pros',          'Test plumbers', 'https://www.iana.org'),
    ('Fake Drain Kings',        'Test plumbers', 'https://httpbin.org/status/503'),   -- down for maintenance
    ('Fake Leak Busters',       'Test plumbers', 'https://httpbin.org/status/200'),
    ('Fake Flow Masters',       'Test plumbers', 'https://fake-flow-masters.invalid'), -- the address doesn't exist (DNS)
    ('Fake Shear Magic',        'Test salons',   'https://example.com/salon'),
    ('Fake Curl Up & Dye',      'Test salons',   'https://httpbin.org/status/403'),   -- forbidden
    ('Fake Fade Factory',       'Test salons',   'https://example.org/fade')
  ) as v(name, category, url)
  loop
    if exists (select 1 from public.sites where user_id = me and name = s.name and notes like 'FAKE TEST SITE%') then
      continue;
    end if;
    insert into public.sites (user_id, name, url, category, notes)
      values (me, s.name, s.url, s.category, 'FAKE TEST SITE: added by supabase/test-fake-sites.sql')
      returning id into sid;

    -- a few edits and problems, so the lists aren't empty
    if s.name = 'Fake Sunrise Bakery' then
      insert into public.site_items (user_id, site_id, kind, title, due) values
        (me, sid, 'edit', 'Swap the hero photo for the new storefront', current_date + 3),
        (me, sid, 'edit', 'Add the holiday opening hours', current_date - 2); -- overdue
    elsif s.name = 'Fake Pipe Pros' then
      insert into public.site_items (user_id, site_id, kind, title) values
        (me, sid, 'problem', 'Contact form sends to the old email address');
    elsif s.name = 'Fake Shear Magic' then
      insert into public.site_items (user_id, site_id, kind, title, status) values
        (me, sid, 'edit', 'Price list for 2027', 'doing');
    end if;
  end loop;
end $$;
