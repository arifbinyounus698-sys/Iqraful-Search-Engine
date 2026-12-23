-- =====================================================================
-- IQRAFUL — ANONYMOUS GLOBAL CHAT SYSTEM
-- Supabase PostgreSQL Ephemeral Schema, Atomic Matching & RLS Policies
-- Migration: 002_anonymous_chat.sql (Idempotent & Non-Destructive)
-- Developer: Arif Bin Younus
-- =====================================================================
-- Privacy & Hosting design:
--   * Compatible with Vercel Serverless + Supabase Realtime Broadcast/Presence.
--   * Does NOT modify or delete any existing user/search/profile tables.
--   * No account, email, phone number, username, or raw IP address stored.
--   * Only daily-rotated salted hashes are stored temporarily for abuse
--     prevention and blocking.
--   * Each session receives an unguessable 192-bit inbox channel topic.
--   * Each matched room receives an unguessable 192-bit channel secret.
--   * Chat messages are purged immediately when a room ends and swept by TTL.
--   * Strict RLS denies direct anonymous/browser table reads and writes.
--     All mutations go through Iqraful's verified serverless API endpoints.
-- =====================================================================

create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- 1. TEMPORARY ANONYMOUS CHAT SESSIONS
-- ---------------------------------------------------------------------
create table if not exists public.anon_chat_sessions (
  id uuid primary key default gen_random_uuid(),
  client_hash text not null,
  alias text not null check (char_length(alias) between 2 and 60),
  country_code text check (country_code is null or char_length(country_code) = 2),
  country_label text not null default 'Global' check (char_length(country_label) between 2 and 80),
  preferred_language text not null default 'any' check (preferred_language in ('any', 'en', 'bn', 'ar', 'hi', 'ur')),
  status text not null default 'idle' check (status in ('idle', 'waiting', 'matched', 'ended')),
  current_room_id uuid,
  inbox_channel text not null default ('iq-inbox-' || replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
  queued_at timestamptz,
  last_heartbeat timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '2 hours'),
  created_at timestamptz not null default now()
);

-- Safe additive column upgrade if earlier version of 002 was already run
alter table public.anon_chat_sessions
  add column if not exists inbox_channel text not null default ('iq-inbox-' || replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));

create index if not exists idx_anon_chat_sessions_queue
  on public.anon_chat_sessions(status, queued_at asc)
  where status = 'waiting';
create index if not exists idx_anon_chat_sessions_heartbeat
  on public.anon_chat_sessions(last_heartbeat);
create index if not exists idx_anon_chat_sessions_client_hash
  on public.anon_chat_sessions(client_hash, status);

-- ---------------------------------------------------------------------
-- 2. EPHEMERAL 1-TO-1 CHAT ROOMS
-- ---------------------------------------------------------------------
create table if not exists public.anon_chat_rooms (
  id uuid primary key default gen_random_uuid(),
  session_a uuid not null references public.anon_chat_sessions(id) on delete cascade,
  session_b uuid not null references public.anon_chat_sessions(id) on delete cascade,
  channel_secret text not null default (replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16)),
  status text not null default 'active' check (status in ('active', 'ended')),
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  expires_at timestamptz not null default (now() + interval '2 hours'),
  constraint chk_distinct_sessions check (session_a <> session_b)
);

-- Safe additive column upgrade if earlier version of 002 was already run
alter table public.anon_chat_rooms
  add column if not exists channel_secret text not null default (replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 16));

create index if not exists idx_anon_chat_rooms_active
  on public.anon_chat_rooms(status, expires_at);

-- ---------------------------------------------------------------------
-- 3. TEMPORARY CHAT MESSAGES (deleted immediately on room end & TTL sweep)
-- ---------------------------------------------------------------------
create table if not exists public.anon_chat_messages (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.anon_chat_rooms(id) on delete cascade,
  sender_session uuid not null references public.anon_chat_sessions(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 1000),
  created_at timestamptz not null default now()
);

create index if not exists idx_anon_chat_messages_room
  on public.anon_chat_messages(room_id, created_at asc);

-- ---------------------------------------------------------------------
-- 4. TEMPORARY HASHED BLOCKS (prevents rematching without raw ID/IP)
-- ---------------------------------------------------------------------
create table if not exists public.anon_chat_blocks (
  blocker_hash text not null,
  blocked_hash text not null,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now(),
  primary key (blocker_hash, blocked_hash)
);

create index if not exists idx_anon_chat_blocks_expires
  on public.anon_chat_blocks(expires_at);

-- ---------------------------------------------------------------------
-- 5. ABUSE & SAFETY REPORTS (no raw IP or personal identity stored)
-- ---------------------------------------------------------------------
create table if not exists public.anon_chat_reports (
  id uuid primary key default gen_random_uuid(),
  room_id uuid,
  reporter_hash text not null,
  reported_hash text not null,
  reason text not null check (reason in ('spam', 'harassment', 'inappropriate', 'scam', 'other')),
  details text not null default '' check (char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'reviewed', 'resolved')),
  created_at timestamptz not null default now()
);

create index if not exists idx_anon_chat_reports_status
  on public.anon_chat_reports(status, created_at desc);

-- ---------------------------------------------------------------------
-- 6. ATOMIC MATCHING RPC (prevents race conditions & duplicate matches)
-- ---------------------------------------------------------------------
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

  -- Lock caller session row
  select * into v_self
  from public.anon_chat_sessions
  where id = p_session_id
  for update;

  if not found then
    return query select false, null::uuid, null::text, null::uuid, null::text, null::text, null::text, null::text, null::text;
    return;
  end if;

  -- Idempotency: if already in an active room, return existing room & partner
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

    -- Clean up stale pointer if room no longer exists
    update public.anon_chat_sessions
    set current_room_id = null, status = 'idle'
    where id = p_session_id;
  end if;

  -- Mark caller waiting with updated heartbeat & language preference
  update public.anon_chat_sessions
  set status = 'waiting',
      current_room_id = null,
      preferred_language = v_lang,
      queued_at = coalesce(queued_at, now()),
      last_heartbeat = now(),
      expires_at = now() + interval '2 hours'
  where id = p_session_id;

  -- Find oldest compatible active waiting partner, skipping locked rows (zero race conditions)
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

  -- Create ephemeral room with 192-bit secret channel token and transition both sessions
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

-- ---------------------------------------------------------------------
-- 7. AUTOMATIC CLEANUP RPC (purges ended/expired rooms, messages & sessions)
-- ---------------------------------------------------------------------
create or replace function public.cleanup_expired_anonymous_chat()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_deleted integer := 0;
begin
  -- Remove messages from ended or expired rooms immediately
  delete from public.anon_chat_messages m
  using public.anon_chat_rooms r
  where m.room_id = r.id
    and (r.status = 'ended' or r.expires_at < now());

  get diagnostics v_deleted = row_count;

  -- Remove ended or expired rooms
  delete from public.anon_chat_rooms
  where status = 'ended' or expires_at < now();

  -- Remove stale sessions (no heartbeat for 2 minutes, ended, or expired)
  delete from public.anon_chat_sessions
  where expires_at < now()
     or (status in ('idle', 'waiting') and last_heartbeat < now() - interval '2 minutes')
     or (status = 'matched' and last_heartbeat < now() - interval '3 minutes')
     or status = 'ended';

  -- Remove expired blocks
  delete from public.anon_chat_blocks
  where expires_at < now();

  return v_deleted;
end;
$$;

-- ---------------------------------------------------------------------
-- 8. STRICT ROW LEVEL SECURITY (RLS)
-- ---------------------------------------------------------------------
-- Direct browser access is intentionally denied. All requests pass through
-- Iqraful's rate-limited, token-verified serverless API using service role.
alter table public.anon_chat_sessions enable row level security;
alter table public.anon_chat_rooms enable row level security;
alter table public.anon_chat_messages enable row level security;
alter table public.anon_chat_blocks enable row level security;
alter table public.anon_chat_reports enable row level security;

revoke all on public.anon_chat_sessions from anon, authenticated;
revoke all on public.anon_chat_rooms from anon, authenticated;
revoke all on public.anon_chat_messages from anon, authenticated;
revoke all on public.anon_chat_blocks from anon, authenticated;
revoke all on public.anon_chat_reports from anon, authenticated;

revoke execute on function public.match_anonymous_chat_session(uuid, text) from public, anon, authenticated;
revoke execute on function public.cleanup_expired_anonymous_chat() from public, anon, authenticated;

grant all on public.anon_chat_sessions to service_role;
grant all on public.anon_chat_rooms to service_role;
grant all on public.anon_chat_messages to service_role;
grant all on public.anon_chat_blocks to service_role;
grant all on public.anon_chat_reports to service_role;
grant execute on function public.match_anonymous_chat_session(uuid, text) to service_role;
grant execute on function public.cleanup_expired_anonymous_chat() to service_role;
