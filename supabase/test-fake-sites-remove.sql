-- Removes the FAKE websites added by supabase/test-fake-sites.sql, with their edits and problems.
-- Only touches sites whose notes start with "FAKE TEST SITE", so your real sites are safe.
-- Run: SQL Editor -> New query -> paste -> Run.
delete from public.sites where notes like 'FAKE TEST SITE%';
