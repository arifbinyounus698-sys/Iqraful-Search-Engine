-- =====================================================================
-- IQRAFUL — GLOBAL AI SEARCH ENGINE
-- Supabase PostgreSQL Initial Schema & Row Level Security (RLS)
-- Migration: 001_initial_schema.sql
-- Developer: Arif Bin Younus
-- =====================================================================

-- Enable UUID generation
create extension if not exists "pgcrypto";

-- ---------------------------------------------------------------------
-- 1. PROFILES
-- ---------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  display_name text not null default '',
  avatar_url text,
  role text not null default 'user' check (role in ('user', 'admin')),
  preferred_language text not null default 'en' check (preferred_language in ('en', 'bn', 'ar', 'hi', 'ur')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_profiles_role on public.profiles(role);

-- ---------------------------------------------------------------------
-- 2. SEARCH HISTORY
-- ---------------------------------------------------------------------
create table if not exists public.search_history (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  query text not null check (char_length(query) between 1 and 500),
  category text not null default 'web' check (
    category in ('web', 'ai', 'images', 'videos', 'news', 'maps', 'academic', 'books', 'pdf', 'shopping')
  ),
  language text not null default 'en',
  provider text,
  created_at timestamptz not null default now()
);

create index if not exists idx_search_history_user_created on public.search_history(user_id, created_at desc);
create index if not exists idx_search_history_category on public.search_history(category);

-- ---------------------------------------------------------------------
-- 3. SAVED SEARCHES
-- ---------------------------------------------------------------------
create table if not exists public.saved_searches (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null check (char_length(label) between 1 and 200),
  query text not null check (char_length(query) between 1 and 500),
  category text not null default 'web' check (
    category in ('web', 'ai', 'images', 'videos', 'news', 'maps', 'academic', 'books', 'pdf', 'shopping')
  ),
  created_at timestamptz not null default now()
);

create index if not exists idx_saved_searches_user on public.saved_searches(user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 4. BOOKMARKS
-- ---------------------------------------------------------------------
create table if not exists public.bookmarks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 300),
  url text not null check (url ~* '^https?://'),
  snippet text default '',
  category text not null default 'web',
  source_name text default '',
  created_at timestamptz not null default now(),
  unique (user_id, url)
);

create index if not exists idx_bookmarks_user on public.bookmarks(user_id, created_at desc);

-- ---------------------------------------------------------------------
-- 5. AI CONVERSATIONS
-- ---------------------------------------------------------------------
create table if not exists public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  mode text not null default 'overview' check (
    mode in ('overview', 'deep', 'summarize', 'factcheck', 'translate', 'compare', 'writing')
  ),
  language text not null default 'en',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ai_conversations_user on public.ai_conversations(user_id, updated_at desc);

-- ---------------------------------------------------------------------
-- 6. AI MESSAGES
-- ---------------------------------------------------------------------
create table if not exists public.ai_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.ai_conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null,
  citations jsonb not null default '[]'::jsonb,
  model_name text,
  created_at timestamptz not null default now()
);

create index if not exists idx_ai_messages_conv on public.ai_messages(conversation_id, created_at asc);

-- ---------------------------------------------------------------------
-- 7. USER PREFERENCES
-- ---------------------------------------------------------------------
create table if not exists public.user_preferences (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  theme text not null default 'dark' check (theme in ('dark', 'light')),
  language text not null default 'en' check (language in ('en', 'bn', 'ar', 'hi', 'ur')),
  safe_search boolean not null default true,
  results_per_page integer not null default 12 check (results_per_page between 6 and 50),
  default_ai_mode text not null default 'overview',
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 8. SEARCH FEEDBACK
-- ---------------------------------------------------------------------
create table if not exists public.search_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.profiles(id) on delete set null,
  query text not null check (char_length(query) between 1 and 500),
  category text not null default 'web',
  rating text not null check (rating in ('helpful', 'not_helpful')),
  comment text default '' check (char_length(comment) <= 1000),
  status text not null default 'open' check (status in ('open', 'reviewed', 'resolved')),
  created_at timestamptz not null default now()
);

create index if not exists idx_search_feedback_status on public.search_feedback(status, created_at desc);

-- ---------------------------------------------------------------------
-- AUTOMATIC PROFILE CREATION & UPDATED_AT TRIGGER
-- ---------------------------------------------------------------------
create or replace function public.handle_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at before update on public.profiles
  for each row execute function public.handle_updated_at();

drop trigger if exists trg_ai_conversations_updated_at on public.ai_conversations;
create trigger trg_ai_conversations_updated_at before update on public.ai_conversations
  for each row execute function public.handle_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, display_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)))
  on conflict (id) do nothing;

  insert into public.user_preferences (user_id)
  values (new.id)
  on conflict (user_id) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------
-- ROW LEVEL SECURITY (RLS)
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.search_history enable row level security;
alter table public.saved_searches enable row level security;
alter table public.bookmarks enable row level security;
alter table public.ai_conversations enable row level security;
alter table public.ai_messages enable row level security;
alter table public.user_preferences enable row level security;
alter table public.search_feedback enable row level security;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid() and role = 'admin'
  );
$$;

-- Profiles
create policy "Users can view own profile" on public.profiles
  for select using (auth.uid() = id or public.is_admin());
create policy "Users can update own profile" on public.profiles
  for update using (auth.uid() = id)
  with check (auth.uid() = id and role = (select role from public.profiles where id = auth.uid()));

-- Search history
create policy "Users manage own search history" on public.search_history
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Saved searches
create policy "Users manage own saved searches" on public.saved_searches
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Bookmarks
create policy "Users manage own bookmarks" on public.bookmarks
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- AI Conversations
create policy "Users manage own AI conversations" on public.ai_conversations
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- AI Messages
create policy "Users manage own AI messages" on public.ai_messages
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- User preferences
create policy "Users manage own preferences" on public.user_preferences
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- Search feedback (visitors can submit; admins can review)
create policy "Anyone can submit feedback" on public.search_feedback
  for insert with check (auth.uid() = user_id or user_id is null);
create policy "Users view own feedback or admins view all" on public.search_feedback
  for select using (auth.uid() = user_id or public.is_admin());
create policy "Admins can update feedback" on public.search_feedback
  for update using (public.is_admin());
