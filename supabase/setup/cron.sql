-- One-time setup of the scheduler. Run in the Supabase SQL editor (Dashboard -> SQL).
-- 1. Replace PASTE_CRON_SECRET with the value of the OUTREACH_CRON_SECRET function secret.
-- 2. Run the whole file:
--    - outreach-dispatch (every 15m): sync inbox -> send wedding planners -> send bus partners -> hourly tick drafts
--    - outreach-research-gate (every 15m, 0 egress when idle): only wakes outreach-research when researching rows exist
create extension if not exists pg_cron;
create extension if not exists pg_net;

select vault.create_secret('PASTE_CRON_SECRET', 'outreach_cron_secret', 'Shared secret for the outreach-cron edge function');

-- Primary dispatch: every 15 minutes for outbound email delivery & progression
select cron.schedule(
  'outreach-dispatch',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := 'https://etxmkshezamqzzsjjrfe.supabase.co/functions/v1/outreach-cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'outreach_cron_secret')
    ),
    body := '{"job":"dispatch"}'::jsonb,
    timeout_milliseconds := 55000
  );
  $$
);

-- Event-gated lead research: checks locally in Postgres (0 bytes egress when asleep)
select cron.schedule(
  'outreach-research-gate',
  '*/15 * * * *',
  $$
  do $body$
  begin
    if exists (
      select 1 from public.prospects
      where status = 'researching'
        and (email is null or email = '' or personalization_hook is null or personalization_hook = '')
    ) then
      perform net.http_post(
        url := 'https://etxmkshezamqzzsjjrfe.supabase.co/functions/v1/outreach-cron',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'outreach_cron_secret')
        ),
        body := '{"job":"research"}'::jsonb,
        timeout_milliseconds := 55000
      );
    end if;
  end $body$;
  $$
);

-- To stop them:
-- select cron.unschedule('outreach-dispatch');
-- select cron.unschedule('outreach-research-gate');
-- To check: select * from cron.job_run_details order by start_time desc limit 10;
