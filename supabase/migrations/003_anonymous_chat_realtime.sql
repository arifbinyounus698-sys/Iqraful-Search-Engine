-- =====================================================================
-- IQRAFUL — ANONYMOUS GLOBAL CHAT REALTIME UPGRADE
-- Migration: 003_anonymous_chat_realtime.sql (Additive, Non-Destructive)
-- Run this ONLY if 002_anonymous_chat.sql (earlier version) was already
-- executed. Fresh installs only need 001 + 002.
-- =====================================================================

create extension if not exists "pgcrypto";

alter table public.anon_chat_sessions
  add column if not exists inbox_channel text not null default ('iq-inbox-' || replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));

alter table public.anon_chat_rooms
  add column if not exists channel_secret text not null default (replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));

drop function if exists public.match_anonymous_chat_session(uuid, text);

create or replace function public.match_anonymous_chat_session(
  p_session_id uuid,
  p_preferred_lang text default 'any'
)
returns table (
  matched boolean,
  room_id uuid,
  channel_secret text,
  partner_session_id uuid,
  partner_alias text,
  partner_country_code text,
  partner_country_label text,
  partner_language text,
  partner_inbox_channel text
)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_self public.anon_chat_sessions%rowtype;
  v_partner public.anon_chat_sessions%rowtype;
  v_room public.anon_chat_rooms%rowtype;
  v_new_room_id uuid;
  v_new_secret text;
  v_lang text;
begin
  v_lang := coalesce(nullif(p_preferred_lang, ''), 'any');
  if v_lang not in ('any', 'en', 'bn', 'ar', 'hi', 'ur') then
    v_lang := 'any';
  end if;

  select * into v_self
  from public.anon_chat_sessions
  where id = p_session_id
  for update;

  if not found then
    return query select false, null::uuid, null::text, null::uuid, null::text, null::text, null::text, null::text, null::text;
    return;
  end if;

  if v_self.status = 'matched' and v_self.current_room_id is not null then
    select r.* into v_room
    from public.anon_chat_rooms r
    where r.id = v_self.current_room_id and r.status = 'active';

    if found then
      select s.* into v_partner
      from public.anon_chat_sessions s
      where s.id = case when v_room.session_a = p_session_id then v_room.session_b else v_room.session_a end;

      if found then
        update public.anon_chat_sessions
        set last_heartbeat = now(), expires_at = now() + interval '2 hours'
        where id = p_session_id;

        return query select
          true,
          v_room.id,
          v_room.channel_secret,
          v_partner.id,
          v_partner.alias,
          v_partner.country_code,
          v_partner.country_label,
          v_partner.preferred_language,
          v_partner.inbox_channel;
        return;
      end if;
    end if;

    update public.anon_chat_sessions
    set current_room_id = null, status = 'idle'
    where id = p_session_id;
  end if;

  update public.anon_chat_sessions
  set status = 'waiting',
      current_room_id = null,
      preferred_language = v_lang,
      queued_at = coalesce(queued_at, now()),
      last_heartbeat = now(),
      expires_at = now() + interval '2 hours'
  where id = p_session_id;

  select * into v_partner
  from public.anon_chat_sessions cand
  where cand.id <> p_session_id
    and cand.status = 'waiting'
    and cand.current_room_id is null
    and cand.last_heartbeat > now() - interval '45 seconds'
    and cand.client_hash <> v_self.client_hash
    and not exists (
      select 1 from public.anon_chat_blocks b
      where b.expires_at > now()
        and (
          (b.blocker_hash = v_self.client_hash and b.blocked_hash = cand.client_hash)
          or (b.blocker_hash = cand.client_hash and b.blocked_hash = v_self.client_hash)
        )
    )
    and (
      v_lang = 'any'
      or cand.preferred_language = 'any'
      or cand.preferred_language = v_lang
    )
  order by
    case when v_lang <> 'any' and cand.preferred_language = v_lang then 0 else 1 end,
    cand.queued_at asc nulls last
  limit 1
  for update skip locked;

  if not found then
    return query select false, null::uuid, null::text, null::uuid, null::text, null::text, null::text, null::text, null::text;
    return;
  end if;

  v_new_secret := replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16);
  insert into public.anon_chat_rooms (session_a, session_b, channel_secret, status, expires_at)
  values (v_self.id, v_partner.id, v_new_secret, 'active', now() + interval '2 hours')
  returning id into v_new_room_id;

  update public.anon_chat_sessions
  set status = 'matched',
      current_room_id = v_new_room_id,
      queued_at = null,
      last_heartbeat = now()
  where id in (v_self.id, v_partner.id);

  return query select
    true,
    v_new_room_id,
    v_new_secret,
    v_partner.id,
    v_partner.alias,
    v_partner.country_code,
    v_partner.country_label,
    v_partner.preferred_language,
    v_partner.inbox_channel;
end;
$$;

revoke execute on function public.match_anonymous_chat_session(uuid, text) from public, anon, authenticated;
grant execute on function public.match_anonymous_chat_session(uuid, text) to service_role;
