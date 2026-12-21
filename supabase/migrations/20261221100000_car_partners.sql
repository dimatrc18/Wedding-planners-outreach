-- Dorogo Luxury Car Partner CRM Table (Mercedes E / V / S-Class direct NCC owners)
-- Isolated from wedding planners and bus partners.

create table if not exists public.car_partners (
  id text primary key,
  name text not null,
  base_city text,
  website text,
  email text,
  phone text,
  whatsapp text,
  p_iva text,
  owned_fleet_notes text,
  batch integer not null default 1,
  scheduled_day text,
  outreach_stage text not null default 'new' check (
    outreach_stage in (
      'new',
      't1_sent',
      'followup_sent',
      'replied',
      'approved_partner',
      'bounced',
      'do_not_contact',
      'not_relevant'
    )
  ),
  sent_at timestamptz,
  replied_at timestamptz,
  followup_sent_at timestamptz,
  notes text,
  email_status text default 'mx_ok',
  message_id text,
  last_reply_snippet text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_car_partners_stage_batch on public.car_partners (outreach_stage, batch);
create index if not exists idx_car_partners_email_lower on public.car_partners (lower(email));

alter table public.car_partners enable row level security;

drop policy if exists "allowed users manage car_partners" on public.car_partners;
create policy "allowed users manage car_partners" on public.car_partners
  for all to authenticated using (public.is_allowed()) with check (public.is_allowed());

grant select, insert, update, delete on public.car_partners to authenticated, service_role;

create or replace function public.touch_car_partners_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_car_partners_updated_at on public.car_partners;
create trigger trg_car_partners_updated_at
  before update on public.car_partners
  for each row execute function public.touch_car_partners_updated_at();
