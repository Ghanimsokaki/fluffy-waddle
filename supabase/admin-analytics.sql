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
