-- ============================================================================
-- Iqraful — Non-Destructive Performance Indexes (004_performance_indexes.sql)
-- Safe, additive-only migration: NO table drops, NO data modifications.
-- Run manually in the Supabase Dashboard -> SQL Editor on the target project.
--
-- Connection pooling note:
--   Iqraful's serverless backend uses @supabase/supabase-js over HTTPS/PostgREST,
--   which is natively pooled by Supabase and avoids opening raw Postgres TCP
--   sockets from Vercel Serverless functions.
--   If a direct PostgreSQL driver (pg / Prisma / Drizzle) is ever added later,
--   connect through Supavisor Transaction Pooler (port 6543, ?pgbouncer=true).
-- ============================================================================

-- 1. Live stats & active-session counting (onlineCount / waitingCount)
create index if not exists idx_anon_chat_sessions_heartbeat_status
  on public.anon_chat_sessions(last_heartbeat desc, status);

-- 2. Stale/expired session cleanup (cleanup_expired_anonymous_chat)
create index if not exists idx_anon_chat_sessions_status_expires
  on public.anon_chat_sessions(status, expires_at);

-- 3. Fast reverse lookup for active room membership
create index if not exists idx_anon_chat_sessions_current_room
  on public.anon_chat_sessions(current_room_id)
  where current_room_id is not null;

-- 4. Foreign-key & cascade delete performance for rooms and messages
create index if not exists idx_anon_chat_rooms_session_a
  on public.anon_chat_rooms(session_a);

create index if not exists idx_anon_chat_rooms_session_b
  on public.anon_chat_rooms(session_b);

create index if not exists idx_anon_chat_messages_sender_session
  on public.anon_chat_messages(sender_session);

-- 5. RLS & dashboard query performance for AI messages and user feedback
create index if not exists idx_ai_messages_user_conv_created
  on public.ai_messages(user_id, conversation_id, created_at asc);

create index if not exists idx_search_feedback_user_created
  on public.search_feedback(user_id, created_at desc);

-- Optional: refresh planner statistics after creating indexes
analyze public.anon_chat_sessions;
analyze public.anon_chat_rooms;
analyze public.anon_chat_messages;
analyze public.ai_messages;
analyze public.search_feedback;
