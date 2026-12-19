-- Runs the check-sites function every 5 minutes, whether or not Nerve is open.
-- Before running: deploy the function and give it a CHECK_SECRET (see README), then
-- replace PASTE-THE-SAME-SECRET-HERE below with that exact secret.
-- Run once: SQL Editor -> New query -> paste -> Run. Running it again updates the schedule.

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- The secret is kept in Supabase Vault, not in the job itself.
select vault.create_secret('PASTE-THE-SAME-SECRET-HERE', 'check_sites_secret')
where not exists (select 1 from vault.secrets where name = 'check_sites_secret');

select cron.schedule(
  'check-sites',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://fanicrxkmukvarwclpet.supabase.co/functions/v1/check-sites',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'check_sites_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);

-- To see the last runs:    select * from cron.job_run_details order by start_time desc limit 5;
-- To change the secret:    select vault.update_secret((select id from vault.secrets where name = 'check_sites_secret'), 'NEW-SECRET');
-- To stop the checks:      select cron.unschedule('check-sites');
