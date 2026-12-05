-- Gemby hosted-plan setup. Run once in Supabase SQL Editor as the project owner.
-- If public.profiles already exists, it must have a unique UUID id referencing auth.users(id),
-- and any other required columns must have defaults. Review existing policies and triggers.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade
);
alter table public.profiles
  add column if not exists is_vip boolean not null default false,
  add column if not exists daily_messages integer not null default 0,
  add column if not exists last_reset timestamptz not null default now();
-- Normalize pre-existing nullable columns if this project already had them.
update public.profiles set is_vip=coalesce(is_vip,false), daily_messages=coalesce(daily_messages,0), last_reset=coalesce(last_reset,now())
where is_vip is null or daily_messages is null or last_reset is null;
alter table public.profiles alter column is_vip set default false, alter column is_vip set not null,
  alter column daily_messages set default 0, alter column daily_messages set not null,
  alter column last_reset set default now(), alter column last_reset set not null;
alter table public.profiles enable row level security;

-- Guard these fields even when an existing profile policy allows self-updates.
-- Only a trusted backend/service role or SQL editor may modify the plan or delete a row.
create or replace function public.gemby_protect_hosted_plan()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'DELETE' then
      raise exception 'Hosted profiles cannot be deleted by clients';
    elsif tg_op = 'INSERT' then
      if new.id is distinct from auth.uid() then raise exception 'Invalid profile owner'; end if;
      new.is_vip := false; new.daily_messages := 0; new.last_reset := now();
    elsif new.id is distinct from old.id or new.is_vip is distinct from old.is_vip
       or new.daily_messages is distinct from old.daily_messages or new.last_reset is distinct from old.last_reset then
      raise exception 'Hosted plan fields cannot be changed by clients';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists gemby_protect_hosted_plan on public.profiles;
create trigger gemby_protect_hosted_plan before insert or update or delete on public.profiles
for each row execute function public.gemby_protect_hosted_plan();

-- A single row lock makes quota checks and increments atomic across concurrent requests.
-- This function is callable only with the server-side service-role key, never by browsers.
create or replace function public.gemby_hosted_usage(p_user_id uuid, p_consume boolean default false)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare p public.profiles%rowtype; allowed boolean;
begin
  if p_user_id is null then raise exception 'Missing user'; end if;
  insert into public.profiles(id) values(p_user_id) on conflict (id) do nothing;
  select * into strict p from public.profiles where id = p_user_id for update;
  if p.last_reset <= now() - interval '24 hours' then
    update public.profiles set daily_messages=0, last_reset=now() where id=p_user_id returning * into p;
  end if;
  allowed := p.is_vip or p.daily_messages < 10;
  if p_consume and allowed then
    update public.profiles set daily_messages=daily_messages+1 where id=p_user_id returning * into p;
  end if;
  return jsonb_build_object('is_vip',p.is_vip,'daily_messages',p.daily_messages,'last_reset',p.last_reset,'allowed',allowed);
end $$;
revoke all on function public.gemby_hosted_usage(uuid, boolean) from public, anon, authenticated;
grant execute on function public.gemby_hosted_usage(uuid, boolean) to service_role;

-- Manually enable VIP after checking payment; replace the example email in SQL Editor:
-- select public.gemby_hosted_usage(id, false) from auth.users where email = 'customer@example.com';
-- update public.profiles set is_vip = true where id = (select id from auth.users where email = 'customer@example.com');

-- Admin limits and aggregated analytics (also available separately as supabase/admin-analytics.sql).
-- Gemby admin upgrade for existing hosted-plan installations.
-- Run as a Supabase project owner after setup.sql. This never grants browser SQL privileges.
create or replace function public.gemby_hosted_usage(p_user_id uuid, p_consume boolean default false)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare p public.profiles%rowtype; allowed boolean; admin_user boolean; message_limit integer;
begin
  if p_user_id is null then raise exception 'Missing user'; end if;
  select exists(select 1 from auth.users where id=p_user_id and email_confirmed_at is not null
    and lower(email) = 'emir.erningpraja@gmail.com') into admin_user;
  message_limit := case when admin_user then 100 else 10 end;
  insert into public.profiles(id) values(p_user_id) on conflict (id) do nothing;
  select * into strict p from public.profiles where id = p_user_id for update;
  if p.last_reset <= now() - interval '24 hours' then
    update public.profiles set daily_messages=0, last_reset=now() where id=p_user_id returning * into p;
  end if;
  allowed := p.is_vip or p.daily_messages < message_limit;
  if p_consume and allowed then
    update public.profiles set daily_messages=daily_messages+1 where id=p_user_id returning * into p;
  end if;
  return jsonb_build_object('is_vip',p.is_vip,'is_admin',admin_user,'message_limit',message_limit,
    'daily_messages',p.daily_messages,'last_reset',p.last_reset,'allowed',allowed);
end $$;
revoke all on function public.gemby_hosted_usage(uuid, boolean) from public, anon, authenticated;
grant execute on function public.gemby_hosted_usage(uuid, boolean) to service_role;

-- Aggregate analytics only; no user emails, chat content or raw profiles are returned.
create or replace function public.gemby_admin_analytics(p_user_id uuid)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if not exists(select 1 from auth.users where id=p_user_id and email_confirmed_at is not null
    and lower(email) = 'emir.erningpraja@gmail.com') then
    raise exception 'Admin access required' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'total_accounts', (select count(*) from auth.users),
    'confirmed_accounts', (select count(*) from auth.users where email_confirmed_at is not null),
    'new_accounts_7d', (select count(*) from auth.users where created_at >= now() - interval '7 days'),
    'vip_accounts', (select count(*) from public.profiles where is_vip),
    'current_window_messages', (select coalesce(sum(daily_messages),0) from public.profiles where last_reset > now() - interval '24 hours'),
    'current_window_accounts', (select count(*) from public.profiles where last_reset > now() - interval '24 hours' and daily_messages > 0)
  );
end $$;
revoke all on function public.gemby_admin_analytics(uuid) from public, anon, authenticated;
grant execute on function public.gemby_admin_analytics(uuid) to service_role;
