# Iqraful — Global AI Search Engine Deployment Guide

Developed by **Arif Bin Younus**

## 1. Local Development (VS Code)

```bash
npm install
cp .env.example .env
npm run dev
```

The Express full-stack server serves both the React frontend and `/api/*` backend routes on `http://localhost:3000`.

## 2. Production Build

```bash
npm run build
npm start
```

## 3. Supabase Setup

1. Create a Supabase project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor** and execute `/supabase/migrations/001_initial_schema.sql`.
3. Copy your project credentials into your server environment (never commit real keys):
   - `SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (server-side only; never expose to the browser)
4. Enable Email/Password auth in **Authentication > Providers**.
5. To grant a user Admin access in Supabase, update their row in `public.profiles`:
   ```sql
   update public.profiles set role = 'admin' where email = 'your-admin@example.com';
   ```

## 4. Multi-Provider AI & Live Voice Setup

Configure AI provider keys strictly on the server (never prefix with `VITE_`):
- `GEMINI_API_KEY` — Primary AI provider (AI Search with Google Search grounding, Visual/Camera Search, and single-use ephemeral tokens for Live Voice via `POST /api/live/token`).
- `GROQ_API_KEY` — Optional automatic fallback #1 (fast open-weight inference; model is dynamically verified from Groq's live `/openai/v1/models` endpoint).
- `OPENROUTER_API_KEY` — Optional automatic fallback #2 (uses OpenRouter's free auto-router `openrouter/free` and live `:free` text models).
- `AI_PROVIDER_ORDER` — Optional priority list (default: `gemini,groq,openrouter`).
- `GROQ_MODEL` / `OPENROUTER_MODEL` — Optional model overrides.

When failing over from Gemini to Groq or OpenRouter, Iqraful retrieves numbered web evidence using `TAVILY_API_KEY` (if set) or free open web retrieval (Wikipedia + DuckDuckGo) and passes it to the fallback LLM so citations remain grounded. All `/api/ai/search` requests enforce a 24-second global deadline, per-provider timeouts, Retry-After handling, and short circuit breakers so Vercel's 30-second serverless limit is never hit.

Live Voice uses Vercel-compatible single-use ephemeral tokens (`POST /api/live/token`) that let the browser connect directly to Gemini's Live API (`BidiGenerateContentConstrained`) without exposing `GEMINI_API_KEY` or deploying a persistent WebSocket server on Vercel.

## 5. Optional Multi-Provider Search API Keys

Without extra keys, Iqraful runs immediately using free, zero-key public APIs:
- **Web**: DuckDuckGo Instant Answer + Wikipedia OpenSearch + Gemini Google Search Grounding
- **Images**: Wikimedia Commons API
- **Videos**: Internet Archive Video Search + Wikimedia Commons
- **News**: GDELT DOC 2.0 API + World RSS Feeds
- **Academic**: OpenAlex + Crossref
- **Books & PDF**: Open Library + Internet Archive Texts + arXiv
- **Maps**: OpenStreetMap Nominatim + Interactive Leaflet Map

You can optionally add higher-tier providers by setting these server-side environment variables:
- `BRAVE_SEARCH_API_KEY` (Web Search upgrade)
- `TAVILY_API_KEY` (AI Research Web Search upgrade)
- `UNSPLASH_ACCESS_KEY` (Image Search upgrade)
- `PIXABAY_API_KEY` (Image Search upgrade)
- `YOUTUBE_API_KEY` (YouTube Data API v3 Video Search)
- `SERPAPI_KEY` (Shopping Search product merchant feed upgrade)

## 6. Anonymous Global Chat (Supabase Realtime + Vercel Serverless)

1. Run `/supabase/migrations/002_anonymous_chat.sql` in the Supabase SQL Editor (fresh installs). If an earlier version of `002` was already applied, run `/supabase/migrations/003_anonymous_chat_realtime.sql` (non-destructive additive upgrade).
2. Add `CHAT_SESSION_SECRET` (a 32+ character random string) to your server / Vercel Environment Variables so anonymous session tokens remain valid across serverless cold starts.
3. Anonymous Chat uses **Supabase Realtime Broadcast & Presence** over private unguessable channels and stateless `/api/chat/*` serverless endpoints — no separate persistent WebSocket VPS is required.
4. Keep `SUPABASE_SERVICE_ROLE_KEY` strictly on the server. The browser only receives `SUPABASE_URL` and `SUPABASE_ANON_KEY` via `/api/chat/config`.

## 7. Vercel / Cloud Deployment

1. Push the repository to GitHub.
2. Connect the repository in Vercel (pre-configured with `vercel.json` + `/api/index.js`), or Cloud Run / Railway / Render / Fly.io.
3. Add the environment variables from `.env.example` in the project settings.
4. Set `ADMIN_PASSCODE` in server secrets before sharing publicly so the Admin Control Center is locked to your secret.
