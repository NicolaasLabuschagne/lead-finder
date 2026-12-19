-- Where the check-sites function writes what each site answered.
-- Run once: SQL Editor -> New query -> paste -> Run. Safe to run again.
alter table public.sites
  add column if not exists check_status  integer,      -- HTTP status code, e.g. 200, 404, 500; empty if there was no answer
  add column if not exists check_ok      boolean,      -- true for 200-399
  add column if not exists check_ms      integer,      -- how long it took to answer
  add column if not exists check_error   text,         -- why it failed, in plain words
  add column if not exists checked_at    timestamptz,
  add column if not exists failing_since timestamptz;  -- when it started failing, kept until it recovers
