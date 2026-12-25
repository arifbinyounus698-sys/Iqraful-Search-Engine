import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export type UserRole = "user" | "admin";

export interface AppUser {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  preferredLanguage: string;
  createdAt: string;
}

export interface SearchHistoryItem {
  id: string;
  userId: string;
  query: string;
  category: string;
  language: string;
  provider?: string;
  createdAt: string;
}

export interface SavedSearchItem {
  id: string;
  userId: string;
  label: string;
  query: string;
  category: string;
  createdAt: string;
}

export interface BookmarkItem {
  id: string;
  userId: string;
  title: string;
  url: string;
  snippet: string;
  category: string;
  sourceName: string;
  createdAt: string;
}

export interface AiConversationItem {
  id: string;
  userId: string;
  title: string;
  mode: string;
  language: string;
  createdAt: string;
  updatedAt: string;
  messages: Array<{
    id: string;
    role: "user" | "assistant";
    content: string;
    citations: Array<{ title: string; url: string; domain: string }>;
    modelName?: string;
    createdAt: string;
  }>;
}

export interface UserPreferences {
  theme: "dark" | "light";
  language: string;
  safeSearch: boolean;
  resultsPerPage: number;
  defaultAiMode: string;
}

export interface SearchFeedbackItem {
  id: string;
  userId?: string | null;
  query: string;
  category: string;
  rating: "helpful" | "not_helpful";
  comment: string;
  status: "open" | "reviewed" | "resolved";
  createdAt: string;
}

export interface TelemetryEvent {
  timestamp: string;
  route: string;
  provider: string;
  durationMs: number;
  ok: boolean;
  error?: string;
}

// Signing secret stays strictly in server memory or env (never exposed or written to disk)
const TOKEN_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
    ? process.env.SESSION_SECRET
    : process.env.CHAT_SESSION_SECRET && process.env.CHAT_SESSION_SECRET.length >= 16
      ? process.env.CHAT_SESSION_SECRET
      : crypto.randomBytes(32).toString("hex");

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() &&
      process.env.SUPABASE_ANON_KEY?.trim() &&
      process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

const SUPABASE_FETCH_TIMEOUT_MS = 10_000;

function timedSupabaseFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUPABASE_FETCH_TIMEOUT_MS);
  const external = init?.signal;
  const onExternal = () => controller.abort();
  if (external) {
    if (external.aborted) {
      clearTimeout(timer);
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }
    external.addEventListener("abort", onExternal, { once: true });
  }
  return fetch(input, { ...init, signal: controller.signal }).finally(() => {
    clearTimeout(timer);
    if (external) external.removeEventListener("abort", onExternal);
  });
}

let supabaseAdminClient: SupabaseClient | null = null;
let supabaseAnonClient: SupabaseClient | null = null;

export async function getSupabaseAdmin(): Promise<SupabaseClient | null> {
  if (!isSupabaseConfigured()) return null;
  if (!supabaseAdminClient) {
    const { createClient } = await import("@supabase/supabase-js");
    supabaseAdminClient = createClient(
      process.env.SUPABASE_URL!.trim(),
      process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(),
      {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: timedSupabaseFetch },
      }
    );
  }
  return supabaseAdminClient;
}

export async function getSupabaseAnon(): Promise<SupabaseClient | null> {
  if (!isSupabaseConfigured()) return null;
  if (!supabaseAnonClient) {
    const { createClient } = await import("@supabase/supabase-js");
    supabaseAnonClient = createClient(
      process.env.SUPABASE_URL!.trim(),
      process.env.SUPABASE_ANON_KEY!.trim(),
      {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: timedSupabaseFetch },
      }
    );
  }
  return supabaseAnonClient;
}

// ---------------------------------------------------------------------------
// Secure scrypt hashing & timing-safe verification
// ---------------------------------------------------------------------------
function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, "hex");
  const derivedBuf = crypto.scryptSync(password, salt, keyBuf.length);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

function safeCompareString(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// HMAC-signed Bearer token for local preview mode
function signToken(payload: { sub: string; role: UserRole; exp: number }): string {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}

function verifyToken(token: string): { sub: string; role: UserRole; exp: number } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(data).digest("base64url");
  if (!safeCompareString(sig, expected)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as {
      sub: string;
      role: UserRole;
      exp: number;
    };
    if (!decoded?.sub || !decoded?.exp || Date.now() > decoded.exp) return null;
    return decoded;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// In-memory store (used transparently when Supabase credentials are not set)
// ---------------------------------------------------------------------------
interface StoredUser extends AppUser {
  passwordHash: string;
}

const memoryUsers = new Map<string, StoredUser>();
const memoryUsersByEmail = new Map<string, string>();
const memoryHistory = new Map<string, SearchHistoryItem[]>();
const memorySaved = new Map<string, SavedSearchItem[]>();
const memoryBookmarks = new Map<string, BookmarkItem[]>();
const memoryConversations = new Map<string, AiConversationItem[]>();
const memoryPreferences = new Map<string, UserPreferences>();
const memoryFeedback: SearchFeedbackItem[] = [];
const telemetryEvents: TelemetryEvent[] = [];
const categoryCounts = new Map<string, number>();
const providerCounts = new Map<string, number>();
let claimedAdminHash: string | null = null;
const revokedTokens = new Set<string>();

// Bounded in-memory cache for verified Bearer tokens (keyed by SHA-256 digest, never raw token)
const TOKEN_CACHE_TTL_MS = 60_000;
const TOKEN_CACHE_MAX = 200;
const tokenUserCache = new Map<string, { expiresAt: number; user: AppUser }>();

function hashTokenKey(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function getCachedUserForToken(token: string): AppUser | null {
  const key = hashTokenKey(token);
  const entry = tokenUserCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    tokenUserCache.delete(key);
    return null;
  }
  return entry.user;
}

function setCachedUserForToken(token: string, user: AppUser) {
  if (tokenUserCache.size >= TOKEN_CACHE_MAX) {
    const oldestKey = tokenUserCache.keys().next().value;
    if (oldestKey) tokenUserCache.delete(oldestKey);
  }
  tokenUserCache.set(hashTokenKey(token), { expiresAt: Date.now() + TOKEN_CACHE_TTL_MS, user });
}

function invalidateCachedUsersById(userId: string) {
  for (const [key, entry] of tokenUserCache.entries()) {
    if (entry.user.id === userId) tokenUserCache.delete(key);
  }
}

export function recordTelemetry(event: TelemetryEvent) {
  telemetryEvents.unshift(event);
  if (telemetryEvents.length > 250) telemetryEvents.length = 250;
  providerCounts.set(event.provider, (providerCounts.get(event.provider) ?? 0) + 1);
  if (event.route.startsWith("/api/search/")) {
    const cat = event.route.replace("/api/search/", "");
    categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
  } else if (event.route.startsWith("/api/ai/")) {
    categoryCounts.set("ai", (categoryCounts.get("ai") ?? 0) + 1);
  }
}

export function getAdminSetupStatus() {
  const envConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  return {
    envConfigured,
    claimed: Boolean(claimedAdminHash),
    requiresInitialClaim: !envConfigured && !claimedAdminHash,
  };
}

export function claimInitialAdminPasscode(passcode: string): boolean {
  const envConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  if (envConfigured || claimedAdminHash) {
    return false;
  }
  claimedAdminHash = hashPassword(passcode);
  return true;
}

export function verifyAdminPasscode(passcode: string): boolean {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    return safeCompareString(passcode, envPass);
  }
  if (!claimedAdminHash) return false;
  return verifyPassword(passcode, claimedAdminHash);
}

export function createAdminSessionToken(): string {
  return signToken({ sub: "admin-console", role: "admin", exp: Date.now() + 1000 * 60 * 60 * 8 });
}

// ---------------------------------------------------------------------------
// Auth Operations (Supabase when configured, scrypt preview store otherwise)
// ---------------------------------------------------------------------------
export async function registerUser(params: {
  email: string;
  password: string;
  displayName: string;
}): Promise<{ user: AppUser; token: string; requiresEmailVerification?: boolean }> {
  const email = params.email.trim().toLowerCase();
  const displayName = params.displayName.trim() || email.split("@")[0];

  if (isSupabaseConfigured()) {
    const anon = (await getSupabaseAnon())!;
    const { data, error } = await anon.auth.signUp({
      email,
      password: params.password,
      options: { data: { display_name: displayName } },
    });
    if (error) throw new Error(error.message);
    if (!data.user) throw new Error("Unable to create account.");
    const appUser: AppUser = {
      id: data.user.id,
      email: data.user.email ?? email,
      displayName,
      role: "user",
      preferredLanguage: "en",
      createdAt: data.user.created_at ?? new Date().toISOString(),
    };
    return {
      user: appUser,
      token: data.session?.access_token ?? "",
      requiresEmailVerification: !data.session,
    };
  }

  if (memoryUsersByEmail.has(email)) {
    throw new Error("An account with this email already exists.");
  }

  const id = crypto.randomUUID();
  const user: StoredUser = {
    id,
    email,
    displayName,
    role: "user",
    preferredLanguage: "en",
    createdAt: new Date().toISOString(),
    passwordHash: hashPassword(params.password),
  };
  memoryUsers.set(id, user);
  memoryUsersByEmail.set(email, id);
  memoryPreferences.set(id, {
    theme: "dark",
    language: "en",
    safeSearch: true,
    resultsPerPage: 12,
    defaultAiMode: "overview",
  });

  const { passwordHash: _omit, ...publicUser } = user;
  const token = signToken({ sub: id, role: "user", exp: Date.now() + 1000 * 60 * 60 * 24 * 7 });
  return { user: publicUser, token };
}

export async function loginUser(params: {
  email: string;
  password: string;
}): Promise<{ user: AppUser; token: string }> {
  const email = params.email.trim().toLowerCase();

  if (isSupabaseConfigured()) {
    const anon = (await getSupabaseAnon())!;
    const { data, error } = await anon.auth.signInWithPassword({
      email,
      password: params.password,
    });
    if (error || !data.user || !data.session) {
      throw new Error(error?.message || "Invalid email or password.");
    }
    const admin = (await getSupabaseAdmin())!;
    const { data: profile } = await admin
      .from("profiles")
      .select("display_name, role, preferred_language, created_at")
      .eq("id", data.user.id)
      .maybeSingle();

    return {
      user: {
        id: data.user.id,
        email: data.user.email ?? email,
        displayName: profile?.display_name || email.split("@")[0],
        role: profile?.role === "admin" ? "admin" : "user",
        preferredLanguage: profile?.preferred_language || "en",
        createdAt: profile?.created_at || data.user.created_at,
      },
      token: data.session.access_token,
    };
  }

  const userId = memoryUsersByEmail.get(email);
  if (!userId) throw new Error("Invalid email or password.");
  const user = memoryUsers.get(userId);
  if (!user || !verifyPassword(params.password, user.passwordHash)) {
    throw new Error("Invalid email or password.");
  }
  const { passwordHash: _omit, ...publicUser } = user;
  const token = signToken({ sub: user.id, role: user.role, exp: Date.now() + 1000 * 60 * 60 * 24 * 7 });
  return { user: publicUser, token };
}

export async function requestPasswordReset(emailRaw: string, redirectTo?: string): Promise<{ ok: boolean; mode: "supabase" | "preview"; message: string }> {
  const email = emailRaw.trim().toLowerCase();
  if (isSupabaseConfigured()) {
    const anon = (await getSupabaseAnon())!;
    const { error } = await anon.auth.resetPasswordForEmail(
      email,
      redirectTo ? { redirectTo } : undefined
    );
    if (error) {
      throw new Error(error.message);
    }
    return {
      ok: true,
      mode: "supabase",
      message: "If an account exists for that email, a password reset link has been sent.",
    };
  }
  return {
    ok: false,
    mode: "preview",
    message:
      "Password recovery emails require Supabase Auth and SMTP configured on the server. Add SUPABASE_URL and SUPABASE_ANON_KEY to enable email recovery.",
  };
}

export async function resolveUserFromToken(authHeader?: string): Promise<AppUser | null> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token || revokedTokens.has(token)) return null;

  if (isSupabaseConfigured()) {
    const cached = getCachedUserForToken(token);
    if (cached) return cached;

    const admin = (await getSupabaseAdmin())!;
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return null;
    const { data: profile } = await admin
      .from("profiles")
      .select("display_name, role, preferred_language, created_at")
      .eq("id", data.user.id)
      .maybeSingle();
    const resolved: AppUser = {
      id: data.user.id,
      email: data.user.email ?? "",
      displayName: profile?.display_name || (data.user.email ?? "").split("@")[0],
      role: profile?.role === "admin" ? "admin" : "user",
      preferredLanguage: profile?.preferred_language || "en",
      createdAt: profile?.created_at || data.user.created_at,
    };
    setCachedUserForToken(token, resolved);
    return resolved;
  }

  const verified = verifyToken(token);
  if (!verified) return null;
  if (verified.sub === "admin-console" && verified.role === "admin") {
    return {
      id: "admin-console",
      email: "admin@iqraful.local",
      displayName: "Administrator",
      role: "admin",
      preferredLanguage: "en",
      createdAt: new Date().toISOString(),
    };
  }
  const user = memoryUsers.get(verified.sub);
  if (!user) return null;
  const { passwordHash: _omit, ...publicUser } = user;
  return publicUser;
}

export function isAdminTokenValid(authHeader?: string): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice(7).trim();
  if (!token || revokedTokens.has(token)) return false;
  const verified = verifyToken(token);
  return Boolean(verified && verified.role === "admin");
}

export function revokeBearerToken(authHeader?: string) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return;
  const token = authHeader.slice(7).trim();
  if (token) {
    revokedTokens.add(token);
    tokenUserCache.delete(hashTokenKey(token));
  }
}

// ---------------------------------------------------------------------------
// Data Operations (scoped strictly by user_id)
// ---------------------------------------------------------------------------
export async function addSearchHistory(userId: string, item: Omit<SearchHistoryItem, "id" | "userId" | "createdAt">) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    await admin.from("search_history").insert({
      user_id: userId,
      query: item.query.slice(0, 500),
      category: item.category,
      language: item.language,
      provider: item.provider ?? null,
    });
    return;
  }
  const list = memoryHistory.get(userId) ?? [];
  list.unshift({
    id: crypto.randomUUID(),
    userId,
    query: item.query.slice(0, 500),
    category: item.category,
    language: item.language,
    provider: item.provider,
    createdAt: new Date().toISOString(),
  });
  memoryHistory.set(userId, list.slice(0, 100));
}

export async function getUserDashboardData(userId: string) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const [history, saved, bookmarks, conversations, prefs] = await Promise.all([
      admin
        .from("search_history")
        .select("id, user_id, query, category, language, provider, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50),
      admin
        .from("saved_searches")
        .select("id, user_id, label, query, category, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50),
      admin
        .from("bookmarks")
        .select("id, user_id, title, url, snippet, category, source_name, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(50),
      admin
        .from("ai_conversations")
        .select("id, user_id, title, mode, language, created_at, updated_at, ai_messages(id, role, content, citations, model_name, created_at)")
        .eq("user_id", userId)
        .order("updated_at", { ascending: false })
        .limit(25),
      admin
        .from("user_preferences")
        .select("theme, language, safe_search, results_per_page, default_ai_mode")
        .eq("user_id", userId)
        .maybeSingle(),
    ]);

    return {
      history: (history.data ?? []).map((r) => ({
        id: r.id,
        userId: r.user_id,
        query: r.query,
        category: r.category,
        language: r.language,
        provider: r.provider ?? undefined,
        createdAt: r.created_at,
      })),
      savedSearches: (saved.data ?? []).map((r) => ({
        id: r.id,
        userId: r.user_id,
        label: r.label,
        query: r.query,
        category: r.category,
        createdAt: r.created_at,
      })),
      bookmarks: (bookmarks.data ?? []).map((r) => ({
        id: r.id,
        userId: r.user_id,
        title: r.title,
        url: r.url,
        snippet: r.snippet ?? "",
        category: r.category,
        sourceName: r.source_name ?? "",
        createdAt: r.created_at,
      })),
      conversations: (conversations.data ?? []).map((c) => {
        const rawMsgs = Array.isArray(c.ai_messages) ? [...(c.ai_messages as Array<Record<string, unknown>>)] : [];
        rawMsgs.sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
        const boundedMsgs = rawMsgs.length > 60 ? rawMsgs.slice(-60) : rawMsgs;
        return {
          id: c.id,
          userId: c.user_id,
          title: c.title,
          mode: c.mode,
          language: c.language,
          createdAt: c.created_at,
          updatedAt: c.updated_at,
          messages: boundedMsgs.map((m) => ({
            id: String(m.id ?? ""),
            role: m.role === "assistant" ? "assistant" : "user",
            content: String(m.content ?? ""),
            citations: Array.isArray(m.citations) ? m.citations : [],
            modelName: m.model_name ? String(m.model_name) : undefined,
            createdAt: String(m.created_at ?? ""),
          })),
        };
      }),
      preferences: {
        theme: (prefs.data?.theme === "light" ? "light" : "dark") as "dark" | "light",
        language: prefs.data?.language ?? "en",
        safeSearch: Boolean(prefs.data?.safe_search ?? true),
        resultsPerPage: Number(prefs.data?.results_per_page ?? 12),
        defaultAiMode: prefs.data?.default_ai_mode ?? "overview",
      },
    };
  }

  return {
    history: memoryHistory.get(userId) ?? [],
    savedSearches: memorySaved.get(userId) ?? [],
    bookmarks: memoryBookmarks.get(userId) ?? [],
    conversations: memoryConversations.get(userId) ?? [],
    preferences: memoryPreferences.get(userId) ?? {
      theme: "dark" as const,
      language: "en",
      safeSearch: true,
      resultsPerPage: 12,
      defaultAiMode: "overview",
    },
  };
}

export async function addSavedSearch(userId: string, item: { label: string; query: string; category: string }) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data, error } = await admin
      .from("saved_searches")
      .insert({ user_id: userId, label: item.label, query: item.query, category: item.category })
      .select("id, user_id, label, query, category, created_at")
      .single();
    if (error) throw new Error(error.message);
    return { id: data.id, userId: data.user_id, label: data.label, query: data.query, category: data.category, createdAt: data.created_at };
  }
  const created: SavedSearchItem = {
    id: crypto.randomUUID(),
    userId,
    label: item.label,
    query: item.query,
    category: item.category,
    createdAt: new Date().toISOString(),
  };
  const list = memorySaved.get(userId) ?? [];
  list.unshift(created);
  memorySaved.set(userId, list.slice(0, 100));
  return created;
}

export async function deleteSavedSearch(userId: string, id: string) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    await admin.from("saved_searches").delete().eq("id", id).eq("user_id", userId);
    return;
  }
  memorySaved.set(userId, (memorySaved.get(userId) ?? []).filter((s) => s.id !== id));
}

export async function addBookmark(
  userId: string,
  item: { title: string; url: string; snippet?: string; category?: string; sourceName?: string }
) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data, error } = await admin
      .from("bookmarks")
      .upsert(
        {
          user_id: userId,
          title: item.title,
          url: item.url,
          snippet: item.snippet ?? "",
          category: item.category ?? "web",
          source_name: item.sourceName ?? "",
        },
        { onConflict: "user_id,url" }
      )
      .select("id, user_id, title, url, snippet, category, source_name, created_at")
      .single();
    if (error) throw new Error(error.message);
    return {
      id: data.id,
      userId: data.user_id,
      title: data.title,
      url: data.url,
      snippet: data.snippet ?? "",
      category: data.category,
      sourceName: data.source_name ?? "",
      createdAt: data.created_at,
    };
  }
  const list = memoryBookmarks.get(userId) ?? [];
  const existingIdx = list.findIndex((b) => b.url === item.url);
  const entry: BookmarkItem = {
    id: existingIdx >= 0 ? list[existingIdx].id : crypto.randomUUID(),
    userId,
    title: item.title,
    url: item.url,
    snippet: item.snippet ?? "",
    category: item.category ?? "web",
    sourceName: item.sourceName ?? "",
    createdAt: new Date().toISOString(),
  };
  if (existingIdx >= 0) list[existingIdx] = entry;
  else list.unshift(entry);
  memoryBookmarks.set(userId, list.slice(0, 100));
  return entry;
}

export async function deleteBookmark(userId: string, id: string) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    await admin.from("bookmarks").delete().eq("id", id).eq("user_id", userId);
    return;
  }
  memoryBookmarks.set(userId, (memoryBookmarks.get(userId) ?? []).filter((b) => b.id !== id));
}

export async function clearSearchHistory(userId: string) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    await admin.from("search_history").delete().eq("user_id", userId);
    return;
  }
  memoryHistory.set(userId, []);
}

export async function saveAiConversation(
  userId: string,
  payload: {
    conversationId?: string;
    title: string;
    mode: string;
    language: string;
    userMessage: string;
    assistantMessage: string;
    citations: Array<{ title: string; url: string; domain: string }>;
    modelName: string;
  }
) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    let convId = payload.conversationId;
    if (convId) {
      const { data: existing } = await admin
        .from("ai_conversations")
        .select("id")
        .eq("id", convId)
        .eq("user_id", userId)
        .maybeSingle();
      if (!existing) convId = undefined;
    }
    if (!convId) {
      const { data: conv } = await admin
        .from("ai_conversations")
        .insert({ user_id: userId, title: payload.title.slice(0, 180), mode: payload.mode, language: payload.language })
        .select("id")
        .single();
      convId = conv?.id;
    }
    if (convId) {
      await admin.from("ai_messages").insert([
        { conversation_id: convId, user_id: userId, role: "user", content: payload.userMessage, citations: [] },
        {
          conversation_id: convId,
          user_id: userId,
          role: "assistant",
          content: payload.assistantMessage,
          citations: payload.citations,
          model_name: payload.modelName,
        },
      ]);
    }
    return convId;
  }

  const list = memoryConversations.get(userId) ?? [];
  let conv = payload.conversationId ? list.find((c) => c.id === payload.conversationId) : undefined;
  const now = new Date().toISOString();
  if (!conv) {
    conv = {
      id: crypto.randomUUID(),
      userId,
      title: payload.title.slice(0, 180),
      mode: payload.mode,
      language: payload.language,
      createdAt: now,
      updatedAt: now,
      messages: [],
    };
    list.unshift(conv);
  }
  conv.updatedAt = now;
  conv.messages.push(
    { id: crypto.randomUUID(), role: "user", content: payload.userMessage, citations: [], createdAt: now },
    {
      id: crypto.randomUUID(),
      role: "assistant",
      content: payload.assistantMessage,
      citations: payload.citations,
      modelName: payload.modelName,
      createdAt: now,
    }
  );
  memoryConversations.set(userId, list.slice(0, 30));
  return conv.id;
}

export async function updateUserPreferences(userId: string, prefs: Partial<UserPreferences>, displayName?: string) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    await admin.from("user_preferences").upsert({
      user_id: userId,
      theme: prefs.theme ?? "dark",
      language: prefs.language ?? "en",
      safe_search: prefs.safeSearch ?? true,
      results_per_page: prefs.resultsPerPage ?? 12,
      default_ai_mode: prefs.defaultAiMode ?? "overview",
    });
    if (displayName) {
      await admin.from("profiles").update({ display_name: displayName.slice(0, 120) }).eq("id", userId);
      invalidateCachedUsersById(userId);
    }
    return;
  }
  const current = memoryPreferences.get(userId) ?? {
    theme: "dark" as const,
    language: "en",
    safeSearch: true,
    resultsPerPage: 12,
    defaultAiMode: "overview",
  };
  memoryPreferences.set(userId, { ...current, ...prefs });
  if (displayName) {
    const user = memoryUsers.get(userId);
    if (user) user.displayName = displayName.slice(0, 120);
  }
}

export async function addFeedback(item: {
  userId?: string | null;
  query: string;
  category: string;
  rating: "helpful" | "not_helpful";
  comment?: string;
}) {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data, error } = await admin
      .from("search_feedback")
      .insert({
        user_id: item.userId ?? null,
        query: item.query.slice(0, 500),
        category: item.category,
        rating: item.rating,
        comment: (item.comment ?? "").slice(0, 1000),
      })
      .select("id, user_id, query, category, rating, comment, status, created_at")
      .single();
    if (error) throw new Error(error.message);
    return data;
  }
  const entry: SearchFeedbackItem = {
    id: crypto.randomUUID(),
    userId: item.userId ?? null,
    query: item.query.slice(0, 500),
    category: item.category,
    rating: item.rating,
    comment: (item.comment ?? "").slice(0, 1000),
    status: "open",
    createdAt: new Date().toISOString(),
  };
  memoryFeedback.unshift(entry);
  return entry;
}

export async function getAdminOverview() {
  let userCount = memoryUsers.size;
  let feedbackList: SearchFeedbackItem[] = memoryFeedback.slice(0, 50);
  let usersList: AppUser[] = Array.from(memoryUsers.values()).map(({ passwordHash: _o, ...u }) => u);
  let supabaseSchemaReady: boolean | null = isSupabaseConfigured() ? false : null;
  let supabaseSchemaError: string | undefined;

  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const [profilesRes, usersRes, feedbackRes] = await Promise.all([
      admin.from("profiles").select("id", { count: "exact", head: true }),
      admin.from("profiles").select("id, email, display_name, role, preferred_language, created_at").order("created_at", { ascending: false }).limit(50),
      admin.from("search_feedback").select("id, user_id, query, category, rating, comment, status, created_at").order("created_at", { ascending: false }).limit(50),
    ]);
    if (profilesRes.error || feedbackRes.error) {
      supabaseSchemaReady = false;
      supabaseSchemaError = profilesRes.error?.message || feedbackRes.error?.message;
    } else {
      supabaseSchemaReady = true;
    }
    userCount = profilesRes.count ?? 0;
    usersList = (usersRes.data ?? []).map((p) => ({
      id: p.id,
      email: p.email ?? "",
      displayName: p.display_name ?? "",
      role: p.role === "admin" ? "admin" : "user",
      preferredLanguage: p.preferred_language ?? "en",
      createdAt: p.created_at ?? "",
    }));
    feedbackList = (feedbackRes.data ?? []).map((f) => ({
      id: f.id,
      userId: f.user_id,
      query: f.query,
      category: f.category,
      rating: f.rating,
      comment: f.comment ?? "",
      status: f.status,
      createdAt: f.created_at,
    }));
  }

  const totalRequests = telemetryEvents.length;
  const errorCount = telemetryEvents.filter((e) => !e.ok).length;
  const avgLatencyMs =
    totalRequests > 0
      ? Math.round(telemetryEvents.reduce((sum, e) => sum + e.durationMs, 0) / totalRequests)
      : 0;

  return {
    storageMode: isSupabaseConfigured() ? "supabase_postgresql" : "local_preview_store",
    supabaseConfigured: isSupabaseConfigured(),
    supabaseSchemaReady,
    supabaseSchemaError,
    userCount,
    totalRequests,
    errorCount,
    avgLatencyMs,
    categoryBreakdown: Array.from(categoryCounts.entries()).map(([category, count]) => ({ category, count })),
    providerUsage: Array.from(providerCounts.entries()).map(([provider, count]) => ({ provider, count })),
    recentErrors: telemetryEvents.filter((e) => !e.ok).slice(0, 20),
    feedback: feedbackList,
    users: usersList,
  };
}

export async function updateFeedbackStatus(id: string, status: "open" | "reviewed" | "resolved") {
  if (isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    await admin.from("search_feedback").update({ status }).eq("id", id);
    return;
  }
  const found = memoryFeedback.find((f) => f.id === id);
  if (found) found.status = status;
}
