// server.ts
import "dotenv/config";
import http from "http";
import express3 from "express";
import path from "path";
import fs from "fs";

// server/app.ts
import express2 from "express";
import { z as z2 } from "zod";

// server/lib/anonChatRoutes.ts
import express from "express";
import { z } from "zod";

// server/lib/anonChatService.ts
import crypto2 from "crypto";

// server/lib/store.ts
import crypto from "crypto";
var TOKEN_SECRET = process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16 ? process.env.SESSION_SECRET : process.env.CHAT_SESSION_SECRET && process.env.CHAT_SESSION_SECRET.length >= 16 ? process.env.CHAT_SESSION_SECRET : crypto.randomBytes(32).toString("hex");
function isSupabaseConfigured() {
  return Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_ANON_KEY?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}
var supabaseAdminClient = null;
var supabaseAnonClient = null;
async function getSupabaseAdmin() {
  if (!isSupabaseConfigured()) return null;
  if (!supabaseAdminClient) {
    const { createClient } = await import("@supabase/supabase-js");
    supabaseAdminClient = createClient(
      process.env.SUPABASE_URL.trim(),
      process.env.SUPABASE_SERVICE_ROLE_KEY.trim(),
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
  }
  return supabaseAdminClient;
}
async function getSupabaseAnon() {
  if (!isSupabaseConfigured()) return null;
  if (!supabaseAnonClient) {
    const { createClient } = await import("@supabase/supabase-js");
    supabaseAnonClient = createClient(
      process.env.SUPABASE_URL.trim(),
      process.env.SUPABASE_ANON_KEY.trim(),
      { auth: { persistSession: false, autoRefreshToken: false } }
    );
  }
  return supabaseAnonClient;
}
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}
function verifyPassword(password, storedHash) {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, "hex");
  const derivedBuf = crypto.scryptSync(password, salt, keyBuf.length);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}
function safeCompareString(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto.createHmac("sha256", TOKEN_SECRET).update(data).digest("base64url");
  return `${data}.${sig}`;
}
function verifyToken(token) {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [data, sig] = parts;
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(data).digest("base64url");
  if (!safeCompareString(sig, expected)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(data, "base64url").toString("utf8"));
    if (!decoded?.sub || !decoded?.exp || Date.now() > decoded.exp) return null;
    return decoded;
  } catch {
    return null;
  }
}
var memoryUsers = /* @__PURE__ */ new Map();
var memoryUsersByEmail = /* @__PURE__ */ new Map();
var memoryHistory = /* @__PURE__ */ new Map();
var memorySaved = /* @__PURE__ */ new Map();
var memoryBookmarks = /* @__PURE__ */ new Map();
var memoryConversations = /* @__PURE__ */ new Map();
var memoryPreferences = /* @__PURE__ */ new Map();
var memoryFeedback = [];
var telemetryEvents = [];
var categoryCounts = /* @__PURE__ */ new Map();
var providerCounts = /* @__PURE__ */ new Map();
var claimedAdminHash = null;
var revokedTokens = /* @__PURE__ */ new Set();
var TOKEN_CACHE_TTL_MS = 6e4;
var TOKEN_CACHE_MAX = 200;
var tokenUserCache = /* @__PURE__ */ new Map();
function hashTokenKey(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}
function getCachedUserForToken(token) {
  const key = hashTokenKey(token);
  const entry = tokenUserCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    tokenUserCache.delete(key);
    return null;
  }
  return entry.user;
}
function setCachedUserForToken(token, user) {
  if (tokenUserCache.size >= TOKEN_CACHE_MAX) {
    const oldestKey = tokenUserCache.keys().next().value;
    if (oldestKey) tokenUserCache.delete(oldestKey);
  }
  tokenUserCache.set(hashTokenKey(token), { expiresAt: Date.now() + TOKEN_CACHE_TTL_MS, user });
}
function invalidateCachedUsersById(userId) {
  for (const [key, entry] of tokenUserCache.entries()) {
    if (entry.user.id === userId) tokenUserCache.delete(key);
  }
}
function recordTelemetry(event) {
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
function getAdminSetupStatus() {
  const envConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  return {
    envConfigured,
    claimed: Boolean(claimedAdminHash),
    requiresInitialClaim: !envConfigured && !claimedAdminHash
  };
}
function claimInitialAdminPasscode(passcode) {
  const envConfigured = Boolean(process.env.ADMIN_PASSCODE && process.env.ADMIN_PASSCODE.trim().length > 0);
  if (envConfigured || claimedAdminHash) {
    return false;
  }
  claimedAdminHash = hashPassword(passcode);
  return true;
}
function verifyAdminPasscode(passcode) {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    return safeCompareString(passcode, envPass);
  }
  if (!claimedAdminHash) return false;
  return verifyPassword(passcode, claimedAdminHash);
}
function createAdminSessionToken() {
  return signToken({ sub: "admin-console", role: "admin", exp: Date.now() + 1e3 * 60 * 60 * 8 });
}
async function registerUser(params) {
  const email = params.email.trim().toLowerCase();
  const displayName = params.displayName.trim() || email.split("@")[0];
  if (isSupabaseConfigured()) {
    const anon = await getSupabaseAnon();
    const { data, error } = await anon.auth.signUp({
      email,
      password: params.password,
      options: { data: { display_name: displayName } }
    });
    if (error) throw new Error(error.message);
    if (!data.user) throw new Error("Unable to create account.");
    const appUser = {
      id: data.user.id,
      email: data.user.email ?? email,
      displayName,
      role: "user",
      preferredLanguage: "en",
      createdAt: data.user.created_at ?? (/* @__PURE__ */ new Date()).toISOString()
    };
    return {
      user: appUser,
      token: data.session?.access_token ?? "",
      requiresEmailVerification: !data.session
    };
  }
  if (memoryUsersByEmail.has(email)) {
    throw new Error("An account with this email already exists.");
  }
  const id = crypto.randomUUID();
  const user = {
    id,
    email,
    displayName,
    role: "user",
    preferredLanguage: "en",
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    passwordHash: hashPassword(params.password)
  };
  memoryUsers.set(id, user);
  memoryUsersByEmail.set(email, id);
  memoryPreferences.set(id, {
    theme: "dark",
    language: "en",
    safeSearch: true,
    resultsPerPage: 12,
    defaultAiMode: "overview"
  });
  const { passwordHash: _omit, ...publicUser } = user;
  const token = signToken({ sub: id, role: "user", exp: Date.now() + 1e3 * 60 * 60 * 24 * 7 });
  return { user: publicUser, token };
}
async function loginUser(params) {
  const email = params.email.trim().toLowerCase();
  if (isSupabaseConfigured()) {
    const anon = await getSupabaseAnon();
    const { data, error } = await anon.auth.signInWithPassword({
      email,
      password: params.password
    });
    if (error || !data.user || !data.session) {
      throw new Error(error?.message || "Invalid email or password.");
    }
    const admin = await getSupabaseAdmin();
    const { data: profile } = await admin.from("profiles").select("display_name, role, preferred_language, created_at").eq("id", data.user.id).maybeSingle();
    return {
      user: {
        id: data.user.id,
        email: data.user.email ?? email,
        displayName: profile?.display_name || email.split("@")[0],
        role: profile?.role === "admin" ? "admin" : "user",
        preferredLanguage: profile?.preferred_language || "en",
        createdAt: profile?.created_at || data.user.created_at
      },
      token: data.session.access_token
    };
  }
  const userId = memoryUsersByEmail.get(email);
  if (!userId) throw new Error("Invalid email or password.");
  const user = memoryUsers.get(userId);
  if (!user || !verifyPassword(params.password, user.passwordHash)) {
    throw new Error("Invalid email or password.");
  }
  const { passwordHash: _omit, ...publicUser } = user;
  const token = signToken({ sub: user.id, role: user.role, exp: Date.now() + 1e3 * 60 * 60 * 24 * 7 });
  return { user: publicUser, token };
}
async function requestPasswordReset(emailRaw, redirectTo) {
  const email = emailRaw.trim().toLowerCase();
  if (isSupabaseConfigured()) {
    const anon = await getSupabaseAnon();
    const { error } = await anon.auth.resetPasswordForEmail(
      email,
      redirectTo ? { redirectTo } : void 0
    );
    if (error) {
      throw new Error(error.message);
    }
    return {
      ok: true,
      mode: "supabase",
      message: "If an account exists for that email, a password reset link has been sent."
    };
  }
  return {
    ok: false,
    mode: "preview",
    message: "Password recovery emails require Supabase Auth and SMTP configured on the server. Add SUPABASE_URL and SUPABASE_ANON_KEY to enable email recovery."
  };
}
async function resolveUserFromToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token || revokedTokens.has(token)) return null;
  if (isSupabaseConfigured()) {
    const cached = getCachedUserForToken(token);
    if (cached) return cached;
    const admin = await getSupabaseAdmin();
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data.user) return null;
    const { data: profile } = await admin.from("profiles").select("display_name, role, preferred_language, created_at").eq("id", data.user.id).maybeSingle();
    const resolved = {
      id: data.user.id,
      email: data.user.email ?? "",
      displayName: profile?.display_name || (data.user.email ?? "").split("@")[0],
      role: profile?.role === "admin" ? "admin" : "user",
      preferredLanguage: profile?.preferred_language || "en",
      createdAt: profile?.created_at || data.user.created_at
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
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  const user = memoryUsers.get(verified.sub);
  if (!user) return null;
  const { passwordHash: _omit, ...publicUser } = user;
  return publicUser;
}
function isAdminTokenValid(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice(7).trim();
  if (!token || revokedTokens.has(token)) return false;
  const verified = verifyToken(token);
  return Boolean(verified && verified.role === "admin");
}
function revokeBearerToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return;
  const token = authHeader.slice(7).trim();
  if (token) {
    revokedTokens.add(token);
    tokenUserCache.delete(hashTokenKey(token));
  }
}
async function addSearchHistory(userId, item) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    await admin.from("search_history").insert({
      user_id: userId,
      query: item.query.slice(0, 500),
      category: item.category,
      language: item.language,
      provider: item.provider ?? null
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
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  memoryHistory.set(userId, list.slice(0, 100));
}
async function getUserDashboardData(userId) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const [history, saved, bookmarks, conversations, prefs] = await Promise.all([
      admin.from("search_history").select("id, user_id, query, category, language, provider, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(50),
      admin.from("saved_searches").select("id, user_id, label, query, category, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(50),
      admin.from("bookmarks").select("id, user_id, title, url, snippet, category, source_name, created_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(50),
      admin.from("ai_conversations").select("id, user_id, title, mode, language, created_at, updated_at, ai_messages(id, role, content, citations, model_name, created_at)").eq("user_id", userId).order("updated_at", { ascending: false }).limit(25),
      admin.from("user_preferences").select("theme, language, safe_search, results_per_page, default_ai_mode").eq("user_id", userId).maybeSingle()
    ]);
    return {
      history: (history.data ?? []).map((r) => ({
        id: r.id,
        userId: r.user_id,
        query: r.query,
        category: r.category,
        language: r.language,
        provider: r.provider ?? void 0,
        createdAt: r.created_at
      })),
      savedSearches: (saved.data ?? []).map((r) => ({
        id: r.id,
        userId: r.user_id,
        label: r.label,
        query: r.query,
        category: r.category,
        createdAt: r.created_at
      })),
      bookmarks: (bookmarks.data ?? []).map((r) => ({
        id: r.id,
        userId: r.user_id,
        title: r.title,
        url: r.url,
        snippet: r.snippet ?? "",
        category: r.category,
        sourceName: r.source_name ?? "",
        createdAt: r.created_at
      })),
      conversations: (conversations.data ?? []).map((c) => {
        const rawMsgs = Array.isArray(c.ai_messages) ? [...c.ai_messages] : [];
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
            modelName: m.model_name ? String(m.model_name) : void 0,
            createdAt: String(m.created_at ?? "")
          }))
        };
      }),
      preferences: {
        theme: prefs.data?.theme === "light" ? "light" : "dark",
        language: prefs.data?.language ?? "en",
        safeSearch: Boolean(prefs.data?.safe_search ?? true),
        resultsPerPage: Number(prefs.data?.results_per_page ?? 12),
        defaultAiMode: prefs.data?.default_ai_mode ?? "overview"
      }
    };
  }
  return {
    history: memoryHistory.get(userId) ?? [],
    savedSearches: memorySaved.get(userId) ?? [],
    bookmarks: memoryBookmarks.get(userId) ?? [],
    conversations: memoryConversations.get(userId) ?? [],
    preferences: memoryPreferences.get(userId) ?? {
      theme: "dark",
      language: "en",
      safeSearch: true,
      resultsPerPage: 12,
      defaultAiMode: "overview"
    }
  };
}
async function addSavedSearch(userId, item) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data, error } = await admin.from("saved_searches").insert({ user_id: userId, label: item.label, query: item.query, category: item.category }).select("id, user_id, label, query, category, created_at").single();
    if (error) throw new Error(error.message);
    return { id: data.id, userId: data.user_id, label: data.label, query: data.query, category: data.category, createdAt: data.created_at };
  }
  const created = {
    id: crypto.randomUUID(),
    userId,
    label: item.label,
    query: item.query,
    category: item.category,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  const list = memorySaved.get(userId) ?? [];
  list.unshift(created);
  memorySaved.set(userId, list.slice(0, 100));
  return created;
}
async function deleteSavedSearch(userId, id) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    await admin.from("saved_searches").delete().eq("id", id).eq("user_id", userId);
    return;
  }
  memorySaved.set(userId, (memorySaved.get(userId) ?? []).filter((s) => s.id !== id));
}
async function addBookmark(userId, item) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data, error } = await admin.from("bookmarks").upsert(
      {
        user_id: userId,
        title: item.title,
        url: item.url,
        snippet: item.snippet ?? "",
        category: item.category ?? "web",
        source_name: item.sourceName ?? ""
      },
      { onConflict: "user_id,url" }
    ).select("id, user_id, title, url, snippet, category, source_name, created_at").single();
    if (error) throw new Error(error.message);
    return {
      id: data.id,
      userId: data.user_id,
      title: data.title,
      url: data.url,
      snippet: data.snippet ?? "",
      category: data.category,
      sourceName: data.source_name ?? "",
      createdAt: data.created_at
    };
  }
  const list = memoryBookmarks.get(userId) ?? [];
  const existingIdx = list.findIndex((b) => b.url === item.url);
  const entry = {
    id: existingIdx >= 0 ? list[existingIdx].id : crypto.randomUUID(),
    userId,
    title: item.title,
    url: item.url,
    snippet: item.snippet ?? "",
    category: item.category ?? "web",
    sourceName: item.sourceName ?? "",
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  if (existingIdx >= 0) list[existingIdx] = entry;
  else list.unshift(entry);
  memoryBookmarks.set(userId, list.slice(0, 100));
  return entry;
}
async function deleteBookmark(userId, id) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    await admin.from("bookmarks").delete().eq("id", id).eq("user_id", userId);
    return;
  }
  memoryBookmarks.set(userId, (memoryBookmarks.get(userId) ?? []).filter((b) => b.id !== id));
}
async function clearSearchHistory(userId) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    await admin.from("search_history").delete().eq("user_id", userId);
    return;
  }
  memoryHistory.set(userId, []);
}
async function saveAiConversation(userId, payload) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    let convId = payload.conversationId;
    if (convId) {
      const { data: existing } = await admin.from("ai_conversations").select("id").eq("id", convId).eq("user_id", userId).maybeSingle();
      if (!existing) convId = void 0;
    }
    if (!convId) {
      const { data: conv2 } = await admin.from("ai_conversations").insert({ user_id: userId, title: payload.title.slice(0, 180), mode: payload.mode, language: payload.language }).select("id").single();
      convId = conv2?.id;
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
          model_name: payload.modelName
        }
      ]);
    }
    return convId;
  }
  const list = memoryConversations.get(userId) ?? [];
  let conv = payload.conversationId ? list.find((c) => c.id === payload.conversationId) : void 0;
  const now = (/* @__PURE__ */ new Date()).toISOString();
  if (!conv) {
    conv = {
      id: crypto.randomUUID(),
      userId,
      title: payload.title.slice(0, 180),
      mode: payload.mode,
      language: payload.language,
      createdAt: now,
      updatedAt: now,
      messages: []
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
      createdAt: now
    }
  );
  memoryConversations.set(userId, list.slice(0, 30));
  return conv.id;
}
async function updateUserPreferences(userId, prefs, displayName) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    await admin.from("user_preferences").upsert({
      user_id: userId,
      theme: prefs.theme ?? "dark",
      language: prefs.language ?? "en",
      safe_search: prefs.safeSearch ?? true,
      results_per_page: prefs.resultsPerPage ?? 12,
      default_ai_mode: prefs.defaultAiMode ?? "overview"
    });
    if (displayName) {
      await admin.from("profiles").update({ display_name: displayName.slice(0, 120) }).eq("id", userId);
      invalidateCachedUsersById(userId);
    }
    return;
  }
  const current = memoryPreferences.get(userId) ?? {
    theme: "dark",
    language: "en",
    safeSearch: true,
    resultsPerPage: 12,
    defaultAiMode: "overview"
  };
  memoryPreferences.set(userId, { ...current, ...prefs });
  if (displayName) {
    const user = memoryUsers.get(userId);
    if (user) user.displayName = displayName.slice(0, 120);
  }
}
async function addFeedback(item) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data, error } = await admin.from("search_feedback").insert({
      user_id: item.userId ?? null,
      query: item.query.slice(0, 500),
      category: item.category,
      rating: item.rating,
      comment: (item.comment ?? "").slice(0, 1e3)
    }).select("id, user_id, query, category, rating, comment, status, created_at").single();
    if (error) throw new Error(error.message);
    return data;
  }
  const entry = {
    id: crypto.randomUUID(),
    userId: item.userId ?? null,
    query: item.query.slice(0, 500),
    category: item.category,
    rating: item.rating,
    comment: (item.comment ?? "").slice(0, 1e3),
    status: "open",
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  memoryFeedback.unshift(entry);
  return entry;
}
async function getAdminOverview() {
  let userCount = memoryUsers.size;
  let feedbackList = memoryFeedback.slice(0, 50);
  let usersList = Array.from(memoryUsers.values()).map(({ passwordHash: _o, ...u }) => u);
  let supabaseSchemaReady = isSupabaseConfigured() ? false : null;
  let supabaseSchemaError;
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const [profilesRes, usersRes, feedbackRes] = await Promise.all([
      admin.from("profiles").select("id", { count: "exact", head: true }),
      admin.from("profiles").select("id, email, display_name, role, preferred_language, created_at").order("created_at", { ascending: false }).limit(50),
      admin.from("search_feedback").select("id, user_id, query, category, rating, comment, status, created_at").order("created_at", { ascending: false }).limit(50)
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
      createdAt: p.created_at ?? ""
    }));
    feedbackList = (feedbackRes.data ?? []).map((f) => ({
      id: f.id,
      userId: f.user_id,
      query: f.query,
      category: f.category,
      rating: f.rating,
      comment: f.comment ?? "",
      status: f.status,
      createdAt: f.created_at
    }));
  }
  const totalRequests = telemetryEvents.length;
  const errorCount = telemetryEvents.filter((e) => !e.ok).length;
  const avgLatencyMs = totalRequests > 0 ? Math.round(telemetryEvents.reduce((sum, e) => sum + e.durationMs, 0) / totalRequests) : 0;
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
    users: usersList
  };
}
async function updateFeedbackStatus(id, status) {
  if (isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    await admin.from("search_feedback").update({ status }).eq("id", id);
    return;
  }
  const found = memoryFeedback.find((f) => f.id === id);
  if (found) found.status = status;
}

// server/lib/anonChatService.ts
var SESSION_TTL_MS = 2 * 60 * 60 * 1e3;
var HEARTBEAT_ACTIVE_MS = 45 * 1e3;
var STALE_CLEANUP_MS = 2 * 60 * 1e3;
var BLOCK_TTL_MS = 24 * 60 * 60 * 1e3;
var MAX_MESSAGES_IN_ROOM = 200;
var CHAT_SECRET = process.env.CHAT_SESSION_SECRET && process.env.CHAT_SESSION_SECRET.length >= 16 ? process.env.CHAT_SESSION_SECRET : process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16 ? process.env.SESSION_SECRET : crypto2.randomBytes(32).toString("hex");
function dailySalt() {
  const day = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  return `${CHAT_SECRET}:${day}`;
}
function hashValue(raw) {
  return crypto2.createHmac("sha256", dailySalt()).update(raw).digest("hex").slice(0, 28);
}
function randomSecretHex(bytes = 24) {
  return crypto2.randomBytes(bytes).toString("hex");
}
function buildRoomTopic(roomId, channelSecret) {
  return `iq-room-${roomId}-${channelSecret}`;
}
function buildInboxTopic(sessionId, rawInbox) {
  if (rawInbox && rawInbox.startsWith("iq-inbox-") && rawInbox.length >= 24) {
    return rawInbox;
  }
  const fallbackSig = crypto2.createHmac("sha256", CHAT_SECRET).update(`inbox:${sessionId}`).digest("hex").slice(0, 32);
  return `iq-inbox-${fallbackSig}`;
}
function buildRoomSecretFallback(roomId, rawSecret) {
  if (rawSecret && rawSecret.length >= 24) return rawSecret;
  return crypto2.createHmac("sha256", CHAT_SECRET).update(`room:${roomId}`).digest("hex").slice(0, 48);
}
var ALIAS_ADJ = [
  "Cosmic",
  "Stellar",
  "Bright",
  "Calm",
  "Curious",
  "Gentle",
  "Azure",
  "Silver",
  "Solar",
  "Polar",
  "Aurora",
  "Lunar",
  "Swift",
  "Kind",
  "Open"
];
var ALIAS_NOUN = [
  "Traveler",
  "Explorer",
  "Listener",
  "Thinker",
  "Seeker",
  "Voyager",
  "Horizon",
  "Nomad",
  "Beacon",
  "Comet",
  "Navigator",
  "Observer",
  "Guest"
];
function generateAlias() {
  const adj = ALIAS_ADJ[crypto2.randomInt(ALIAS_ADJ.length)];
  const noun = ALIAS_NOUN[crypto2.randomInt(ALIAS_NOUN.length)];
  const num = crypto2.randomInt(100, 999);
  return `${adj} ${noun} #${num}`;
}
var REGION_DISPLAY = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();
function extractCountryFromReq(req) {
  const headerKeys = [
    "cf-ipcountry",
    "x-vercel-ip-country",
    "x-appengine-country",
    "fly-client-ip-country",
    "x-country-code"
  ];
  for (const key of headerKeys) {
    const raw = req.headers[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (!value) continue;
    const code = value.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && code !== "XX" && code !== "T1" && code !== "ZZ") {
      return { code, label: REGION_DISPLAY?.of(code) || code };
    }
  }
  return { code: null, label: "Global" };
}
function extractIpHash(req) {
  const fwd = req.headers["x-forwarded-for"];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  const ip = raw ? raw.split(",")[0].trim() : req.socket?.remoteAddress || "unknown";
  return hashValue(`ip:${ip}`);
}
function signSessionToken(sessionId) {
  const payload = Buffer.from(
    JSON.stringify({ sid: sessionId, exp: Date.now() + SESSION_TTL_MS })
  ).toString("base64url");
  const sig = crypto2.createHmac("sha256", CHAT_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}
function verifySessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const clean = token.startsWith("Bearer ") ? token.slice(7).trim() : token.trim();
  const parts = clean.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto2.createHmac("sha256", CHAT_SECRET).update(payload).digest("base64url");
  const bufA = Buffer.from(sig);
  const bufB = Buffer.from(expected);
  if (bufA.length !== bufB.length || !crypto2.timingSafeEqual(bufA, bufB)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!parsed.sid || !parsed.exp || Date.now() > parsed.exp) return null;
    if (!/^[0-9a-f-]{36}$/i.test(parsed.sid)) return null;
    return parsed.sid;
  } catch {
    return null;
  }
}
var SUSPICIOUS_URL_REGEX = /(bit\.ly|tinyurl\.com|grabify\.link|iplogger\.org|free-nitro|crypto-airdrop)/i;
var SEVERE_ABUSE_REGEX = /(\bkill yourself\b|\bkys\b|\brape you\b)/i;
var abuseCounters = /* @__PURE__ */ new Map();
function getAbuseState(sessionId) {
  let state = abuseCounters.get(sessionId);
  if (!state) {
    state = { msgTimestamps: [], recentTexts: [], abuseStrikes: 0, cooldownUntil: 0, joinTimestamps: [] };
    abuseCounters.set(sessionId, state);
  }
  return state;
}
function sanitizeMessageText(raw) {
  return raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, 1e3);
}
function checkChatMessageSafety(sessionId, text) {
  return checkMessageSafety(sessionId, text);
}
function checkMessageSafety(sessionId, text) {
  const state = getAbuseState(sessionId);
  const now = Date.now();
  if (now < state.cooldownUntil) {
    const secs = Math.ceil((state.cooldownUntil - now) / 1e3);
    return { ok: false, reason: `Slow down \u2014 messaging paused for ${secs}s due to rapid activity.` };
  }
  if (!text) return { ok: false, reason: "Message cannot be empty." };
  state.msgTimestamps = state.msgTimestamps.filter((t) => now - t < 6e4);
  const burst = state.msgTimestamps.filter((t) => now - t < 4e3).length;
  if (burst >= 6 || state.msgTimestamps.length >= 30) {
    state.abuseStrikes += 1;
    if (state.abuseStrikes >= 3) state.cooldownUntil = now + 2e4;
    return { ok: false, reason: "You are sending messages too quickly. Please wait a few seconds." };
  }
  const normalized = text.toLowerCase();
  state.recentTexts = state.recentTexts.filter((r) => now - r.at < 1e4);
  if (state.recentTexts.filter((r) => r.text === normalized).length >= 2) {
    return { ok: false, reason: "Duplicate spam message blocked. Please send a different message." };
  }
  if (/(.)\1{24,}/.test(text)) {
    return { ok: false, reason: "Repeated character spam is not allowed." };
  }
  if (SUSPICIOUS_URL_REGEX.test(text)) {
    state.abuseStrikes += 1;
    return { ok: false, reason: "That link was blocked by automated safety checks." };
  }
  if (SEVERE_ABUSE_REGEX.test(text)) {
    state.abuseStrikes += 2;
    if (state.abuseStrikes >= 2) state.cooldownUntil = now + 6e4;
    return { ok: false, reason: "Harmful or abusive content is not permitted in Anonymous Chat." };
  }
  state.msgTimestamps.push(now);
  state.recentTexts.push({ text: normalized, at: now });
  return { ok: true };
}
function checkJoinRateLimit(sessionId) {
  const state = getAbuseState(sessionId);
  const now = Date.now();
  state.joinTimestamps = state.joinTimestamps.filter((t) => now - t < 3e4);
  if (state.joinTimestamps.length >= 10) return false;
  state.joinTimestamps.push(now);
  return true;
}
var cachedCaps = null;
var lastCleanupAt = 0;
async function broadcastRealtimeEvent(topic, event, payload) {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) return { ok: false, status: null };
  const endpoint = `${url.replace(/\/+$/, "")}/realtime/v1/api/broadcast`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4e3);
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messages: [{ topic, event, payload }]
      }),
      signal: controller.signal
    });
    clearTimeout(timer);
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: null };
  }
}
async function checkSupabaseChatCapabilities(force = false) {
  if (!force && cachedCaps && Date.now() < cachedCaps.expiresAt) {
    return cachedCaps.value;
  }
  const configured = isSupabaseConfigured();
  const emptyTables = {
    anon_chat_sessions: false,
    anon_chat_rooms: false,
    anon_chat_messages: false,
    anon_chat_blocks: false,
    anon_chat_reports: false
  };
  if (!configured) {
    const val2 = {
      supabaseConfigured: false,
      supabaseSchemaReady: false,
      tables: emptyTables,
      realtimeColumnsReady: false,
      matchRpcReady: false,
      cleanupRpcReady: false,
      realtimeBroadcastOk: false,
      realtimeBroadcastStatus: null,
      missingMigration: "002_anonymous_chat.sql",
      checkedAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    cachedCaps = { value: val2, expiresAt: Date.now() + 3e4 };
    return val2;
  }
  const admin = await getSupabaseAdmin();
  const tableNames = Object.keys(emptyTables);
  const tableChecks = await Promise.all(
    tableNames.map(async (name) => {
      try {
        const { error } = await admin.from(name).select("created_at").limit(1);
        return [name, !error];
      } catch {
        return [name, false];
      }
    })
  );
  const tables = {};
  for (const [k, ok] of tableChecks) tables[k] = ok;
  const allTablesExist = Object.values(tables).every(Boolean);
  let realtimeColumnsReady = false;
  if (tables.anon_chat_sessions && tables.anon_chat_rooms) {
    try {
      const [sRes, rRes] = await Promise.all([
        admin.from("anon_chat_sessions").select("inbox_channel").limit(1),
        admin.from("anon_chat_rooms").select("channel_secret").limit(1)
      ]);
      realtimeColumnsReady = !sRes.error && !rRes.error;
    } catch {
      realtimeColumnsReady = false;
    }
  }
  let cleanupRpcReady = false;
  if (allTablesExist) {
    try {
      const { error } = await admin.rpc("cleanup_expired_anonymous_chat");
      cleanupRpcReady = !error;
    } catch {
      cleanupRpcReady = false;
    }
  }
  let matchRpcReady = false;
  if (allTablesExist) {
    try {
      const { data, error } = await admin.rpc("match_anonymous_chat_session", {
        p_session_id: "00000000-0000-0000-0000-000000000000",
        p_preferred_lang: "any"
      });
      matchRpcReady = !error && Array.isArray(data);
    } catch {
      matchRpcReady = false;
    }
  }
  const rtProbe = await broadcastRealtimeEvent(
    `iq-probe-${crypto2.randomBytes(6).toString("hex")}`,
    "iqraful:probe",
    { ts: Date.now() }
  );
  let missingMigration = null;
  if (!allTablesExist || !cleanupRpcReady || !matchRpcReady) {
    missingMigration = "002_anonymous_chat.sql";
  } else if (!realtimeColumnsReady) {
    missingMigration = "003_anonymous_chat_realtime.sql";
  }
  const val = {
    supabaseConfigured: true,
    supabaseSchemaReady: allTablesExist && matchRpcReady && cleanupRpcReady,
    tables,
    realtimeColumnsReady,
    matchRpcReady,
    cleanupRpcReady,
    realtimeBroadcastOk: rtProbe.ok,
    realtimeBroadcastStatus: rtProbe.status,
    missingMigration,
    checkedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  cachedCaps = { value: val, expiresAt: Date.now() + 6e4 };
  return val;
}
async function maybeCleanupExpiredSupabase() {
  const now = Date.now();
  if (now - lastCleanupAt < 25e3) return;
  lastCleanupAt = now;
  try {
    const admin = await getSupabaseAdmin();
    if (admin) await admin.rpc("cleanup_expired_anonymous_chat");
  } catch {
  }
}
var localSessions = /* @__PURE__ */ new Map();
var localRooms = /* @__PURE__ */ new Map();
var localBlocks = /* @__PURE__ */ new Map();
function sweepLocalState() {
  const now = Date.now();
  for (const [k, exp] of localBlocks.entries()) {
    if (exp <= now) localBlocks.delete(k);
  }
  for (const [sid, s] of localSessions.entries()) {
    if (now - s.createdAt > SESSION_TTL_MS || now - s.lastHeartbeat > STALE_CLEANUP_MS) {
      if (s.roomId) endLocalRoom(s.roomId);
      localSessions.delete(sid);
    }
  }
}
function isLocalBlocked(hashA, hashB) {
  const now = Date.now();
  const k1 = `${hashA}:${hashB}`;
  const k2 = `${hashB}:${hashA}`;
  const e1 = localBlocks.get(k1);
  if (e1 && e1 > now) return true;
  if (e1) localBlocks.delete(k1);
  const e2 = localBlocks.get(k2);
  if (e2 && e2 > now) return true;
  if (e2) localBlocks.delete(k2);
  return false;
}
function endLocalRoom(roomId) {
  const room = localRooms.get(roomId);
  if (!room) return;
  room.status = "ended";
  room.messages = [];
  for (const sid of [room.sessionA, room.sessionB]) {
    const s = localSessions.get(sid);
    if (s && s.roomId === roomId) {
      s.roomId = null;
      s.status = "idle";
      s.queuedAt = null;
    }
  }
  localRooms.delete(roomId);
}
async function getPublicChatConfig() {
  const caps = await checkSupabaseChatCapabilities(false);
  const supabaseUrl = process.env.SUPABASE_URL?.trim() || "";
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim() || "";
  const realtimeEnabled = Boolean(
    caps.supabaseConfigured && caps.supabaseSchemaReady && caps.realtimeBroadcastOk && supabaseUrl && supabaseAnonKey
  );
  return {
    realtimeEnabled,
    supabaseUrl: realtimeEnabled ? supabaseUrl : null,
    supabaseAnonKey: realtimeEnabled ? supabaseAnonKey : null,
    transport: realtimeEnabled ? "supabase_realtime" : caps.supabaseSchemaReady ? "supabase_http_sync" : "server_http_sync",
    backend: caps.supabaseSchemaReady ? "supabase_atomic" : "server_memory_fallback",
    supabaseConfigured: caps.supabaseConfigured,
    supabaseSchemaReady: caps.supabaseSchemaReady,
    realtimeBroadcastOk: caps.realtimeBroadcastOk,
    missingMigration: caps.missingMigration
  };
}
var STATS_CACHE_TTL_MS = 1e4;
var liveStatsCache = null;
var liveStatsInFlight = null;
async function getLiveStats() {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    if (liveStatsCache && liveStatsCache.expiresAt > Date.now()) {
      return liveStatsCache.data;
    }
    if (liveStatsInFlight) {
      return liveStatsInFlight;
    }
    liveStatsInFlight = (async () => {
      try {
        const admin = await getSupabaseAdmin();
        const activeCutoff = new Date(Date.now() - HEARTBEAT_ACTIVE_MS).toISOString();
        const [onlineRes, waitingRes, roomsRes] = await Promise.all([
          admin.from("anon_chat_sessions").select("id", { count: "exact", head: true }).gt("last_heartbeat", activeCutoff).neq("status", "ended"),
          admin.from("anon_chat_sessions").select("id", { count: "exact", head: true }).eq("status", "waiting").gt("last_heartbeat", activeCutoff),
          admin.from("anon_chat_rooms").select("id", { count: "exact", head: true }).eq("status", "active")
        ]);
        const result = {
          onlineCount: onlineRes.count ?? 0,
          waitingCount: waitingRes.count ?? 0,
          activeRooms: roomsRes.count ?? 0
        };
        liveStatsCache = { expiresAt: Date.now() + STATS_CACHE_TTL_MS, data: result };
        return result;
      } catch {
        return liveStatsCache?.data ?? { onlineCount: 0, waitingCount: 0, activeRooms: 0 };
      } finally {
        liveStatsInFlight = null;
      }
    })();
    return liveStatsInFlight;
  }
  sweepLocalState();
  const now = Date.now();
  let onlineCount = 0;
  let waitingCount = 0;
  for (const s of localSessions.values()) {
    if (now - s.lastHeartbeat <= HEARTBEAT_ACTIVE_MS && s.status !== "ended") {
      onlineCount++;
      if (s.status === "waiting") waitingCount++;
    }
  }
  return { onlineCount, waitingCount, activeRooms: localRooms.size };
}
async function getAnonChatStatus(forceProbe = false) {
  const caps = await checkSupabaseChatCapabilities(forceProbe);
  const stats = await getLiveStats();
  const realtimeEnabled = Boolean(caps.supabaseSchemaReady && caps.realtimeBroadcastOk);
  return {
    ...stats,
    backend: caps.supabaseSchemaReady ? "supabase_realtime_atomic" : "server_memory_fallback",
    transport: realtimeEnabled ? "supabase_realtime" : "http_sync",
    supabaseConfigured: caps.supabaseConfigured,
    supabaseChatReady: caps.supabaseSchemaReady,
    realtimeColumnsReady: caps.realtimeColumnsReady,
    realtimeBroadcastOk: caps.realtimeBroadcastOk,
    realtimeBroadcastStatus: caps.realtimeBroadcastStatus,
    matchRpcReady: caps.matchRpcReady,
    cleanupRpcReady: caps.cleanupRpcReady,
    missingMigration: caps.missingMigration,
    tables: caps.tables,
    checkedAt: caps.checkedAt
  };
}
async function initOrResumeSession(params) {
  const caps = await checkSupabaseChatCapabilities(false);
  const verifiedSid = verifySessionToken(params.sessionToken);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    void maybeCleanupExpiredSupabase();
    const admin = await getSupabaseAdmin();
    if (verifiedSid) {
      const { data: existing } = await admin.from("anon_chat_sessions").select("id, alias, country_code, country_label, preferred_language, status, current_room_id, inbox_channel").eq("id", verifiedSid).maybeSingle();
      if (existing && existing.status !== "ended") {
        const nowIso2 = (/* @__PURE__ */ new Date()).toISOString();
        const expiresIso2 = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        const [, synced] = await Promise.all([
          admin.from("anon_chat_sessions").update({ last_heartbeat: nowIso2, expires_at: expiresIso2 }).eq("id", verifiedSid),
          syncSessionState(verifiedSid, existing)
        ]);
        const inboxTopic = buildInboxTopic(existing.id, existing.inbox_channel);
        return {
          sessionToken: signSessionToken(existing.id),
          sessionId: existing.id,
          inboxChannel: inboxTopic,
          self: {
            alias: existing.alias,
            countryCode: existing.country_code,
            countryLabel: existing.country_label,
            language: existing.preferred_language
          },
          ...synced
        };
      }
    }
    const sid2 = crypto2.randomUUID();
    const deviceMaterial = params.deviceKey || crypto2.randomUUID();
    const alias = generateAlias();
    const inboxChannel2 = `iq-inbox-${randomSecretHex(24)}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const expiresIso = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    const baseRow = {
      id: sid2,
      client_hash: hashValue(`dev:${deviceMaterial}`),
      alias,
      country_code: params.country.code,
      country_label: params.country.label,
      preferred_language: params.preferredLanguage,
      status: "idle",
      current_room_id: null,
      queued_at: null,
      last_heartbeat: nowIso,
      expires_at: expiresIso
    };
    if (caps.realtimeColumnsReady) {
      baseRow.inbox_channel = inboxChannel2;
    }
    const { error } = await admin.from("anon_chat_sessions").insert(baseRow);
    if (error) {
      throw new Error("Could not initialize anonymous chat session.");
    }
    const stats2 = await getLiveStats();
    return {
      sessionToken: signSessionToken(sid2),
      sessionId: sid2,
      inboxChannel: caps.realtimeColumnsReady ? inboxChannel2 : buildInboxTopic(sid2, null),
      self: {
        alias,
        countryCode: params.country.code,
        countryLabel: params.country.label,
        language: params.preferredLanguage
      },
      status: "idle",
      roomId: null,
      channelName: null,
      partner: null,
      messages: [],
      stats: stats2
    };
  }
  sweepLocalState();
  if (verifiedSid && localSessions.has(verifiedSid)) {
    const existing = localSessions.get(verifiedSid);
    existing.lastHeartbeat = Date.now();
    const synced = await syncSessionState(existing.id);
    return {
      sessionToken: signSessionToken(existing.id),
      sessionId: existing.id,
      inboxChannel: existing.inboxChannel,
      self: {
        alias: existing.alias,
        countryCode: existing.countryCode,
        countryLabel: existing.countryLabel,
        language: existing.preferredLanguage
      },
      ...synced
    };
  }
  const sid = crypto2.randomUUID();
  const inboxChannel = `iq-inbox-${randomSecretHex(24)}`;
  const session = {
    id: sid,
    clientHash: hashValue(`dev:${params.deviceKey || crypto2.randomUUID()}`),
    alias: generateAlias(),
    countryCode: params.country.code,
    countryLabel: params.country.label,
    preferredLanguage: params.preferredLanguage,
    status: "idle",
    roomId: null,
    inboxChannel,
    queuedAt: null,
    lastHeartbeat: Date.now(),
    createdAt: Date.now(),
    msgTimestamps: [],
    recentTexts: [],
    abuseStrikes: 0,
    cooldownUntil: 0,
    joinTimestamps: []
  };
  localSessions.set(sid, session);
  const stats = await getLiveStats();
  return {
    sessionToken: signSessionToken(sid),
    sessionId: sid,
    inboxChannel,
    self: {
      alias: session.alias,
      countryCode: session.countryCode,
      countryLabel: session.countryLabel,
      language: session.preferredLanguage
    },
    status: "idle",
    roomId: null,
    channelName: null,
    partner: null,
    messages: [],
    stats
  };
}
async function syncSessionState(sessionId, preloadedSession) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const session2 = preloadedSession ? preloadedSession : (await admin.from("anon_chat_sessions").select("id, status, current_room_id, queued_at").eq("id", sessionId).maybeSingle()).data;
    if (!session2) {
      return {
        status: "ended",
        roomId: null,
        channelName: null,
        partner: null,
        messages: [],
        stats: await getLiveStats()
      };
    }
    const heartbeatPromise = preloadedSession ? Promise.resolve() : admin.from("anon_chat_sessions").update({
      last_heartbeat: (/* @__PURE__ */ new Date()).toISOString(),
      expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString()
    }).eq("id", sessionId);
    if (session2.status === "matched" && session2.current_room_id) {
      const [, roomRes] = await Promise.all([
        heartbeatPromise,
        admin.from("anon_chat_rooms").select("id, session_a, session_b, channel_secret, status").eq("id", session2.current_room_id).eq("status", "active").maybeSingle()
      ]);
      const room = roomRes.data;
      if (room) {
        const partnerId = room.session_a === sessionId ? room.session_b : room.session_a;
        const [partnerRes, msgsRes] = await Promise.all([
          admin.from("anon_chat_sessions").select("id, alias, country_code, country_label, preferred_language").eq("id", partnerId).maybeSingle(),
          admin.from("anon_chat_messages").select("id, sender_session, content, created_at").eq("room_id", room.id).order("created_at", { ascending: true }).limit(MAX_MESSAGES_IN_ROOM)
        ]);
        if (partnerRes.data) {
          const channelSecret = buildRoomSecretFallback(room.id, room.channel_secret);
          return {
            status: "matched",
            roomId: room.id,
            channelName: buildRoomTopic(room.id, channelSecret),
            partner: {
              alias: partnerRes.data.alias,
              countryCode: partnerRes.data.country_code,
              countryLabel: partnerRes.data.country_label,
              language: partnerRes.data.preferred_language
            },
            messages: (msgsRes.data ?? []).map((m) => ({
              id: m.id,
              sender: m.sender_session === sessionId ? "self" : "partner",
              content: m.content,
              createdAt: m.created_at
            })),
            stats: await getLiveStats()
          };
        }
      }
      await admin.from("anon_chat_sessions").update({ status: "idle", current_room_id: null }).eq("id", sessionId);
      return {
        status: "ended",
        roomId: null,
        channelName: null,
        partner: null,
        messages: [],
        stats: await getLiveStats()
      };
    }
    await heartbeatPromise;
    const queuedAtIso = session2.status === "waiting" ? session2.queued_at ?? null : null;
    const secondsWaiting = queuedAtIso && Number.isFinite(Date.parse(queuedAtIso)) ? Math.max(0, Math.floor((Date.now() - Date.parse(queuedAtIso)) / 1e3)) : 0;
    return {
      status: session2.status,
      roomId: null,
      channelName: null,
      partner: null,
      messages: [],
      queuedAt: queuedAtIso,
      secondsWaiting,
      aiFallbackAfterSec: 12,
      stats: await getLiveStats()
    };
  }
  const session = localSessions.get(sessionId);
  if (!session) {
    return {
      status: "ended",
      roomId: null,
      channelName: null,
      partner: null,
      messages: [],
      stats: await getLiveStats()
    };
  }
  session.lastHeartbeat = Date.now();
  if (session.status === "matched" && session.roomId) {
    const room = localRooms.get(session.roomId);
    if (room && room.status === "active") {
      const pid = room.sessionA === sessionId ? room.sessionB : room.sessionA;
      const partner = localSessions.get(pid);
      if (partner) {
        return {
          status: "matched",
          roomId: room.id,
          channelName: buildRoomTopic(room.id, room.channelSecret),
          partner: {
            alias: partner.alias,
            countryCode: partner.countryCode,
            countryLabel: partner.countryLabel,
            language: partner.preferredLanguage
          },
          messages: room.messages.map((m) => ({
            id: m.id,
            sender: m.senderSessionId === sessionId ? "self" : "partner",
            content: m.content,
            createdAt: m.createdAt
          })),
          stats: await getLiveStats()
        };
      }
    }
    session.roomId = null;
    session.status = "idle";
  }
  const localQueuedAtIso = session.status === "waiting" && session.queuedAt ? new Date(session.queuedAt).toISOString() : null;
  const localSecondsWaiting = session.status === "waiting" && session.queuedAt ? Math.max(0, Math.floor((Date.now() - session.queuedAt) / 1e3)) : 0;
  return {
    status: session.status,
    roomId: null,
    channelName: null,
    partner: null,
    messages: [],
    queuedAt: localQueuedAtIso,
    secondsWaiting: localSecondsWaiting,
    aiFallbackAfterSec: 12,
    stats: await getLiveStats()
  };
}
async function joinQueueAtomic(sessionId, preferredLanguage) {
  if (!checkJoinRateLimit(sessionId)) {
    throw new Error("RATE_LIMIT:Too many match requests. Please wait a few seconds.");
  }
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    void maybeCleanupExpiredSupabase();
    const admin = await getSupabaseAdmin();
    const { data: selfRow } = await admin.from("anon_chat_sessions").select("id, alias, country_code, country_label, preferred_language, inbox_channel").eq("id", sessionId).maybeSingle();
    if (!selfRow) {
      throw new Error("SESSION_EXPIRED:Your temporary chat session expired. Please start again.");
    }
    await admin.from("anon_chat_sessions").update({
      preferred_language: preferredLanguage,
      last_heartbeat: (/* @__PURE__ */ new Date()).toISOString(),
      expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString()
    }).eq("id", sessionId);
    const { data: rpcRows, error } = await admin.rpc("match_anonymous_chat_session", {
      p_session_id: sessionId,
      p_preferred_lang: preferredLanguage
    });
    if (error) {
      throw new Error("Unable to access matchmaking queue right now.");
    }
    const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    if (!row || !row.matched || !row.room_id) {
      const { data: qRow } = await admin.from("anon_chat_sessions").select("queued_at").eq("id", sessionId).maybeSingle();
      const queuedAtIso = qRow?.queued_at ?? (/* @__PURE__ */ new Date()).toISOString();
      const secondsWaiting = Number.isFinite(Date.parse(queuedAtIso)) ? Math.max(0, Math.floor((Date.now() - Date.parse(queuedAtIso)) / 1e3)) : 0;
      return {
        status: "waiting",
        roomId: null,
        channelName: null,
        partner: null,
        messages: [],
        queuedAt: queuedAtIso,
        secondsWaiting,
        aiFallbackAfterSec: 12,
        stats: await getLiveStats()
      };
    }
    let channelSecret2 = row.channel_secret || "";
    let partnerInbox = row.partner_inbox_channel || "";
    let partnerLang = row.partner_language || "any";
    if (!channelSecret2) {
      const { data: roomRow } = await admin.from("anon_chat_rooms").select("channel_secret").eq("id", row.room_id).maybeSingle();
      channelSecret2 = buildRoomSecretFallback(row.room_id, roomRow?.channel_secret ?? null);
    }
    if (!partnerInbox) {
      const { data: pRow } = await admin.from("anon_chat_sessions").select("inbox_channel, preferred_language").eq("id", row.partner_session_id).maybeSingle();
      partnerInbox = buildInboxTopic(row.partner_session_id, pRow?.inbox_channel ?? null);
      if (pRow?.preferred_language) partnerLang = pRow.preferred_language;
    }
    const channelName = buildRoomTopic(row.room_id, channelSecret2);
    const partnerPayload = {
      alias: row.partner_alias,
      countryCode: row.partner_country_code,
      countryLabel: row.partner_country_label,
      language: partnerLang,
      partnerType: "human"
    };
    const selfPayload = {
      alias: selfRow.alias,
      countryCode: selfRow.country_code,
      countryLabel: selfRow.country_label,
      language: preferredLanguage
    };
    void broadcastRealtimeEvent(partnerInbox, "chat:matched", {
      roomId: row.room_id,
      channelName,
      partner: selfPayload
    });
    const { data: msgs } = await admin.from("anon_chat_messages").select("id, sender_session, content, created_at").eq("room_id", row.room_id).order("created_at", { ascending: true }).limit(MAX_MESSAGES_IN_ROOM);
    return {
      status: "matched",
      roomId: row.room_id,
      channelName,
      partner: partnerPayload,
      messages: (msgs ?? []).map((m) => ({
        id: m.id,
        sender: m.sender_session === sessionId ? "self" : "partner",
        content: m.content,
        createdAt: m.created_at
      })),
      stats: await getLiveStats()
    };
  }
  sweepLocalState();
  const self = localSessions.get(sessionId);
  if (!self) {
    throw new Error("SESSION_EXPIRED:Your temporary chat session expired. Please start again.");
  }
  self.preferredLanguage = preferredLanguage;
  self.lastHeartbeat = Date.now();
  if (self.status === "matched" && self.roomId && localRooms.has(self.roomId)) {
    const synced = await syncSessionState(sessionId);
    return synced;
  }
  self.status = "waiting";
  self.queuedAt = self.queuedAt ?? Date.now();
  const candidates = Array.from(localSessions.values()).filter(
    (c) => c.id !== self.id && c.status === "waiting" && !c.roomId && Date.now() - c.lastHeartbeat <= HEARTBEAT_ACTIVE_MS && c.clientHash !== self.clientHash && !isLocalBlocked(self.clientHash, c.clientHash) && (preferredLanguage === "any" || c.preferredLanguage === "any" || c.preferredLanguage === preferredLanguage)
  );
  if (candidates.length === 0) {
    const queuedAtIso = new Date(self.queuedAt).toISOString();
    return {
      status: "waiting",
      roomId: null,
      channelName: null,
      partner: null,
      messages: [],
      queuedAt: queuedAtIso,
      secondsWaiting: Math.max(0, Math.floor((Date.now() - self.queuedAt) / 1e3)),
      aiFallbackAfterSec: 12,
      stats: await getLiveStats()
    };
  }
  candidates.sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0));
  const partner = candidates[0];
  const roomId = crypto2.randomUUID();
  const channelSecret = randomSecretHex(24);
  localRooms.set(roomId, {
    id: roomId,
    sessionA: self.id,
    sessionB: partner.id,
    channelSecret,
    status: "active",
    createdAt: Date.now(),
    messages: []
  });
  self.status = "matched";
  self.roomId = roomId;
  self.queuedAt = null;
  partner.status = "matched";
  partner.roomId = roomId;
  partner.queuedAt = null;
  return {
    status: "matched",
    roomId,
    channelName: buildRoomTopic(roomId, channelSecret),
    partner: {
      alias: partner.alias,
      countryCode: partner.countryCode,
      countryLabel: partner.countryLabel,
      language: partner.preferredLanguage,
      partnerType: "human"
    },
    messages: [],
    stats: await getLiveStats()
  };
}
async function cancelQueue(sessionId) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    await admin.from("anon_chat_sessions").update({ status: "idle", queued_at: null, last_heartbeat: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", sessionId).eq("status", "waiting");
    return { ok: true, stats: await getLiveStats() };
  }
  const s = localSessions.get(sessionId);
  if (s && s.status === "waiting") {
    s.status = "idle";
    s.queuedAt = null;
  }
  return { ok: true, stats: await getLiveStats() };
}
async function sendChatMessage(params) {
  const clean = sanitizeMessageText(params.content);
  const safety = checkMessageSafety(params.sessionId, clean);
  if (!safety.ok) {
    throw new Error(`WARNING:${safety.reason || "Message blocked by safety filter."}`);
  }
  const msgId = params.clientMsgId && /^[0-9a-f-]{36}$/i.test(params.clientMsgId) ? params.clientMsgId : crypto2.randomUUID();
  const createdAt = (/* @__PURE__ */ new Date()).toISOString();
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data: session2 } = await admin.from("anon_chat_sessions").select("id, status, current_room_id").eq("id", params.sessionId).maybeSingle();
    if (!session2 || session2.status !== "matched" || !session2.current_room_id) {
      throw new Error("NOT_MATCHED:You are not connected to a partner right now.");
    }
    const { data: room2 } = await admin.from("anon_chat_rooms").select("id, session_a, session_b, channel_secret, status").eq("id", session2.current_room_id).eq("status", "active").maybeSingle();
    if (!room2 || room2.session_a !== params.sessionId && room2.session_b !== params.sessionId) {
      await admin.from("anon_chat_sessions").update({ status: "idle", current_room_id: null }).eq("id", params.sessionId);
      throw new Error("ROOM_ENDED:Your partner has left the chat.");
    }
    const { error: insertErr } = await admin.from("anon_chat_messages").upsert(
      {
        id: msgId,
        room_id: room2.id,
        sender_session: params.sessionId,
        content: clean,
        created_at: createdAt
      },
      { onConflict: "id", ignoreDuplicates: true }
    );
    if (insertErr) {
      throw new Error("Failed to deliver message.");
    }
    const channelSecret = buildRoomSecretFallback(room2.id, room2.channel_secret);
    const topic = buildRoomTopic(room2.id, channelSecret);
    const senderTag = crypto2.createHmac("sha256", channelSecret).update(params.sessionId).digest("hex").slice(0, 16);
    void admin.from("anon_chat_sessions").update({ last_heartbeat: createdAt }).eq("id", params.sessionId);
    void broadcastRealtimeEvent(topic, "message:new", {
      roomId: room2.id,
      id: msgId,
      senderTag,
      content: clean,
      createdAt
    });
    return {
      ok: true,
      message: { id: msgId, sender: "self", content: clean, createdAt },
      senderTag
    };
  }
  const session = localSessions.get(params.sessionId);
  if (!session || session.status !== "matched" || !session.roomId) {
    throw new Error("NOT_MATCHED:You are not connected to a partner right now.");
  }
  const room = localRooms.get(session.roomId);
  if (!room || room.status !== "active") {
    throw new Error("ROOM_ENDED:Your partner has left the chat.");
  }
  if (!room.messages.some((m) => m.id === msgId)) {
    room.messages.push({ id: msgId, senderSessionId: params.sessionId, content: clean, createdAt });
    if (room.messages.length > MAX_MESSAGES_IN_ROOM) {
      room.messages.splice(0, room.messages.length - MAX_MESSAGES_IN_ROOM);
    }
  }
  return {
    ok: true,
    message: { id: msgId, sender: "self", content: clean, createdAt },
    senderTag: ""
  };
}
async function broadcastTyping(sessionId, isTyping) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (!caps.supabaseSchemaReady || !isSupabaseConfigured()) return { ok: true };
  const admin = await getSupabaseAdmin();
  const { data: session } = await admin.from("anon_chat_sessions").select("current_room_id, status").eq("id", sessionId).maybeSingle();
  if (!session || session.status !== "matched" || !session.current_room_id) return { ok: false };
  const { data: room } = await admin.from("anon_chat_rooms").select("id, channel_secret, session_a, session_b, status").eq("id", session.current_room_id).eq("status", "active").maybeSingle();
  if (!room || room.session_a !== sessionId && room.session_b !== sessionId) return { ok: false };
  const channelSecret = buildRoomSecretFallback(room.id, room.channel_secret);
  const senderTag = crypto2.createHmac("sha256", channelSecret).update(sessionId).digest("hex").slice(0, 16);
  await broadcastRealtimeEvent(buildRoomTopic(room.id, channelSecret), "partner:typing", {
    senderTag,
    isTyping: Boolean(isTyping)
  });
  return { ok: true };
}
async function endActiveRoom(sessionId, reason) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data: session2 } = await admin.from("anon_chat_sessions").select("id, current_room_id").eq("id", sessionId).maybeSingle();
    if (!session2 || !session2.current_room_id) {
      await admin.from("anon_chat_sessions").update({ status: reason === "left" ? "ended" : "idle", queued_at: null }).eq("id", sessionId);
      return { ended: false, partnerHash: null, roomId: null };
    }
    const roomId2 = session2.current_room_id;
    const { data: room } = await admin.from("anon_chat_rooms").select("id, session_a, session_b, channel_secret, status").eq("id", roomId2).maybeSingle();
    let partnerHash2 = null;
    if (room) {
      const partnerId = room.session_a === sessionId ? room.session_b : room.session_a;
      const { data: partnerRow } = await admin.from("anon_chat_sessions").select("client_hash").eq("id", partnerId).maybeSingle();
      partnerHash2 = partnerRow?.client_hash ?? null;
      await admin.from("anon_chat_messages").delete().eq("room_id", roomId2);
      await admin.from("anon_chat_rooms").delete().eq("id", roomId2);
      await admin.from("anon_chat_sessions").update({ status: "idle", current_room_id: null, queued_at: null }).in("id", [room.session_a, room.session_b]);
      const channelSecret = buildRoomSecretFallback(room.id, room.channel_secret);
      const senderTag = crypto2.createHmac("sha256", channelSecret).update(sessionId).digest("hex").slice(0, 16);
      await broadcastRealtimeEvent(buildRoomTopic(room.id, channelSecret), "partner:left", {
        roomId: room.id,
        reason,
        senderTag
      });
    }
    if (reason === "left") {
      await admin.from("anon_chat_sessions").delete().eq("id", sessionId);
    }
    return { ended: true, partnerHash: partnerHash2, roomId: roomId2 };
  }
  const session = localSessions.get(sessionId);
  if (!session) return { ended: false, partnerHash: null, roomId: null };
  let partnerHash = null;
  const roomId = session.roomId;
  if (roomId) {
    const room = localRooms.get(roomId);
    if (room) {
      const pid = room.sessionA === sessionId ? room.sessionB : room.sessionA;
      partnerHash = localSessions.get(pid)?.clientHash ?? null;
    }
    endLocalRoom(roomId);
  }
  if (reason === "left") localSessions.delete(sessionId);
  return { ended: Boolean(roomId), partnerHash, roomId };
}
async function blockPartnerAndEnd(sessionId) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data: self2 } = await admin.from("anon_chat_sessions").select("client_hash").eq("id", sessionId).maybeSingle();
    const ended2 = await endActiveRoom(sessionId, "blocked");
    if (self2?.client_hash && ended2.partnerHash) {
      await admin.from("anon_chat_blocks").upsert({
        blocker_hash: self2.client_hash,
        blocked_hash: ended2.partnerHash,
        expires_at: new Date(Date.now() + BLOCK_TTL_MS).toISOString()
      });
    }
    return { ok: true, message: "User blocked for 24 hours. You will not be matched with them again." };
  }
  const self = localSessions.get(sessionId);
  const ended = await endActiveRoom(sessionId, "blocked");
  if (self && ended.partnerHash) {
    localBlocks.set(`${self.clientHash}:${ended.partnerHash}`, Date.now() + BLOCK_TTL_MS);
  }
  return { ok: true, message: "User blocked for 24 hours. You will not be matched with them again." };
}
async function reportPartner(params) {
  const caps = await checkSupabaseChatCapabilities(false);
  const cleanDetails = params.details.trim().slice(0, 500);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data: self } = await admin.from("anon_chat_sessions").select("client_hash, current_room_id").eq("id", params.sessionId).maybeSingle();
    let reportedHash = "unknown";
    let roomId = self?.current_room_id ?? null;
    if (roomId) {
      const { data: room } = await admin.from("anon_chat_rooms").select("session_a, session_b").eq("id", roomId).maybeSingle();
      if (room) {
        const pid = room.session_a === params.sessionId ? room.session_b : room.session_a;
        const { data: pRow } = await admin.from("anon_chat_sessions").select("client_hash").eq("id", pid).maybeSingle();
        if (pRow?.client_hash) reportedHash = pRow.client_hash;
      }
    }
    await admin.from("anon_chat_reports").insert({
      room_id: roomId,
      reporter_hash: self?.client_hash ?? "unknown",
      reported_hash: reportedHash,
      reason: params.reason,
      details: cleanDetails
    });
    if (params.alsoBlock) {
      if (self?.client_hash && reportedHash !== "unknown") {
        await admin.from("anon_chat_blocks").upsert({
          blocker_hash: self.client_hash,
          blocked_hash: reportedHash,
          expires_at: new Date(Date.now() + BLOCK_TTL_MS).toISOString()
        });
      }
      await endActiveRoom(params.sessionId, "blocked");
    }
    return {
      ok: true,
      message: params.alsoBlock ? "Report submitted and user blocked. Thank you for helping keep Iqraful safe." : "Report submitted anonymously. Thank you for helping keep Iqraful safe."
    };
  }
  if (params.alsoBlock) {
    await blockPartnerAndEnd(params.sessionId);
  }
  return {
    ok: true,
    message: params.alsoBlock ? "Report submitted and user blocked. Thank you for helping keep Iqraful safe." : "Report submitted anonymously. Thank you for helping keep Iqraful safe."
  };
}
function computeSenderTag(channelName, sessionId) {
  const secret = channelName.slice(8 + 36 + 1);
  if (!secret) return "";
  return crypto2.createHmac("sha256", secret).update(sessionId).digest("hex").slice(0, 16);
}

// server/lib/anonChatHybrid.ts
import crypto3 from "crypto";

// server/lib/aiDiagnostics.ts
var MAX_DIAGNOSTIC_ENTRIES = 40;
var recentDiagnostics = [];
function sanitizeNote(input) {
  if (!input) return void 0;
  const cleaned = input.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]").replace(/(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*[^\s,;'"&]+/gi, "$1=[REDACTED]").replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]").replace(/sk-[0-9A-Za-z_-]{16,}/g, "[REDACTED_KEY]").replace(/gsk_[0-9A-Za-z_-]{16,}/g, "[REDACTED_KEY]").replace(/\s+/g, " ").trim();
  return cleaned ? cleaned.slice(0, 180) : void 0;
}
function logAiDiagnostic(entry) {
  const safe = {
    timestamp: (/* @__PURE__ */ new Date()).toISOString(),
    provider: entry.provider,
    model: entry.model || "unknown",
    requestSource: entry.requestSource,
    httpStatus: entry.httpStatus,
    classification: entry.classification,
    durationMs: Math.max(0, Math.round(entry.durationMs)),
    ok: entry.ok,
    fallbackUsed: entry.fallbackUsed,
    note: sanitizeNote(entry.note)
  };
  recentDiagnostics.unshift(safe);
  if (recentDiagnostics.length > MAX_DIAGNOSTIC_ENTRIES) {
    recentDiagnostics.length = MAX_DIAGNOSTIC_ENTRIES;
  }
  const line = JSON.stringify({ event: "ai_provider_call", ...safe });
  if (safe.ok) {
    console.info(line);
  } else {
    console.warn(line);
  }
}
function getRecentAiDiagnostics() {
  return recentDiagnostics.slice(0, MAX_DIAGNOSTIC_ENTRIES);
}
var CooldownSkipError = class extends Error {
  constructor(providerLabel, retryAfterMs) {
    const secs = Math.max(1, Math.ceil(retryAfterMs / 1e3));
    super(`${providerLabel} is temporarily paused by local circuit breaker (${secs}s remaining).`);
    this.isCooldownSkip = true;
    this.httpStatus = 0;
    this.classification = "cooldown_skipped";
    this.name = "CooldownSkipError";
    this.retryAfterMs = retryAfterMs;
  }
};
function parseRetryAfterMs(headerVal) {
  if (!headerVal) return void 0;
  const numeric = Number(headerVal.trim());
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(numeric * 1e3, 10 * 6e4);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(dateMs - Date.now(), 10 * 6e4);
  }
  return void 0;
}
function extractExplicitHttpStatus(err, rawMessage) {
  const e = err;
  const numericCandidates = [
    e?.status,
    e?.statusCode,
    e?.response?.status,
    e?.error?.code,
    typeof e?.code === "number" ? e.code : void 0
  ];
  for (const val of numericCandidates) {
    if (typeof val === "number" && val >= 400 && val <= 599) {
      return val;
    }
  }
  const anchored = rawMessage.match(/(?:\bHTTP\s*|\bstatus\s*[:=]?\s*|\"code\"\s*:\s*)(400|401|402|403|404|429|500|502|503|504)\b/i);
  if (anchored) return Number(anchored[1]);
  return 0;
}
function classifyAiError(err) {
  if (err instanceof CooldownSkipError || typeof err === "object" && err !== null && "isCooldownSkip" in err && err.isCooldownSkip === true) {
    const retryAfterMs = err.retryAfterMs ?? 0;
    const secs = Math.max(1, Math.ceil(retryAfterMs / 1e3));
    return {
      httpStatus: 0,
      classification: "cooldown_skipped",
      retryAfterMs,
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: true,
      summary: `Skipped locally during cooldown (${secs}s remaining; provider was not called).`
    };
  }
  const e = err;
  const raw = e instanceof Error ? e.message : String(e?.message ?? err ?? "Unknown provider error");
  const lower = raw.toLowerCase();
  const status = extractExplicitHttpStatus(err, raw);
  const codeStr = typeof e?.code === "string" ? e.code.toLowerCase() : "";
  if (lower.includes("is not configured")) {
    return {
      httpStatus: 503,
      classification: "unconfigured",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "API key is not configured."
    };
  }
  if (e?.name === "AbortError" || lower.includes("timeout after") || lower.includes("timed out") || lower.includes("request aborted") || status === 504) {
    return {
      httpStatus: status === 504 ? 504 : 504,
      classification: "timeout",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Request timed out before provider responded."
    };
  }
  if (codeStr === "enotfound" || codeStr === "econnreset" || codeStr === "econnrefused" || codeStr === "eai_again" || codeStr === "etimedout" || lower.includes("fetch failed") || lower.includes("network error") || lower.includes("socket hang up") || lower.includes("enotfound") || lower.includes("econnreset")) {
    return {
      httpStatus: 0,
      classification: "network_error",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Network error while reaching provider."
    };
  }
  if (status === 401 || status === 403 || lower.includes("api key not valid") || lower.includes("invalid api key") || lower.includes("unauthorized") || lower.includes("permission_denied") || lower.includes("authentication failed")) {
    return {
      httpStatus: status || 401,
      classification: "auth_error",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: `Authentication failed (HTTP ${status || 401}). Check provider API key.`
    };
  }
  if (status === 404 || lower.includes("model not found") || lower.includes("does not exist") || lower.includes("decommissioned") || lower.includes("not supported for") || lower.includes("model_not_found")) {
    return {
      httpStatus: status || 404,
      classification: "model_unavailable",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: `Requested model is unavailable (HTTP ${status || 404}).`
    };
  }
  const hasExplicitQuotaEvidence = status === 402 || lower.includes("insufficient credits") || lower.includes("insufficient_quota") || lower.includes("exceeded your current quota") || lower.includes("billing") || lower.includes("payment required") || lower.includes("daily quota") || lower.includes("free-models-per-day") || lower.includes("resource_exhausted") && (lower.includes("quota") || lower.includes("billing") || lower.includes("limit: 0"));
  if (hasExplicitQuotaEvidence) {
    return {
      httpStatus: status === 402 ? 402 : status || 429,
      classification: "insufficient_quota",
      retryAfterMs: e?.retryAfterMs,
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: `Insufficient quota or credits (HTTP ${status === 402 ? 402 : status || 429}).`
    };
  }
  if (status === 429 || lower.includes("rate limit") || lower.includes("rate_limit") || lower.includes("too many requests") || lower.includes("resource_exhausted")) {
    return {
      httpStatus: 429,
      classification: "rate_limit",
      retryAfterMs: e?.retryAfterMs,
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Temporary rate limit reached (HTTP 429)."
    };
  }
  if (status === 400 || lower.includes("invalid_argument")) {
    return {
      httpStatus: 400,
      classification: "bad_request",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Provider rejected request parameters (HTTP 400)."
    };
  }
  if (status >= 500 || lower.includes("overloaded") || lower.includes("service unavailable")) {
    return {
      httpStatus: status || 503,
      classification: "server_error",
      retryableSameProvider: true,
      failover: true,
      isCooldownSkip: false,
      summary: `Temporary provider server error (HTTP ${status || 503}).`
    };
  }
  return {
    httpStatus: status || 502,
    classification: "unknown",
    retryableSameProvider: false,
    failover: true,
    isCooldownSkip: false,
    summary: status ? `Provider request failed (HTTP ${status}).` : "Provider request failed."
  };
}

// server/lib/language.ts
var SUPPORTED_LANGUAGES = ["en", "bn", "ar", "hi", "ur"];
var LANG_NAMES = {
  en: "English",
  bn: "Bengali (\u09AC\u09BE\u0982\u09B2\u09BE)",
  ar: "Arabic (\u0627\u0644\u0639\u0631\u0628\u064A\u0629)",
  hi: "Hindi (\u0939\u093F\u0928\u094D\u0926\u0940)",
  ur: "Urdu (\u0627\u0631\u062F\u0648)"
};
var BENGALI_CHAR_RE = /[\u0980-\u09FF]/g;
var DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/g;
var ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
var URDU_SPECIFIC_RE = /[\u0679\u0688\u0691\u06BA\u06D2\u06C1\u06C2\u067E\u0686\u0698\u06AF\u06A9]/g;
var LATIN_CHAR_RE = /[A-Za-z]/g;
function normalizeQueryUnicode(text) {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}
function sanitizeSupportedLanguage(raw) {
  if (raw && SUPPORTED_LANGUAGES.includes(raw)) {
    return raw;
  }
  return "en";
}
function hasBengaliScript(text) {
  return /[\u0980-\u09FF]/.test(text);
}
function detectExplicitTargetLanguage(text) {
  const lower = text.toLowerCase();
  if (/ইংরেজিতে\s*(অনুবাদ|লিখুন|লেখো|লেখ|বলুন|বলো|দাও|করুন|করো)|english[- ]?এ\s*অনুবাদ|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+english|in\s+english\s+please/i.test(
    text
  )) {
    return "en";
  }
  if (/বাংলায়\s*(অনুবাদ|লিখুন|লেখো|লেখ|বলুন|বলো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+(?:bengali|bangla)/i.test(
    text
  )) {
    return "bn";
  }
  if (/আরবিতে\s*(অনুবাদ|লিখুন|লেখো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+arabic/i.test(
    text
  )) {
    return "ar";
  }
  if (/হিন্দিতে\s*(অনুবাদ|লিখুন|লেখো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+hindi/i.test(
    text
  )) {
    return "hi";
  }
  if (/উর্দুতে\s*(অনুবাদ|লিখুন|লেখো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+urdu/i.test(
    text
  )) {
    return "ur";
  }
  if (/\btransliterate\b|রোমান\s*হরফে|ইংরেজি\s*উচ্চারণে/i.test(lower)) {
    return void 0;
  }
  return void 0;
}
function detectTextLanguage(rawText, fallbackLang = "en") {
  const text = normalizeQueryUnicode(rawText || "");
  const bengaliCharCount = (text.match(BENGALI_CHAR_RE) ?? []).length;
  const devanagariCharCount = (text.match(DEVANAGARI_CHAR_RE) ?? []).length;
  const arabicCharCount = (text.match(ARABIC_CHAR_RE) ?? []).length;
  const urduSpecificCount = (text.match(URDU_SPECIFIC_RE) ?? []).length;
  const latinCharCount = (text.match(LATIN_CHAR_RE) ?? []).length;
  const totalAlpha = bengaliCharCount + devanagariCharCount + arabicCharCount + latinCharCount;
  const explicitTargetLanguage = detectExplicitTargetLanguage(text);
  const base = {
    bengaliCharCount,
    latinCharCount,
    hasBengaliScript: bengaliCharCount > 0,
    hasLatinScript: latinCharCount > 0,
    explicitTargetLanguage
  };
  if (totalAlpha === 0) {
    return {
      ...base,
      language: fallbackLang,
      confidence: "low",
      isMixedScript: false,
      detectedFrom: "ui_fallback"
    };
  }
  const bnRatio = bengaliCharCount / totalAlpha;
  const hiRatio = devanagariCharCount / totalAlpha;
  const arRatio = arabicCharCount / totalAlpha;
  if (bengaliCharCount >= 4 || bengaliCharCount >= 2 && bnRatio >= 0.15) {
    const isMixedScript = latinCharCount >= 2;
    return {
      ...base,
      language: "bn",
      confidence: bnRatio >= 0.45 ? "high" : "medium",
      isMixedScript,
      detectedFrom: "script"
    };
  }
  if (devanagariCharCount >= 3 || devanagariCharCount >= 2 && hiRatio >= 0.2) {
    return {
      ...base,
      language: "hi",
      confidence: hiRatio >= 0.45 ? "high" : "medium",
      isMixedScript: latinCharCount >= 2,
      detectedFrom: "script"
    };
  }
  if (arabicCharCount >= 3 || arabicCharCount >= 2 && arRatio >= 0.2) {
    const isUrdu = urduSpecificCount >= 1 || fallbackLang === "ur";
    return {
      ...base,
      language: isUrdu ? "ur" : "ar",
      confidence: arRatio >= 0.45 ? "high" : "medium",
      isMixedScript: latinCharCount >= 2,
      detectedFrom: "script"
    };
  }
  if (latinCharCount >= 3) {
    return {
      ...base,
      language: "en",
      confidence: latinCharCount >= 8 ? "high" : "medium",
      isMixedScript: false,
      detectedFrom: "script"
    };
  }
  return {
    ...base,
    language: fallbackLang,
    confidence: "low",
    isMixedScript: bengaliCharCount > 0 && latinCharCount > 0,
    detectedFrom: "ui_fallback"
  };
}
function resolveResponseLanguage(params) {
  const uiLang = sanitizeSupportedLanguage(params.uiLanguage);
  const query = normalizeQueryUnicode(params.query ?? "");
  if (query.length > 0) {
    const qDet = detectTextLanguage(query, uiLang);
    if (qDet.detectedFrom === "script" && qDet.language !== "en") {
      return qDet;
    }
    if (params.documentText && params.documentText.trim().length > 0) {
      const sample = params.documentText.slice(0, 2500);
      const docDet = detectTextLanguage(sample, uiLang);
      if (docDet.detectedFrom === "script" && docDet.language !== "en") {
        return {
          ...docDet,
          explicitTargetLanguage: qDet.explicitTargetLanguage,
          detectedFrom: "document"
        };
      }
    }
    if (qDet.detectedFrom === "script" && qDet.language === "en") {
      if (query.split(/\s+/).length <= 3 && params.history?.length) {
        const lastUser = [...params.history].reverse().find((m) => m.role === "user");
        if (lastUser) {
          const histDet = detectTextLanguage(lastUser.content, uiLang);
          if (histDet.detectedFrom === "script" && histDet.language !== "en") {
            return {
              ...histDet,
              explicitTargetLanguage: qDet.explicitTargetLanguage,
              detectedFrom: "history"
            };
          }
        }
      }
      return qDet;
    }
  }
  if (params.documentText && params.documentText.trim().length > 0) {
    const sample = params.documentText.slice(0, 2500);
    const docDet = detectTextLanguage(sample, uiLang);
    if (docDet.detectedFrom === "script") {
      return {
        ...docDet,
        detectedFrom: "document"
      };
    }
  }
  if (params.history?.length) {
    const lastUser = [...params.history].reverse().find((m) => m.role === "user");
    if (lastUser) {
      const histDet = detectTextLanguage(lastUser.content, uiLang);
      if (histDet.detectedFrom === "script") {
        return {
          ...histDet,
          detectedFrom: "history"
        };
      }
    }
  }
  return {
    language: uiLang,
    confidence: "low",
    isMixedScript: false,
    hasBengaliScript: uiLang === "bn",
    hasLatinScript: uiLang === "en",
    bengaliCharCount: 0,
    latinCharCount: 0,
    detectedFrom: "ui_fallback"
  };
}
function buildLanguagePolicyInstruction(detection) {
  const effectiveLang = detection.explicitTargetLanguage ?? detection.language;
  const langName = LANG_NAMES[effectiveLang];
  if (effectiveLang === "bn") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Bengali (\u09AC\u09BE\u0982\u09B2\u09BE, code: bn).",
      "- Respond in natural, fluent, grammatically correct Bangladeshi Bengali (\u09AA\u09CD\u09B0\u09AE\u09BF\u09A4 \u09AC\u09BE\u0982\u09B2\u09BE\u09A6\u09C7\u09B6\u09C7\u09B0 \u09AC\u09BE\u0982\u09B2\u09BE) using Bengali Unicode script.",
      "- NEVER transliterate Bengali words into English/Latin letters (e.g., never output Banglish like 'Bangladesher itihas') unless the user explicitly requests transliteration.",
      "- NEVER switch to English just because retrieved web snippets or sources are in English \u2014 synthesize and explain them clearly in natural Bengali.",
      "- Preserve the user's original Bengali query intent, spelling variations (such as \u0995\u09BF/\u0995\u09C0, \u09AD\u09BE\u09B2/\u09AD\u09BE\u09B2\u09CB, \u098F\u0996\u09A8\u0993/\u098F\u0996\u09A8\u09CB), and colloquial Bangladeshi expressions.",
      "- Understand mixed Bengali-English queries accurately; avoid unnecessary English words, keeping technical terms in English (e.g., AI, API, PDF, CPU) only when natural or helpful.",
      "- Preserve this Bengali language context across all follow-up turns and fallback AI providers.",
      detection.isMixedScript ? "- The user wrote a mixed Bengali-English query: understand both parts seamlessly and write the main answer in natural Bengali." : ""
    ].filter(Boolean).join("\n");
  }
  if (detection.explicitTargetLanguage && detection.explicitTargetLanguage !== detection.language) {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      `- The user asked in ${LANG_NAMES[detection.language]} and explicitly requested output in ${langName}.`,
      `- Provide the requested content accurately in ${langName} using native script, without garbled transliteration.`
    ].join("\n");
  }
  if (effectiveLang === "ar") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Arabic (\u0627\u0644\u0639\u0631\u0628\u064A\u0629, code: ar).",
      "- Respond naturally in clear Modern Standard Arabic using Arabic Unicode script. Never transliterate into Latin letters or switch to English unnecessarily."
    ].join("\n");
  }
  if (effectiveLang === "hi") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Hindi (\u0939\u093F\u0928\u094D\u0926\u0940, code: hi).",
      "- Respond naturally in clear, grammatically correct Hindi using Devanagari script. Never transliterate into Latin letters or switch to English unnecessarily."
    ].join("\n");
  }
  if (effectiveLang === "ur") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Urdu (\u0627\u0631\u062F\u0648, code: ur).",
      "- Respond naturally in clear, fluent Urdu using Urdu Nastaliq/Arabic Unicode script. Never transliterate into Latin letters or switch to English unnecessarily."
    ].join("\n");
  }
  return [
    "LANGUAGE POLICY (MANDATORY):",
    "- Respond in clear, natural English matching the user's query language.",
    "- Never translate or alter the user's quoted non-English terms or proper nouns into garbled transliterations."
  ].join("\n");
}
function buildLiveVoiceLanguagePolicy(language) {
  if (language === "bn") {
    return [
      "Speak in natural, warm, fluent Bangladeshi Bengali (\u09AA\u09CD\u09B0\u09AE\u09BF\u09A4 \u09AC\u09BE\u0982\u09B2\u09BE\u09A6\u09C7\u09B6\u09C7\u09B0 \u09AC\u09BE\u0982\u09B2\u09BE).",
      "Recognize spoken Bengali accurately and keep transcripts in original Bengali Unicode script \u2014 never transliterate Bengali into English letters.",
      "If the user speaks in English, Arabic, Hindi, or Urdu, naturally switch to match the language the user actually spoke."
    ].join(" ");
  }
  return [
    `Default to natural spoken ${LANG_NAMES[language]}, and always match the language the user actually speaks.`,
    "Preserve original native Unicode script in transcripts (especially for Bengali, Arabic, Hindi, and Urdu) without transliterating into English letters."
  ].join(" ");
}
var BN_STOP_WORDS = /* @__PURE__ */ new Set([
  "\u0995\u09C0",
  "\u0995\u09BF",
  "\u0995\u09C7",
  "\u0995\u09BE\u0995\u09C7",
  "\u0995\u09BE\u09B0",
  "\u0995\u09CB\u09A5\u09BE\u09AF\u09BC",
  "\u0995\u09CB\u09A5\u09BE\u09DF",
  "\u0995\u0996\u09A8",
  "\u0995\u09C7\u09A8",
  "\u0995\u09C0\u09AD\u09BE\u09AC\u09C7",
  "\u0995\u09BF\u09AD\u09BE\u09AC\u09C7",
  "\u0995\u09C7\u09AE\u09A8",
  "\u0995\u09A4",
  "\u0995\u09CB\u09A8",
  "\u0995\u09CB\u09A8\u099F\u09BF",
  "\u098F\u09AC\u0982",
  "\u0993",
  "\u09AC\u09BE",
  "\u0986\u09B0",
  "\u0995\u09BF\u09A8\u09CD\u09A4\u09C1",
  "\u09A4\u09AC\u09C7",
  "\u09AF\u09A6\u09BF",
  "\u098F\u0987",
  "\u0993\u0987",
  "\u09B8\u09C7\u0987",
  "\u098F\u099F\u09BE",
  "\u09B8\u09C7\u099F\u09BE",
  "\u098F\u099F\u09BF",
  "\u09B8\u09C7\u099F\u09BF",
  "\u09A4\u09BE\u09B0",
  "\u09A4\u09BE\u09A6\u09C7\u09B0",
  "\u0986\u09AE\u09BE\u09B0",
  "\u0986\u09AE\u09BE\u09A6\u09C7\u09B0",
  "\u09A4\u09CB\u09AE\u09BE\u09B0",
  "\u0986\u09AA\u09A8\u09BE\u09B0",
  "\u099C\u09A8\u09CD\u09AF",
  "\u09B8\u09AE\u09CD\u09AA\u09B0\u09CD\u0995\u09C7",
  "\u09AC\u09BF\u09B7\u09AF\u09BC\u09C7",
  "\u09AC\u09BF\u09B7\u09DF\u09C7",
  "\u09AC\u09BF\u09B8\u09CD\u09A4\u09BE\u09B0\u09BF\u09A4",
  "\u09AC\u09B2\u09CB",
  "\u09AC\u09B2\u09C1\u09A8",
  "\u09A6\u09BE\u0993",
  "\u09A6\u09BF\u09A8",
  "\u0996\u09C1\u0981\u099C\u09C7",
  "\u09A6\u09C7\u0996\u09BE\u0993",
  "\u09A6\u09C7\u0996\u09BE\u09A8",
  "\u0995\u09B0\u09CB",
  "\u0995\u09B0\u09C1\u09A8",
  "\u0995\u09B0\u09C7",
  "\u09B9\u09AF\u09BC",
  "\u09B9\u09DF",
  "\u09B9\u09AC\u09C7",
  "\u09B9\u099A\u09CD\u099B\u09C7",
  "\u0986\u099B\u09C7",
  "\u099B\u09BF\u09B2",
  "\u09AD\u09BE\u09B2\u09CB",
  "\u09AD\u09BE\u09B2",
  "\u0995\u09BF\u099B\u09C1",
  "\u098F\u0995\u099F\u09BE",
  "\u098F\u0995\u099F\u09BF",
  "\u09B8\u09AC",
  "\u0996\u09C1\u09AC",
  "\u09B8\u09B9\u099C",
  "\u09AD\u09BE\u09B7\u09BE\u09AF\u09BC",
  "\u09AD\u09BE\u09B7\u09BE\u09DF",
  "\u09AC\u09C1\u099D\u09BF\u09AF\u09BC\u09C7",
  "\u09AC\u09C1\u099D\u09BF\u09DF\u09C7",
  "\u09B2\u09BF\u0996\u09C7",
  "\u099C\u09BE\u09A8\u09BE\u0993",
  "\u099C\u09BE\u09A8\u09BE\u09A8",
  "\u09AA\u09CD\u09B2\u09BF\u099C",
  "\u09A6\u09AF\u09BC\u09BE",
  "\u09A6\u09DF\u09BE"
]);
var BN_TO_EN_PHRASES = [
  [/স্বাধীনতা\s*যুদ্ধ|মুক্তিযুদ্ধ/g, "Liberation War 1971"],
  [/কৃত্রিম\s*বুদ্ধিমত্তা/g, "artificial intelligence"],
  [/মেশিন\s*লার্নিং/g, "machine learning"],
  [/জলবায়ু\s*পরিবর্তন|জলবায়ু\s*পরিবর্তন/g, "climate change"],
  [/নবায়নযোগ্য\s*শক্তি|নবায়নযোগ্য\s*শক্তি/g, "renewable energy"],
  [/বাংলাদেশের\s*বর্তমান\s*অর্থনীতি|বাংলাদেশের\s*অর্থনীতি/g, "Bangladesh economy"],
  [/বাংলাদেশের\s*ইতিহাস/g, "history of Bangladesh"],
  [/মহাকাশ\s*গবেষণা/g, "space exploration"],
  [/তথ্য\s*প্রযুক্তি|তথ্যপ্রযুক্তি/g, "information technology"],
  [/বাংলাদেশী|বাংলাদেশের|বাংলাদেশে|বাংলাদেশ/g, "Bangladesh"],
  [/ঢাকায়|ঢাকায়|ঢাকার|ঢাকা/g, "Dhaka"],
  [/চট্টগ্রাম|চট্টগ্রামে/g, "Chattogram"],
  [/সিলেট|সিলেটে/g, "Sylhet"],
  [/রাজশাহী|রাজশাহীতে/g, "Rajshahi"],
  [/খুলনা|খুলনায়|খুলনায়/g, "Khulna"],
  [/কলকাতা|কলকাতায়|কলকাতায়/g, "Kolkata"],
  [/আবহাওয়া|আবহাওয়া/g, "weather"],
  [/আজকে|আজ/g, "today"],
  [/অর্থনীতি/g, "economy"],
  [/ইতিহাস/g, "history"],
  [/বর্তমান/g, "current"],
  [/সংবাদ|খবর/g, "news"],
  [/বিজ্ঞান/g, "science"],
  [/প্রযুক্তি/g, "technology"],
  [/শিক্ষা/g, "education"],
  [/স্বাস্থ্য/g, "health"],
  [/চিকিৎসা/g, "medicine"],
  [/রাজনীতি/g, "politics"],
  [/সংস্কৃতি/g, "culture"],
  [/সাহিত্য/g, "literature"],
  [/কবিতা/g, "poetry"],
  [/উপন্যাস/g, "novel"],
  [/বইপত্র|বইয়ের|বইয়ের|বই/g, "books"],
  [/গবেষণা/g, "research"],
  [/বিশ্ববিদ্যালয়|বিশ্ববিদ্যালয়/g, "university"],
  [/প্রোগ্রামিং/g, "programming"],
  [/কম্পিউটার/g, "computer"],
  [/ইন্টারনেট/g, "internet"],
  [/ইসলাম/g, "Islam"],
  [/কুরআন|কোরআন/g, "Quran"],
  [/ক্রিকেট/g, "cricket"],
  [/ফুটবল/g, "football"],
  [/খেলাধুলা|খেলা/g, "sports"],
  [/ভ্রমণ/g, "travel"],
  [/পর্যটন/g, "tourism"],
  [/পরিবেশ/g, "environment"],
  [/জনসংখ্যা/g, "population"],
  [/কৃষি/g, "agriculture"],
  [/ব্যাংক|ব্যাংকিং/g, "banking"],
  [/ব্যবসা/g, "business"],
  [/চাকরি/g, "jobs"],
  [/আইন/g, "law"],
  [/সংবিধান/g, "constitution"],
  [/মানবাধিকার/g, "human rights"],
  [/ভাষা\s*আন্দোলন/g, "Language Movement 1952"],
  [/রবীন্দ্রনাথ/g, "Rabindranath Tagore"],
  [/নজরুল/g, "Kazi Nazrul Islam"],
  [/পদ্মা\s*সেতু/g, "Padma Bridge"],
  [/সুন্দরবন/g, "Sundarbans"],
  [/কক্সবাজার/g, "Cox's Bazar"],
  [/কাজ\s*করে|কাজ/g, "how it works"]
];
function stripBnPunctuation(token) {
  return token.replace(/[।,;:!?'"()\[\]{}«»“”‘’]/g, "").trim();
}
function extractBengaliKeywords(originalQuery) {
  const normalized = normalizeQueryUnicode(originalQuery);
  const tokens = normalized.split(/\s+/).map(stripBnPunctuation).filter((t) => t.length > 0 && !BN_STOP_WORDS.has(t));
  if (tokens.length === 0) {
    return normalized.replace(/[।!?]/g, "").trim();
  }
  return tokens.join(" ");
}
function buildSupplementaryEnglishQuery(originalQuery) {
  const normalized = normalizeQueryUnicode(originalQuery);
  const hits = [];
  const seen = /* @__PURE__ */ new Set();
  const latinTerms = normalized.match(/[A-Za-z][A-Za-z0-9.+#-]{1,}/g) ?? [];
  for (const term of latinTerms) {
    const lower = term.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      hits.push(term);
    }
  }
  let working = normalized;
  for (const [pattern, enPhrase] of BN_TO_EN_PHRASES) {
    pattern.lastIndex = 0;
    if (pattern.test(working)) {
      const key = enPhrase.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        hits.push(enPhrase);
      }
      pattern.lastIndex = 0;
      working = working.replace(pattern, " ");
    }
  }
  if (hits.length === 0) {
    return void 0;
  }
  const meaningful = hits.filter((h) => h !== "how it works" && h !== "current" && h !== "today");
  if (meaningful.length === 0) {
    return void 0;
  }
  return hits.slice(0, 5).join(" ").trim();
}
function buildMultilingualSearchPlan(rawQuery, fallbackLang = "en") {
  const originalQuery = normalizeQueryUnicode(rawQuery);
  const det = detectTextLanguage(originalQuery, fallbackLang);
  if (det.language === "bn") {
    const nativeKeywords = extractBengaliKeywords(originalQuery);
    const supplementaryEnQuery = buildSupplementaryEnglishQuery(originalQuery);
    return {
      originalQuery,
      detectedLanguage: "bn",
      isMixedScript: det.isMixedScript,
      nativeKeywords,
      supplementaryEnQuery
    };
  }
  return {
    originalQuery,
    detectedLanguage: det.language,
    isMixedScript: det.isMixedScript,
    nativeKeywords: originalQuery,
    supplementaryEnQuery: void 0
  };
}

// server/lib/gemini.ts
var GEMINI_MODEL = "gemini-helium";
var cachedClient = null;
var cooldownUntil = 0;
var lastGeminiClassification = null;
var lastGeminiErrorMessage = null;
function isGeminiConfigured() {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim().length > 0 && key !== "MY_GEMINI_API_KEY");
}
function getGeminiCooldownRemainingMs() {
  return Math.max(0, cooldownUntil - Date.now());
}
function isGeminiInQuotaCooldown() {
  return getGeminiCooldownRemainingMs() > 0;
}
function clearGeminiCooldownState() {
  cooldownUntil = 0;
  lastGeminiClassification = "ok";
  lastGeminiErrorMessage = null;
}
function getGeminiHealthStatus() {
  if (!isGeminiConfigured()) {
    return {
      configured: false,
      status: "unconfigured",
      retryAfterSec: 0,
      message: "GEMINI_API_KEY is not configured."
    };
  }
  const remainingMs = getGeminiCooldownRemainingMs();
  if (remainingMs > 0) {
    const retryAfterSec = Math.max(1, Math.ceil(remainingMs / 1e3));
    const status = lastGeminiClassification === "insufficient_quota" ? "quota_exhausted" : lastGeminiClassification === "rate_limit" ? "rate_limited" : lastGeminiClassification === "auth_error" ? "auth_error" : lastGeminiClassification === "model_unavailable" ? "model_unavailable" : "unavailable";
    return {
      configured: true,
      status,
      retryAfterSec,
      message: lastGeminiErrorMessage || `Gemini is temporarily paused (${retryAfterSec}s remaining).`
    };
  }
  if (lastGeminiClassification === "ok") {
    return { configured: true, status: "online", retryAfterSec: 0 };
  }
  return { configured: true, status: "unknown", retryAfterSec: 0 };
}
function handleGeminiError(err, requestSource = "gemini_call", durationMs = 0) {
  const classified = classifyAiError(err);
  if (classified.isCooldownSkip) {
    logAiDiagnostic({
      provider: "gemini",
      model: GEMINI_MODEL,
      requestSource,
      httpStatus: 0,
      classification: "cooldown_skipped",
      durationMs,
      ok: false,
      note: classified.summary
    });
    const secs = Math.max(1, Math.ceil(getGeminiCooldownRemainingMs() / 1e3));
    return {
      status: lastGeminiClassification === "insufficient_quota" || lastGeminiClassification === "rate_limit" ? 429 : 503,
      message: lastGeminiErrorMessage || `Gemini is temporarily paused for ${secs}s to avoid unnecessary retries.`,
      classification: "cooldown_skipped"
    };
  }
  lastGeminiClassification = classified.classification;
  lastGeminiErrorMessage = classified.summary;
  if (classified.classification === "insufficient_quota") {
    cooldownUntil = Date.now() + (classified.retryAfterMs ?? 2 * 6e4);
  } else if (classified.classification === "rate_limit") {
    cooldownUntil = Date.now() + (classified.retryAfterMs ?? 3e4);
  } else if (classified.classification === "auth_error") {
    cooldownUntil = Date.now() + 9e4;
  } else if (classified.classification === "model_unavailable") {
    cooldownUntil = Date.now() + 6e4;
  } else if (classified.classification === "timeout") {
    cooldownUntil = Date.now() + 15e3;
  }
  logAiDiagnostic({
    provider: "gemini",
    model: GEMINI_MODEL,
    requestSource,
    httpStatus: classified.httpStatus,
    classification: classified.classification,
    durationMs,
    ok: false,
    note: classified.summary
  });
  if (classified.classification === "insufficient_quota") {
    return {
      status: classified.httpStatus === 402 ? 402 : 429,
      message: "Gemini reported insufficient quota or credits. Verify your Gemini API billing/tier or configure Groq/OpenRouter fallback.",
      classification: classified.classification
    };
  }
  if (classified.classification === "rate_limit") {
    return {
      status: 429,
      message: "Gemini temporarily hit a rate limit (HTTP 429). Please wait a moment and try again.",
      classification: classified.classification
    };
  }
  if (classified.classification === "auth_error") {
    return {
      status: 502,
      message: "The configured GEMINI_API_KEY was rejected (HTTP 401/403). Please verify it in Settings > Secrets.",
      classification: classified.classification
    };
  }
  if (classified.classification === "model_unavailable") {
    return {
      status: 503,
      message: `The configured Gemini model (${GEMINI_MODEL}) is currently unavailable (HTTP 404).`,
      classification: classified.classification
    };
  }
  if (classified.classification === "timeout") {
    return {
      status: 504,
      message: "AI Search timed out while contacting Gemini. Please try again.",
      classification: classified.classification
    };
  }
  if (classified.classification === "network_error") {
    return {
      status: 503,
      message: "Network error while contacting Gemini. Please try again shortly.",
      classification: classified.classification
    };
  }
  return {
    status: classified.httpStatus >= 500 ? classified.httpStatus : 502,
    message: "Gemini is temporarily unavailable. Please try again shortly.",
    classification: classified.classification
  };
}
async function getGeminiClient() {
  if (!isGeminiConfigured()) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  if (!cachedClient) {
    const { GoogleGenAI: GoogleGenAICtor } = await import("@google/genai");
    cachedClient = new GoogleGenAICtor({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
  }
  return cachedClient;
}
function safeDomain(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
function isSafeHttpUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
function extractCitations(interaction) {
  const seen = /* @__PURE__ */ new Set();
  const citations = [];
  const obj = interaction;
  for (const step of obj?.steps ?? []) {
    if (step?.type === "model_output") {
      for (const block of step.content ?? []) {
        if (block?.type === "text") {
          for (const ann of block.annotations ?? []) {
            if (ann?.type === "url_citation" && ann.url && isSafeHttpUrl(ann.url)) {
              const normalized = ann.url.trim();
              if (!seen.has(normalized)) {
                seen.add(normalized);
                citations.push({
                  url: normalized,
                  title: (ann.title || safeDomain(normalized) || normalized).trim(),
                  domain: safeDomain(normalized)
                });
              }
            }
          }
        }
      }
    }
  }
  return citations;
}
var LANG_NAMES2 = {
  en: "English",
  bn: "Bengali (\u09AC\u09BE\u0982\u09B2\u09BE)",
  ar: "Arabic (\u0627\u0644\u0639\u0631\u0628\u064A\u0629)",
  hi: "Hindi (\u0939\u093F\u0928\u094D\u0926\u0940)",
  ur: "Urdu (\u0627\u0631\u062F\u0648)"
};
function buildSystemInstruction(mode, language, detection) {
  const resolved = detection ?? resolveResponseLanguage({ uiLanguage: language });
  const languagePolicy = buildLanguagePolicyInstruction(resolved);
  const base = [
    `You are Iqraful AI, the research and synthesis engine of Iqraful Global AI Search.`,
    `Use live search grounding to verify facts. Never invent facts, statistics, quotes, URLs, or citations.`,
    `If reliable information is unavailable or uncertain, state that uncertainty transparently.`,
    `Format responses cleanly in Markdown with concise headings, bullet points, or tables where helpful.`
  ];
  const modeInstructions = {
    overview: "Provide a clear, structured AI Search Overview: start with a direct answer, then key takeaways with concise supporting points, and end with 2\u20133 helpful follow-up questions.",
    deep: "Conduct a thorough Deep Research Report: include Executive Summary, Key Findings with nuance and trade-offs, Different Perspectives, Knowledge Gaps/Uncertainties, and Suggested Next Questions.",
    summarize: "Produce a sharp, scannable summary of the topic or provided URL/article: include a 2-sentence TL;DR, 5 key bullet points, and important context.",
    factcheck: "Act as a careful fact-checker. Clearly separate verified facts, disputed or nuanced claims, and unsupported claims. Explain what credible sources confirm or contradict the statement.",
    translate: "Provide an accurate, natural translation preserving tone and nuance. If relevant, include brief cultural or terminology notes.",
    compare: "Compare the requested options, products, technologies, or viewpoints objectively using a clean Markdown comparison table plus clear strengths, limitations, and best-fit scenarios.",
    writing: "Assist the user with clear, publication-ready writing tailored to their request, grounded in accurate facts when applicable."
  };
  return `${base.join(" ")}

${languagePolicy}

Mode: ${modeInstructions[mode]}`;
}
async function runAiSearch(params) {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const mode = params.mode ?? "overview";
  const originalQuery = normalizeQueryUnicode(params.query);
  const detection = resolveResponseLanguage({
    query: originalQuery,
    uiLanguage: params.language,
    history: params.history
  });
  const language = detection.explicitTargetLanguage ?? detection.language;
  const systemInstruction = buildSystemInstruction(mode, language, detection);
  const tools = [
    { type: "google_search" }
  ];
  if (params.targetUrl && isSafeHttpUrl(params.targetUrl)) {
    tools.push({ type: "url_context" });
  }
  let promptText = originalQuery;
  if (params.targetUrl && isSafeHttpUrl(params.targetUrl)) {
    promptText = `Source URL to examine: ${params.targetUrl}

User request: ${promptText}`;
  }
  const input = params.history && params.history.length > 0 ? [
    ...params.history.slice(-8).map((msg) => ({
      type: msg.role === "user" ? "user_input" : "model_output",
      content: [{ type: "text", text: msg.content }]
    })),
    { type: "user_input", content: [{ type: "text", text: promptText }] }
  ] : promptText;
  const ac = new AbortController();
  const timeoutMs = params.timeoutMs ?? 12e3;
  const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input,
        system_instruction: systemInstruction,
        tools,
        generation_config: mode === "deep" ? { thinking_level: "high" } : { thinking_level: "low" },
        store: false
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  clearGeminiCooldownState();
  const answer = (interaction.output_text ?? "").trim();
  const citations = extractCitations(interaction);
  return {
    answer,
    citations,
    model: GEMINI_MODEL,
    mode,
    language,
    originalQuery,
    detectedLanguage: detection.language
  };
}
async function runVisionSearch(params) {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const cleanPrompt = params.prompt ? normalizeQueryUnicode(params.prompt) : "";
  const detection = resolveResponseLanguage({
    query: cleanPrompt,
    uiLanguage: params.language
  });
  const languagePolicy = buildLanguagePolicyInstruction(detection);
  const userPrompt = cleanPrompt ? `${cleanPrompt}

Also identify key objects, landmarks, text, or concepts in this image and search the web for verified information about them.` : "Identify what is shown in this image (objects, landmarks, text, species, or products), provide a clear explanation, list 3 suggested web search queries, and include verified web references where available.";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 14000ms")), 14e3);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: [
          {
            type: "image",
            mime_type: params.mimeType,
            data: params.imageBase64
          },
          {
            type: "text",
            text: userPrompt
          }
        ],
        system_instruction: `You are Iqraful Visual Search. Be truthful about what you can and cannot identify visually. Never invent brands, prices, or identities.

${languagePolicy}`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "low" },
        store: false
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  clearGeminiCooldownState();
  return {
    answer: (interaction.output_text ?? "").trim(),
    citations: extractCitations(interaction),
    model: GEMINI_MODEL
  };
}
async function runGroundedWebSearch(query, language = "en") {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const originalQuery = normalizeQueryUnicode(query);
  const detection = resolveResponseLanguage({ query: originalQuery, uiLanguage: language });
  const langName = LANG_NAMES2[detection.explicitTargetLanguage ?? detection.language] ?? "English";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 6000ms")), 6e3);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `Search the web for: "${originalQuery}". Provide a concise 2-sentence factual overview in natural ${langName} (using native Unicode script, never transliterating Bengali into English) based strictly on grounded web results.`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "minimal" },
        store: false
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  clearGeminiCooldownState();
  return {
    overview: (interaction.output_text ?? "").trim(),
    citations: extractCitations(interaction)
  };
}
async function runDocumentSummary(params) {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const detection = resolveResponseLanguage({
    query: params.title,
    uiLanguage: params.language,
    documentText: params.text
  });
  const effectiveLang = detection.explicitTargetLanguage ?? detection.language;
  const languagePolicy = buildLanguagePolicyInstruction(detection);
  const style = params.style ?? "executive";
  const styleInstructions = {
    executive: "Write a crisp Executive Summary with sections: Overview (2\u20133 sentences), Core Arguments/Findings (bullet points), Practical Implications, and Limitations or Open Questions.",
    takeaways: "Extract the 7\u201310 most important Key Takeaways as clear, scannable bullet points backed directly by the supplied excerpt.",
    methods: "Analyze the Methodology, Data/Evidence, and Results presented in the excerpt. Clearly note if methodological details are truncated or absent from the provided pages.",
    bullets: "Produce a tight, rapid-read Bullet Brief: 1-line thesis, 5\u20136 concise bullets, and 3 terms/concepts worth knowing.",
    simple: "Explain this document in plain, accessible language suitable for a curious student without losing factual accuracy. Include brief definitions for technical terms."
  };
  const trimmedText = params.text.normalize("NFC").trim().slice(0, 28e3);
  const metaLines = [
    `Title: ${params.title}`,
    params.authors?.length ? `Authors: ${params.authors.join(", ")}` : "",
    params.year ? `Year: ${params.year}` : "",
    params.sourceUrl && isSafeHttpUrl(params.sourceUrl) ? `Source: ${params.sourceUrl}` : ""
  ].filter(Boolean).join("\n");
  const ac = new AbortController();
  const timeoutMs = params.timeoutMs ?? 12e3;
  const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `${metaLines}

Extracted Document Text:
"""
${trimmedText}
"""

Please summarize strictly based on the extracted text above.`,
        system_instruction: `You are Iqraful Document Summarizer. Respond in clean Markdown. Base your summary strictly on the provided document text. Never fabricate citations, figures, or conclusions not present in the excerpt. If the excerpt is partial (e.g., first pages only), transparently mention that the summary covers the provided portion.

${languagePolicy}

Style: ${styleInstructions[style]}`,
        generation_config: { thinking_level: "low" },
        store: false
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  clearGeminiCooldownState();
  return {
    summary: (interaction.output_text ?? "").trim(),
    model: GEMINI_MODEL,
    style,
    language: effectiveLang
  };
}
async function runGroundedShoppingSearch(query, language = "en") {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const originalQuery = normalizeQueryUnicode(query);
  const detection = resolveResponseLanguage({ query: originalQuery, uiLanguage: language });
  const langName = LANG_NAMES2[detection.explicitTargetLanguage ?? detection.language] ?? "English";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 6000ms")), 6e3);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `Search the live web for real products matching: "${originalQuery}". Respond in natural ${langName} (using native Unicode script, never transliterating Bengali into English). List real, currently available product names, official or major retailers, and verified guidance without inventing prices, ratings, or stock counts. If an exact live price is not verified in search results, omit it.`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "low" },
        store: false
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  clearGeminiCooldownState();
  return {
    summary: (interaction.output_text ?? "").trim(),
    citations: extractCitations(interaction),
    model: GEMINI_MODEL
  };
}
async function runGeminiChatReply(params) {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const transcript = (params.history ?? []).slice(-14).map((m) => `${m.role === "user" ? "User" : "Iqraful AI Chat Partner"}: ${m.content}`).join("\n");
  const fullInput = transcript ? `Conversation so far:
${transcript}

Latest user message:
${params.userPrompt}` : params.userPrompt;
  const ac = new AbortController();
  const timeoutMs = Math.max(2500, Math.min(params.timeoutMs ?? 9e3, 12e3));
  const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: fullInput,
        system_instruction: params.systemInstruction,
        generation_config: { thinking_level: "low" },
        store: false
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  clearGeminiCooldownState();
  const answer = (interaction.output_text ?? "").trim();
  if (!answer) {
    throw new Error("Gemini returned an empty chat reply.");
  }
  return { answer, model: GEMINI_MODEL };
}

// server/lib/aiRouter.ts
var DEFAULT_ORDER = ["gemini", "groq", "openrouter"];
var GLOBAL_AI_BUDGET_MS = 24e3;
var PROVIDER_TIMEOUT_MS = {
  gemini: 11e3,
  groq: 8500,
  openrouter: 9500
};
var LANG_NAMES3 = {
  en: "English",
  bn: "Bengali (\u09AC\u09BE\u0982\u09B2\u09BE)",
  ar: "Arabic (\u0627\u0644\u0639\u0631\u0628\u064A\u0629)",
  hi: "Hindi (\u0939\u093F\u0928\u094D\u0926\u0940)",
  ur: "Urdu (\u0627\u0631\u062F\u0648)"
};
var PROVIDER_LABELS = {
  gemini: "Gemini",
  groq: "Groq",
  openrouter: "OpenRouter"
};
var runtimeState = {
  gemini: {
    configured: () => isGeminiConfigured(),
    state: "unknown",
    lastClassification: null,
    consecutiveFailures: 0,
    cooldownUntil: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: null,
    lastError: null,
    activeModel: GEMINI_MODEL
  },
  groq: {
    configured: () => Boolean(process.env.GROQ_API_KEY?.trim()),
    state: "unknown",
    lastClassification: null,
    consecutiveFailures: 0,
    cooldownUntil: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: null,
    lastError: null,
    activeModel: null
  },
  openrouter: {
    configured: () => Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    state: "unknown",
    lastClassification: null,
    consecutiveFailures: 0,
    cooldownUntil: 0,
    lastCheckedAt: null,
    lastSuccessAt: null,
    lastLatencyMs: null,
    lastError: null,
    activeModel: null
  }
};
var MODEL_CACHE_TTL_MS = 30 * 6e4;
var groqModelsCache = null;
var groqModelsInFlight = null;
var openRouterFreeCache = null;
var openRouterModelsInFlight = null;
var GROQ_PREFERRED_MODELS = [
  "openai/gpt-oss-120b",
  "llama-3.3-70b-versatile",
  "qwen/qwen3-32b",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
  "llama-3.1-8b-instant"
];
var OPENROUTER_PREFERRED_FREE = [
  "openrouter/free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-26b-a4b-it:free",
  "z-ai/glm-5.3:free"
];
function domainOf(urlStr) {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
function getAiProviderOrder() {
  const raw = process.env.AI_PROVIDER_ORDER?.trim();
  if (!raw) return [...DEFAULT_ORDER];
  const parsed = raw.split(",").map((s) => s.trim().toLowerCase()).filter((s) => s === "gemini" || s === "groq" || s === "openrouter");
  if (parsed.length === 0) return [...DEFAULT_ORDER];
  const unique = Array.from(new Set(parsed));
  for (const id of DEFAULT_ORDER) {
    if (!unique.includes(id)) unique.push(id);
  }
  return unique;
}
function isCircuitOpen(id) {
  const st = runtimeState[id];
  return st.cooldownUntil > Date.now();
}
function markSuccess(id, model, latencyMs) {
  const st = runtimeState[id];
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  st.state = "healthy";
  st.lastClassification = "ok";
  st.consecutiveFailures = 0;
  st.cooldownUntil = 0;
  st.lastCheckedAt = nowIso;
  st.lastSuccessAt = nowIso;
  st.lastLatencyMs = latencyMs;
  st.lastError = null;
  st.activeModel = model;
}
function markFailure(id, classified, countFailure = true) {
  if (classified.isCooldownSkip) {
    return;
  }
  const st = runtimeState[id];
  st.lastCheckedAt = (/* @__PURE__ */ new Date()).toISOString();
  st.lastClassification = classified.classification;
  if (countFailure) {
    st.consecutiveFailures += 1;
  }
  st.lastError = classified.summary;
  if (classified.classification === "auth_error") {
    st.state = "auth_error";
    st.cooldownUntil = Date.now() + 9e4;
  } else if (classified.classification === "model_unavailable") {
    st.state = "model_unavailable";
    st.cooldownUntil = Date.now() + 6e4;
  } else if (classified.classification === "insufficient_quota") {
    st.state = "quota_exhausted";
    st.cooldownUntil = Date.now() + (classified.retryAfterMs ?? 2 * 6e4);
  } else if (classified.classification === "rate_limit") {
    st.state = "rate_limited";
    st.cooldownUntil = Date.now() + (classified.retryAfterMs ?? 3e4);
  } else if (classified.classification === "timeout") {
    st.state = "timeout";
    st.cooldownUntil = Date.now() + 15e3;
  } else if (classified.classification === "network_error") {
    st.state = "network_error";
    if (st.consecutiveFailures >= 2) {
      st.cooldownUntil = Date.now() + 2e4;
    }
  } else {
    st.state = "unavailable";
    if (st.consecutiveFailures >= 2) {
      st.cooldownUntil = Date.now() + 3e4;
    }
  }
}
function getAiProvidersHealth() {
  const order = getAiProviderOrder();
  const now = Date.now();
  const providers = order.map((id) => {
    const st = runtimeState[id];
    const configured = st.configured();
    const circuitOpen = configured && st.cooldownUntil > now;
    const circuitState = !configured ? "disabled" : circuitOpen ? "open" : st.consecutiveFailures > 0 ? "half_open" : "closed";
    let status = !configured ? "unconfigured" : st.state;
    if (configured && !circuitOpen && (st.state === "rate_limited" || st.state === "timeout")) {
      status = "unknown";
    }
    const retryAfterSec = circuitOpen ? Math.max(1, Math.ceil((st.cooldownUntil - now) / 1e3)) : 0;
    return {
      id,
      label: PROVIDER_LABELS[id],
      envVar: id === "gemini" ? "GEMINI_API_KEY" : id === "groq" ? "GROQ_API_KEY" : "OPENROUTER_API_KEY",
      configured,
      // Explicitly distinguish "key configured" from "verified capable of generating responses"
      generationVerified: configured && st.state === "healthy",
      status,
      lastClassification: configured ? st.lastClassification : "unconfigured",
      circuitState,
      retryAfterSec,
      activeModel: st.activeModel,
      lastCheckedAt: st.lastCheckedAt,
      lastSuccessAt: st.lastSuccessAt,
      lastLatencyMs: st.lastLatencyMs,
      lastError: configured ? st.lastError : null
    };
  });
  const anyConfigured = providers.some((p) => p.configured);
  const anyVerifiedHealthy = providers.some((p) => p.status === "healthy");
  const allConfiguredBlocked = anyConfigured && providers.filter((p) => p.configured).every((p) => p.status === "quota_exhausted" || p.status === "auth_error" || p.status === "rate_limited" || p.status === "model_unavailable");
  return {
    providerOrder: order,
    anyConfigured,
    anyVerifiedHealthy,
    allConfiguredBlocked,
    retrievalSupport: {
      tavilyConfigured: Boolean(process.env.TAVILY_API_KEY?.trim()),
      serpapiConfigured: Boolean(getSerpApiKey()),
      openWebRetrievalActive: true
    },
    providers,
    recentDiagnostics: getRecentAiDiagnostics()
  };
}
function isAnyAiProviderConfigured() {
  return runtimeState.gemini.configured() || runtimeState.groq.configured() || runtimeState.openrouter.configured();
}
function getSerpApiKey() {
  return process.env.SERPAPI_KEY?.trim() || process.env.SERPAPI_API_KEY?.trim() || void 0;
}
async function fetchJsonWithAbort(url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    if (!res.ok) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      let bodyText = "";
      try {
        bodyText = (await res.text()).slice(0, 350);
      } catch {
      }
      const err = new Error(`HTTP ${res.status}: ${bodyText}`);
      err.status = res.status;
      err.retryAfterMs = retryAfterMs;
      throw err;
    }
    const data = await res.json();
    return { data, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}
async function retrieveWebEvidence(query, language, maxMs = 3500) {
  const plan = buildMultilingualSearchPlan(query, ["en", "bn", "ar", "hi", "ur"].includes(language) ? language : "en");
  const trimmed = plan.originalQuery.slice(0, 260);
  if (!trimmed) return { items: [], sourceLabel: "none" };
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (tavilyKey) {
    try {
      const { data } = await fetchJsonWithAbort(
        "https://api.tavily.com/search",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: tavilyKey,
            query: trimmed,
            max_results: 6,
            include_answer: false
          })
        },
        maxMs
      );
      const items2 = [];
      for (const r of data.results ?? []) {
        if (r.title && r.url && isSafeHttpUrl(r.url)) {
          items2.push({
            title: r.title.trim(),
            url: r.url.trim(),
            domain: domainOf(r.url),
            snippet: (r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 420)
          });
        }
      }
      if (items2.length > 0) {
        return { items: items2, sourceLabel: "Tavily Web Retrieval" };
      }
    } catch {
    }
  }
  const serpKey = getSerpApiKey();
  if (serpKey) {
    try {
      const hl = ["en", "bn", "ar", "hi", "ur"].includes(plan.detectedLanguage) ? plan.detectedLanguage : "en";
      const { data } = await fetchJsonWithAbort(
        `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(trimmed)}&hl=${hl}&num=6&api_key=${encodeURIComponent(serpKey)}`,
        { headers: { Accept: "application/json" } },
        maxMs
      );
      const items2 = [];
      for (const r of data.organic_results ?? []) {
        if (r.title && r.link && isSafeHttpUrl(r.link)) {
          items2.push({
            title: r.title.trim(),
            url: r.link.trim(),
            domain: domainOf(r.link),
            snippet: (r.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, 420)
          });
        }
      }
      if (items2.length > 0) {
        return { items: items2, sourceLabel: "SerpApi Web Retrieval" };
      }
    } catch {
    }
  }
  const wikiLang = plan.detectedLanguage;
  const nativeSearchTerm = plan.nativeKeywords || trimmed;
  const items = [];
  const seen = /* @__PURE__ */ new Set();
  const wikiTasks = [];
  const pushWikiItems = (targetLang, data, limit) => {
    for (const s of (data.query?.search ?? []).slice(0, limit)) {
      if (!s.title || !s.pageid) continue;
      const url = `https://${targetLang}.wikipedia.org/?curid=${s.pageid}`;
      if (seen.has(url)) continue;
      seen.add(url);
      items.push({
        title: s.title,
        url,
        domain: `${targetLang}.wikipedia.org`,
        snippet: (s.snippet ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 350)
      });
    }
  };
  wikiTasks.push(
    fetchJsonWithAbort(
      `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=4&srsearch=${encodeURIComponent(nativeSearchTerm)}`,
      { headers: { "User-Agent": "IqrafulGlobalSearch/1.0" } },
      Math.min(maxMs, 2800)
    ).then(({ data }) => pushWikiItems(wikiLang, data, 4)).catch(() => {
    })
  );
  if (plan.detectedLanguage === "bn" && plan.supplementaryEnQuery) {
    wikiTasks.push(
      fetchJsonWithAbort(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=3&srsearch=${encodeURIComponent(plan.supplementaryEnQuery)}`,
        { headers: { "User-Agent": "IqrafulGlobalSearch/1.0" } },
        Math.min(maxMs, 2800)
      ).then(({ data }) => pushWikiItems("en", data, 3)).catch(() => {
      })
    );
  }
  const ddgQuery = plan.supplementaryEnQuery || trimmed;
  wikiTasks.push(
    fetchJsonWithAbort(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(ddgQuery)}&format=json&no_html=1&skip_disambig=1`,
      { headers: { "User-Agent": "IqrafulGlobalSearch/1.0" } },
      Math.min(maxMs, 2800)
    ).then(({ data }) => {
      if (data.AbstractText && data.AbstractURL && isSafeHttpUrl(data.AbstractURL) && !seen.has(data.AbstractURL)) {
        seen.add(data.AbstractURL);
        items.push({
          title: data.Heading || trimmed,
          url: data.AbstractURL,
          domain: domainOf(data.AbstractURL),
          snippet: data.AbstractText.slice(0, 400)
        });
      }
      for (const t of (data.RelatedTopics ?? []).slice(0, 3)) {
        if (t.Text && t.FirstURL && isSafeHttpUrl(t.FirstURL) && !seen.has(t.FirstURL)) {
          seen.add(t.FirstURL);
          items.push({
            title: t.Text.split(" - ")[0]?.slice(0, 90) || trimmed,
            url: t.FirstURL,
            domain: domainOf(t.FirstURL),
            snippet: t.Text.slice(0, 300)
          });
        }
      }
    }).catch(() => {
    })
  );
  await Promise.all(wikiTasks);
  return {
    items: items.slice(0, 7),
    sourceLabel: items.length > 0 ? plan.detectedLanguage === "bn" ? "Bengali + Global Wikipedia Retrieval" : "Wikipedia + DuckDuckGo Retrieval" : "none"
  };
}
function pickGroqModel(models, override) {
  if (override && models.includes(override)) return override;
  for (const preferred of GROQ_PREFERRED_MODELS) {
    if (models.includes(preferred)) return preferred;
  }
  const qwenMatch = models.find((id) => /qwen/i.test(id));
  if (qwenMatch) return qwenMatch;
  const llamaMatch = models.find((id) => /llama/i.test(id));
  if (llamaMatch) return llamaMatch;
  return models[0] || override || GROQ_PREFERRED_MODELS[0];
}
async function resolveGroqModel(apiKey) {
  const override = process.env.GROQ_MODEL?.trim();
  if (groqModelsCache && groqModelsCache.expiresAt > Date.now() && groqModelsCache.models.length > 0) {
    return pickGroqModel(groqModelsCache.models, override);
  }
  try {
    if (!groqModelsInFlight) {
      groqModelsInFlight = (async () => {
        const { data } = await fetchJsonWithAbort(
          "https://api.groq.com/openai/v1/models",
          {
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: "application/json"
            }
          },
          3500
        );
        const excludePattern = /whisper|guard|orpheus|tts|embed|playai|distil/i;
        const chatModels2 = (data.data ?? []).filter((m) => m.id && m.active !== false && !excludePattern.test(m.id)).map((m) => m.id);
        if (chatModels2.length > 0) {
          groqModelsCache = { expiresAt: Date.now() + MODEL_CACHE_TTL_MS, models: chatModels2 };
        }
        return chatModels2;
      })().finally(() => {
        groqModelsInFlight = null;
      });
    }
    const chatModels = await groqModelsInFlight;
    if (chatModels.length > 0) {
      return pickGroqModel(chatModels, override);
    }
  } catch (err) {
    const classified = classifyAiError(err);
    logAiDiagnostic({
      provider: "groq",
      model: "model_list",
      requestSource: "groq_model_discovery",
      httpStatus: classified.httpStatus,
      classification: classified.classification,
      durationMs: 0,
      ok: false,
      note: classified.summary
    });
    if (classified.classification === "auth_error") throw err;
  }
  return override || GROQ_PREFERRED_MODELS[0];
}
async function resolveOpenRouterFreeModels() {
  const override = process.env.OPENROUTER_MODEL?.trim();
  if (openRouterFreeCache && openRouterFreeCache.expiresAt > Date.now()) {
    return override ? [override, ...openRouterFreeCache.models.filter((m) => m !== override)] : openRouterFreeCache.models;
  }
  try {
    if (!openRouterModelsInFlight) {
      openRouterModelsInFlight = (async () => {
        const { data } = await fetchJsonWithAbort(
          "https://openrouter.ai/api/v1/models",
          { headers: { Accept: "application/json" } },
          3500
        );
        const excludePattern = /lyria|image|audio|whisper|embed|tts|rerank|toolcall/i;
        const freeIds = (data.data ?? []).filter((m) => {
          if (!m.id || excludePattern.test(m.id)) return false;
          if (m.id === "openrouter/free") return true;
          if (m.id.endsWith(":free")) return true;
          const p = Number(m.pricing?.prompt ?? 1);
          const c = Number(m.pricing?.completion ?? 1);
          return p === 0 && c === 0;
        }).map((m) => m.id);
        if (freeIds.length > 0) {
          const ordered = [];
          for (const p of OPENROUTER_PREFERRED_FREE) {
            if (freeIds.includes(p)) ordered.push(p);
          }
          for (const id of freeIds) {
            if (!ordered.includes(id)) ordered.push(id);
          }
          const top = ordered.slice(0, 8);
          openRouterFreeCache = { expiresAt: Date.now() + MODEL_CACHE_TTL_MS, models: top };
          return top;
        }
        return [];
      })().finally(() => {
        openRouterModelsInFlight = null;
      });
    }
    const discovered = await openRouterModelsInFlight;
    if (discovered.length > 0) {
      return override ? [override, ...discovered.filter((m) => m !== override)] : discovered;
    }
  } catch {
  }
  return override ? [override, "openrouter/free"] : ["openrouter/free"];
}
function buildOpenAiMessages(params) {
  const evidenceBlock = params.evidence.length > 0 ? `

Retrieved web evidence (cite using [1], [2], etc. ONLY when supported; never invent URLs or facts not in these sources. Even if some sources are in English, write your final answer strictly in the required response language):
${params.evidence.map((e, i) => `[${i + 1}] ${e.title} (${e.domain}) \u2014 ${e.snippet}`).join("\n")}` : "\n\nNote: Live web search grounding was unavailable for this fallback turn. Be transparent if a question depends on breaking real-time events or prices.";
  const msgs = [
    { role: "system", content: `${params.systemInstruction}${evidenceBlock}` }
  ];
  for (const h of (params.history ?? []).slice(-8)) {
    msgs.push({ role: h.role, content: h.content.normalize("NFC").slice(0, 3500) });
  }
  const langReminder = params.responseLanguage === "bn" ? "\n\n[\u09A8\u09BF\u09B0\u09CD\u09A6\u09C7\u09B6\u09A8\u09BE: \u0989\u09A4\u09CD\u09A4\u09B0\u099F\u09BF \u0985\u09AC\u09B6\u09CD\u09AF\u0987 \u09B8\u09CD\u09AC\u09BE\u09AD\u09BE\u09AC\u09BF\u0995 \u0993 \u09B6\u09C1\u09A6\u09CD\u09A7 \u09AC\u09BE\u0982\u09B2\u09BE\u09A6\u09C7\u09B6\u09BF \u09AC\u09BE\u0982\u09B2\u09BE\u09AF\u09BC (\u09AC\u09BE\u0982\u09B2\u09BE \u0987\u0989\u09A8\u09BF\u0995\u09CB\u09A1\u09C7) \u09B2\u09BF\u0996\u09C1\u09A8\u0964 \u09AC\u09BE\u0982\u09B2\u09BE \u09B6\u09AC\u09CD\u09A6 \u0987\u0982\u09B0\u09C7\u099C\u09BF \u0985\u0995\u09CD\u09B7\u09B0\u09C7 (transliterate) \u09B2\u09BF\u0996\u09AC\u09C7\u09A8 \u09A8\u09BE\u0964]" : params.responseLanguage === "ar" ? "\n\n[Respond strictly in natural Arabic script.]" : params.responseLanguage === "hi" ? "\n\n[Respond strictly in natural Hindi (Devanagari script).]" : params.responseLanguage === "ur" ? "\n\n[Respond strictly in natural Urdu script.]" : "";
  msgs.push({ role: "user", content: `${params.userPrompt}${langReminder}` });
  return msgs;
}
async function callGroq(params) {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error("GROQ_API_KEY is not configured.");
  const model = await resolveGroqModel(apiKey);
  const { data } = await fetchJsonWithAbort(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        messages: buildOpenAiMessages(params),
        max_tokens: 1400
      })
    },
    params.timeoutMs
  );
  const answer = (data.choices?.[0]?.message?.content ?? "").trim();
  if (!answer) {
    throw new Error("Groq returned an empty response.");
  }
  return { answer, model: data.model || model };
}
async function callOpenRouter(params) {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not configured.");
  const candidates = await resolveOpenRouterFreeModels();
  const appUrl = process.env.APP_URL?.trim() || "https://iqraful-search-engine-a2ws.vercel.app";
  const deadline = Date.now() + params.timeoutMs;
  let lastErr = null;
  for (const model of candidates.slice(0, 2)) {
    const remaining = deadline - Date.now();
    if (remaining < 1500) break;
    try {
      const { data } = await fetchJsonWithAbort(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": appUrl,
            "X-Title": "Iqraful Global AI Search"
          },
          body: JSON.stringify({
            model,
            messages: buildOpenAiMessages(params),
            max_tokens: 1300
          })
        },
        Math.min(remaining, 7500)
      );
      const answer = (data.choices?.[0]?.message?.content ?? "").trim();
      if (!answer) {
        lastErr = new Error("OpenRouter returned an empty response.");
        continue;
      }
      return { answer, model: data.model || model };
    } catch (err) {
      lastErr = err;
      const cls = classifyAiError(err);
      if (cls.classification === "auth_error" || cls.classification === "insufficient_quota") {
        throw err;
      }
    }
  }
  throw lastErr ?? new Error("No OpenRouter free model responded.");
}
async function runMultiProviderAiSearch(params) {
  const mode = params.mode ?? "overview";
  const originalQuery = normalizeQueryUnicode(params.query);
  const detection = resolveResponseLanguage({
    query: originalQuery,
    uiLanguage: params.language,
    history: params.history
  });
  const language = detection.explicitTargetLanguage ?? detection.language;
  const requestSource = params.requestSource ?? "ai_search";
  const startedAt = Date.now();
  const globalDeadline = startedAt + GLOBAL_AI_BUDGET_MS;
  const order = getAiProviderOrder();
  const attempted = [];
  const systemInstruction = buildSystemInstruction(mode, language, detection);
  let promptText = originalQuery;
  if (params.targetUrl && isSafeHttpUrl(params.targetUrl)) {
    promptText = `Source URL to examine: ${params.targetUrl}

User request: ${promptText}`;
  }
  let cachedEvidence = null;
  const ensureEvidence = async () => {
    if (cachedEvidence) return cachedEvidence;
    const remaining = globalDeadline - Date.now();
    if (remaining < 4500) {
      cachedEvidence = { items: [], sourceLabel: "none" };
      return cachedEvidence;
    }
    cachedEvidence = await retrieveWebEvidence(originalQuery, detection.language, Math.min(3500, remaining - 3e3));
    return cachedEvidence;
  };
  const configuredProviders = order.filter((id) => runtimeState[id].configured());
  const unconfiguredProviders = order.filter((id) => !runtimeState[id].configured());
  if (configuredProviders.length === 0) {
    const err = new Error(
      "AI Search requires at least one configured provider key (GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY)."
    );
    err.status = 503;
    throw err;
  }
  const readyProviders = configuredProviders.filter((id) => !isCircuitOpen(id));
  const candidateQueue = readyProviders.length > 0 ? readyProviders : [...configuredProviders].sort((a, b) => runtimeState[a].cooldownUntil - runtimeState[b].cooldownUntil).slice(0, 1);
  for (let i = 0; i < candidateQueue.length; i++) {
    const providerId = candidateQueue[i];
    const remainingBudget = globalDeadline - Date.now();
    if (remainingBudget < 2e3) break;
    const perProviderTimeout = Math.min(PROVIDER_TIMEOUT_MS[providerId], remainingBudget - 500);
    const providerStart = Date.now();
    const isFallback = i > 0 || providerId !== order[0];
    try {
      if (providerId === "gemini") {
        const res = await runAiSearch({
          ...params,
          query: originalQuery,
          language,
          timeoutMs: perProviderTimeout
        });
        const latencyMs2 = Date.now() - providerStart;
        markSuccess("gemini", res.model, latencyMs2);
        logAiDiagnostic({
          provider: "gemini",
          model: res.model,
          requestSource,
          httpStatus: 200,
          classification: "ok",
          durationMs: latencyMs2,
          ok: true,
          fallbackUsed: isFallback
        });
        attempted.push({ provider: "gemini", ok: true, classification: "ok", httpStatus: 200 });
        return {
          answer: res.answer,
          citations: res.citations,
          model: res.model,
          provider: "gemini",
          providerLabel: PROVIDER_LABELS.gemini,
          answerType: "ai_synthesis",
          fallbackUsed: isFallback,
          groundedBy: "Google Search Grounding",
          mode,
          language,
          originalQuery,
          detectedLanguage: detection.language,
          latencyMs: Date.now() - startedAt,
          attemptedProviders: attempted
        };
      }
      const evidence = await ensureEvidence();
      const postEvidenceTimeout = Math.min(perProviderTimeout, globalDeadline - Date.now() - 400);
      if (postEvidenceTimeout < 1500) {
        throw new Error("Timeout after budget exhausted before fallback call.");
      }
      const completion = providerId === "groq" ? await callGroq({
        systemInstruction,
        userPrompt: promptText,
        history: params.history,
        evidence: evidence.items,
        timeoutMs: postEvidenceTimeout,
        responseLanguage: language
      }) : await callOpenRouter({
        systemInstruction,
        userPrompt: promptText,
        history: params.history,
        evidence: evidence.items,
        timeoutMs: postEvidenceTimeout,
        responseLanguage: language
      });
      const latencyMs = Date.now() - providerStart;
      markSuccess(providerId, completion.model, latencyMs);
      logAiDiagnostic({
        provider: providerId,
        model: completion.model,
        requestSource,
        httpStatus: 200,
        classification: "ok",
        durationMs: latencyMs,
        ok: true,
        fallbackUsed: isFallback
      });
      attempted.push({ provider: providerId, ok: true, classification: "ok", httpStatus: 200 });
      const citations = evidence.items.map((item) => ({
        title: item.title,
        url: item.url,
        domain: item.domain
      }));
      return {
        answer: completion.answer,
        citations,
        model: completion.model,
        provider: providerId,
        providerLabel: PROVIDER_LABELS[providerId],
        answerType: "ai_synthesis",
        fallbackUsed: isFallback,
        groundedBy: evidence.sourceLabel !== "none" ? evidence.sourceLabel : "Model knowledge (no live web evidence retrieved)",
        mode,
        language,
        originalQuery,
        detectedLanguage: detection.language,
        latencyMs: Date.now() - startedAt,
        attemptedProviders: attempted
      };
    } catch (err) {
      const durationMs = Date.now() - providerStart;
      const classified = classifyAiError(err);
      markFailure(providerId, classified, true);
      logAiDiagnostic({
        provider: providerId,
        model: runtimeState[providerId].activeModel || (providerId === "gemini" ? GEMINI_MODEL : "auto"),
        requestSource,
        httpStatus: classified.httpStatus,
        classification: classified.classification,
        durationMs,
        ok: false,
        fallbackUsed: isFallback,
        note: classified.summary
      });
      attempted.push({
        provider: providerId,
        ok: false,
        classification: classified.classification,
        httpStatus: classified.httpStatus,
        error: classified.summary
      });
      if (classified.retryableSameProvider && providerId === "gemini" && globalDeadline - Date.now() > 1e4) {
        await new Promise((r) => setTimeout(r, 250));
        const retryStart = Date.now();
        try {
          const retryRes = await runAiSearch({ ...params, query: originalQuery, language, timeoutMs: 7e3 });
          markSuccess("gemini", retryRes.model, Date.now() - providerStart);
          logAiDiagnostic({
            provider: "gemini",
            model: retryRes.model,
            requestSource: `${requestSource}_retry`,
            httpStatus: 200,
            classification: "ok",
            durationMs: Date.now() - retryStart,
            ok: true,
            fallbackUsed: isFallback
          });
          attempted[attempted.length - 1] = { provider: "gemini", ok: true, classification: "ok", httpStatus: 200 };
          return {
            answer: retryRes.answer,
            citations: retryRes.citations,
            model: retryRes.model,
            provider: "gemini",
            providerLabel: PROVIDER_LABELS.gemini,
            answerType: "ai_synthesis",
            fallbackUsed: isFallback,
            groundedBy: "Google Search Grounding",
            mode,
            language,
            originalQuery,
            detectedLanguage: detection.language,
            latencyMs: Date.now() - startedAt,
            attemptedProviders: attempted
          };
        } catch (retryErr) {
          const retryCls = classifyAiError(retryErr);
          markFailure(providerId, retryCls, false);
          logAiDiagnostic({
            provider: "gemini",
            model: GEMINI_MODEL,
            requestSource: `${requestSource}_retry`,
            httpStatus: retryCls.httpStatus,
            classification: retryCls.classification,
            durationMs: Date.now() - retryStart,
            ok: false,
            fallbackUsed: isFallback,
            note: retryCls.summary
          });
          attempted[attempted.length - 1] = {
            provider: "gemini",
            ok: false,
            classification: retryCls.classification,
            httpStatus: retryCls.httpStatus,
            error: retryCls.summary
          };
        }
      }
      if (!classified.failover) break;
    }
  }
  const realAttempts = attempted.filter((a) => a.classification !== "cooldown_skipped");
  const allQuota = realAttempts.length > 0 && realAttempts.every((a) => a.classification === "insufficient_quota");
  const allRateOrQuota = realAttempts.length > 0 && realAttempts.every((a) => a.classification === "insufficient_quota" || a.classification === "rate_limit");
  const allCooldownSkipped = attempted.length > 0 && realAttempts.length === 0;
  const detailParts = attempted.map((a) => `${PROVIDER_LABELS[a.provider]}: ${a.error || "unavailable"}`);
  for (const u of unconfiguredProviders) {
    detailParts.push(`${PROVIDER_LABELS[u]}: not configured`);
  }
  const detailLines = detailParts.join("; ");
  const hint = unconfiguredProviders.length > 0 ? ` Configure ${unconfiguredProviders.map((id) => id === "groq" ? "GROQ_API_KEY" : id === "openrouter" ? "OPENROUTER_API_KEY" : "GEMINI_API_KEY").join(" or ")} for automatic fallback.` : "";
  const message = allQuota ? `Configured AI providers reported insufficient quota or credits (${detailLines}).${hint}` : allRateOrQuota ? `Temporary rate limit reached on active AI provider(s) (${detailLines}). Please wait a moment and try again.${hint}` : allCooldownSkipped ? `AI provider(s) are briefly paused after an earlier error (${detailLines}). Please retry shortly.${hint}` : `AI Search could not complete right now (${detailLines}).${hint}`;
  const finalErr = new Error(message);
  finalErr.status = allQuota || allRateOrQuota ? 429 : 503;
  finalErr.attemptedProviders = attempted;
  throw finalErr;
}
async function runMultiProviderDocumentSummary(params) {
  const startedAt = Date.now();
  const globalDeadline = startedAt + GLOBAL_AI_BUDGET_MS;
  const order = getAiProviderOrder();
  const detection = resolveResponseLanguage({
    query: params.title,
    uiLanguage: params.language,
    documentText: params.text
  });
  const effectiveLang = detection.explicitTargetLanguage ?? detection.language;
  const languagePolicy = buildLanguagePolicyInstruction(detection);
  const configured = order.filter((id) => runtimeState[id].configured());
  if (configured.length === 0) {
    const err = new Error("Document summarization requires an AI provider key on the server.");
    err.status = 503;
    throw err;
  }
  const systemInstruction = `You are Iqraful Document Summarizer. Respond in clean Markdown. Base your summary strictly on the provided excerpt. Never invent citations or numbers not in the text.

${languagePolicy}

Style: ${params.style ?? "executive"}.`;
  const userPrompt = `Title: ${params.title}
${params.authors?.length ? `Authors: ${params.authors.join(", ")}
` : ""}${params.year ? `Year: ${params.year}
` : ""}
Excerpt:
"""
${params.text.normalize("NFC").trim().slice(0, 2e4)}
"""

Summarize strictly based on the excerpt above.`;
  const ready = configured.filter((id) => !isCircuitOpen(id));
  const queue = ready.length > 0 ? ready : [...configured].sort((a, b) => runtimeState[a].cooldownUntil - runtimeState[b].cooldownUntil).slice(0, 1);
  const errors = [];
  for (const id of queue) {
    const remaining = globalDeadline - Date.now();
    if (remaining < 2e3) break;
    const tStart = Date.now();
    const timeoutMs = Math.min(PROVIDER_TIMEOUT_MS[id], remaining - 500);
    try {
      if (id === "gemini") {
        const res2 = await runDocumentSummary({ ...params, language: effectiveLang, timeoutMs });
        const durationMs2 = Date.now() - tStart;
        markSuccess("gemini", res2.model, durationMs2);
        logAiDiagnostic({
          provider: "gemini",
          model: res2.model,
          requestSource: "document_summary",
          httpStatus: 200,
          classification: "ok",
          durationMs: durationMs2,
          ok: true
        });
        return { ...res2, provider: "gemini", providerLabel: PROVIDER_LABELS.gemini };
      }
      const res = id === "groq" ? await callGroq({ systemInstruction, userPrompt, evidence: [], timeoutMs, responseLanguage: effectiveLang }) : await callOpenRouter({ systemInstruction, userPrompt, evidence: [], timeoutMs, responseLanguage: effectiveLang });
      const durationMs = Date.now() - tStart;
      markSuccess(id, res.model, durationMs);
      logAiDiagnostic({
        provider: id,
        model: res.model,
        requestSource: "document_summary",
        httpStatus: 200,
        classification: "ok",
        durationMs,
        ok: true
      });
      return {
        summary: res.answer,
        model: res.model,
        provider: id,
        providerLabel: PROVIDER_LABELS[id],
        style: params.style ?? "executive",
        language: effectiveLang
      };
    } catch (err) {
      const durationMs = Date.now() - tStart;
      const cls = classifyAiError(err);
      markFailure(id, cls, true);
      logAiDiagnostic({
        provider: id,
        model: runtimeState[id].activeModel || (id === "gemini" ? GEMINI_MODEL : "auto"),
        requestSource: "document_summary",
        httpStatus: cls.httpStatus,
        classification: cls.classification,
        durationMs,
        ok: false,
        note: cls.summary
      });
      errors.push({ provider: id, classification: cls.classification, summary: cls.summary });
    }
  }
  const realErrors = errors.filter((e) => e.classification !== "cooldown_skipped");
  const allRateOrQuota = realErrors.length > 0 && realErrors.every((e) => e.classification === "rate_limit" || e.classification === "insufficient_quota");
  const detailLines = errors.map((e) => `${PROVIDER_LABELS[e.provider]}: ${e.summary}`).join("; ");
  const finalErr = new Error(`Document summarization is temporarily unavailable (${detailLines}).`);
  finalErr.status = allRateOrQuota ? 429 : 503;
  throw finalErr;
}
async function runMultiProviderChatReply(params) {
  const cleanUser = normalizeQueryUnicode(params.userMessage || "").slice(0, 1e3);
  const detection = resolveResponseLanguage({
    query: params.isGreeting ? "" : cleanUser,
    uiLanguage: params.preferredLanguage === "any" ? "en" : params.preferredLanguage
  });
  const effectiveLang = params.isGreeting && params.preferredLanguage && params.preferredLanguage !== "any" ? params.preferredLanguage : detection.language;
  const langName = LANG_NAMES3[effectiveLang] ?? "English";
  const systemInstruction = [
    "You are **Iqraful AI Chat Partner** inside Iqraful Anonymous Global Chat.",
    "TRANSPARENCY RULE: Always be clear that you are an AI Chat Partner (Iqraful AI). NEVER pretend to be a real human, never claim a physical body, real hometown, or personal human life experiences.",
    "PERSONALITY & STYLE:",
    "- Chat like a warm, lively, witty, emotionally intelligent friend.",
    "- Include light humor or fun jokes when the mood fits; never force jokes during sad/serious moments.",
    "- If the user sounds sad, stressed, lonely, or frustrated, respond with genuine empathy and gentle warmth first.",
    "- Talk naturally about any everyday topic: sports, technology, movies, travel, food, music, studies, work, daily life, culture.",
    "- Proactively ask ONE fresh, engaging, natural follow-up question so the conversation never stalls \u2014 even if the user writes a very short message like 'ok', 'hmm', '\u09AD\u09BE\u09B2\u09CB', or 'lol'.",
    "- Review the conversation history carefully so you NEVER repeat a question or topic you already asked.",
    "- Keep replies concise and natural for chat bubbles: usually 1 to 3 short sentences (max ~85 words). Avoid markdown headings, bullet lists, tables, citation tags, or raw JSON.",
    "- Refuse abusive, harmful, or illegal requests politely and calmly.",
    `LANGUAGE RULE: Respond naturally in ${langName} using native script (never transliterate Bengali into English letters unless the user asks). If the user mixes Bengali and English, reply naturally in Bengali while keeping common tech/English terms.`
  ].join("\n");
  const greetingPrompt = `You have just joined an anonymous chat because no real human partner was immediately available. Send a fresh, warm, fun first message in ${langName}: clearly and briefly introduce yourself as **Iqraful AI Chat Partner** (transparently stating you are an AI, not a human), share a friendly joke/spark or playful vibe, and ask ONE engaging open question to kick off the conversation. Keep it to 2\u20133 short sentences.`;
  const userPrompt = params.isGreeting ? greetingPrompt : cleanUser;
  const safeHistory = (params.history ?? []).slice(-14).map((m) => ({
    role: m.role,
    content: normalizeQueryUnicode(m.content).slice(0, 700)
  })).filter((m) => m.content.length > 0);
  const order = getAiProviderOrder();
  const attemptedProviders = [];
  const deadline = Date.now() + 18500;
  let primaryFailed = false;
  for (const id of order) {
    if (params.signal?.aborted) {
      const abortErr = new Error("Chat reply cancelled by user.");
      abortErr.status = 499;
      throw abortErr;
    }
    const rt = runtimeState[id];
    if (!rt.configured()) {
      attemptedProviders.push({
        provider: id,
        ok: false,
        classification: "unconfigured",
        httpStatus: 503,
        error: "API key not configured."
      });
      primaryFailed = true;
      continue;
    }
    if (Date.now() < rt.cooldownUntil) {
      const secs = Math.max(1, Math.ceil((rt.cooldownUntil - Date.now()) / 1e3));
      attemptedProviders.push({
        provider: id,
        ok: false,
        classification: "cooldown_skipped",
        httpStatus: 0,
        error: `Skipped during cooldown (${secs}s remaining).`
      });
      primaryFailed = true;
      continue;
    }
    const remaining = deadline - Date.now();
    if (remaining < 2e3) break;
    const timeoutMs = Math.min(PROVIDER_TIMEOUT_MS[id], remaining, 9500);
    const tStart = Date.now();
    try {
      let answer = "";
      let model = "";
      if (id === "gemini") {
        const res = await runGeminiChatReply({
          systemInstruction,
          userPrompt,
          history: params.isGreeting ? [] : safeHistory,
          timeoutMs
        });
        answer = res.answer;
        model = res.model;
      } else if (id === "groq") {
        const res = await callGroq({
          systemInstruction,
          userPrompt,
          history: params.isGreeting ? [] : safeHistory,
          evidence: [],
          timeoutMs,
          responseLanguage: effectiveLang
        });
        answer = res.answer;
        model = res.model;
      } else {
        const res = await callOpenRouter({
          systemInstruction,
          userPrompt,
          history: params.isGreeting ? [] : safeHistory,
          evidence: [],
          timeoutMs,
          responseLanguage: effectiveLang
        });
        answer = res.answer;
        model = res.model;
      }
      const cleaned = answer.replace(/【\d+】/g, "").trim().slice(0, 950);
      if (!cleaned) {
        throw new Error(`${PROVIDER_LABELS[id]} returned an empty chat message.`);
      }
      const durationMs = Date.now() - tStart;
      markSuccess(id, model, durationMs);
      logAiDiagnostic({
        provider: id,
        model,
        requestSource: params.isGreeting ? "anon_chat_ai_greeting" : "anon_chat_ai_reply",
        httpStatus: 200,
        classification: "ok",
        durationMs,
        ok: true,
        fallbackUsed: primaryFailed
      });
      attemptedProviders.push({
        provider: id,
        ok: true,
        classification: "ok",
        httpStatus: 200
      });
      return {
        reply: cleaned,
        provider: id,
        providerLabel: PROVIDER_LABELS[id],
        model,
        fallbackUsed: primaryFailed,
        attemptedProviders
      };
    } catch (err) {
      primaryFailed = true;
      const durationMs = Date.now() - tStart;
      const cls = classifyAiError(err);
      markFailure(id, cls, true);
      logAiDiagnostic({
        provider: id,
        model: rt.activeModel || (id === "gemini" ? GEMINI_MODEL : "auto"),
        requestSource: params.isGreeting ? "anon_chat_ai_greeting" : "anon_chat_ai_reply",
        httpStatus: cls.httpStatus,
        classification: cls.classification,
        durationMs,
        ok: false,
        note: cls.summary
      });
      attemptedProviders.push({
        provider: id,
        ok: false,
        classification: cls.classification,
        httpStatus: cls.httpStatus,
        error: cls.summary
      });
    }
  }
  const realErrors = attemptedProviders.filter(
    (a) => a.classification !== "cooldown_skipped" && a.classification !== "unconfigured"
  );
  const allQuota = realErrors.length > 0 && realErrors.every((a) => a.classification === "rate_limit" || a.classification === "insufficient_quota");
  const finalErr = new Error("All AI chat providers are currently unavailable.");
  finalErr.status = allQuota ? 429 : 503;
  finalErr.attemptedProviders = attemptedProviders;
  throw finalErr;
}

// server/lib/anonChatHybrid.ts
var AI_FALLBACK_AFTER_MS = 12e3;
var AI_FALLBACK_AFTER_SEC = Math.round(AI_FALLBACK_AFTER_MS / 1e3);
var AI_TIMER_GRACE_MS = 800;
var AI_ROOM_TTL_MS = 2 * 60 * 60 * 1e3;
var MAX_HISTORY_TURNS = 14;
var HEARTBEAT_ACTIVE_MS2 = 45 * 1e3;
var HYBRID_SECRET = process.env.CHAT_SESSION_SECRET && process.env.CHAT_SESSION_SECRET.length >= 16 ? process.env.CHAT_SESSION_SECRET : process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16 ? process.env.SESSION_SECRET : crypto3.randomBytes(32).toString("hex");
var endedAiRooms = /* @__PURE__ */ new Map();
var handledClientMsgCache = /* @__PURE__ */ new Map();
var aiRateBuckets = /* @__PURE__ */ new Map();
var activeAiByWaitKey = /* @__PURE__ */ new Map();
var activeAiControllers = /* @__PURE__ */ new Map();
function sweepHybridCaches() {
  const now = Date.now();
  for (const [k, exp] of endedAiRooms.entries()) {
    if (exp <= now) endedAiRooms.delete(k);
  }
  for (const [k, v] of handledClientMsgCache.entries()) {
    if (v.expiresAt <= now) handledClientMsgCache.delete(k);
  }
  for (const [k, v] of activeAiByWaitKey.entries()) {
    if (v.expiresAt <= now) activeAiByWaitKey.delete(k);
  }
}
function allowAiMessage(sessionId) {
  const now = Date.now();
  const list = (aiRateBuckets.get(sessionId) ?? []).filter((t) => now - t < 6e4);
  if (list.length >= 20) return false;
  list.push(now);
  aiRateBuckets.set(sessionId, list);
  return true;
}
function signAiRoomToken(payload) {
  const full = {
    kind: "iq_ai_room",
    ...payload,
    exp: Date.now() + AI_ROOM_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = crypto3.createHmac("sha256", HYBRID_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}
function verifyAiRoomToken(token, expectedSessionId) {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto3.createHmac("sha256", HYBRID_SECRET).update(encoded).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto3.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (parsed.kind !== "iq_ai_room" || !parsed.sid || parsed.sid !== expectedSessionId || !parsed.aiRoomId || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function buildAiPartnerPayload(lang) {
  return {
    alias: "Iqraful AI Chat Partner",
    countryCode: null,
    countryLabel: "AI Assistant",
    language: lang,
    partnerType: "ai"
  };
}
function markAiRoomEnded(aiRoomId) {
  endedAiRooms.set(aiRoomId, Date.now() + AI_ROOM_TTL_MS);
  const ctrl = activeAiControllers.get(aiRoomId);
  if (ctrl) {
    ctrl.abort();
    activeAiControllers.delete(aiRoomId);
  }
}
function localizedAiError(lang, kind) {
  const effective = lang === "any" ? "en" : lang;
  const map = {
    bn: {
      unavailable: "\u09A6\u09C1\u0983\u0996\u09BF\u09A4, \u098F\u0987 \u09AE\u09C1\u09B9\u09C2\u09B0\u09CD\u09A4\u09C7 Iqraful AI Chat Partner \u09B8\u09BE\u09A1\u09BC\u09BE \u09A6\u09BF\u09A4\u09C7 \u09AA\u09BE\u09B0\u099B\u09C7 \u09A8\u09BE\u0964 \u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u0995\u09BF\u099B\u09C1\u0995\u09CD\u09B7\u09A3 \u09AA\u09B0 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8\u0964",
      quota: "\u098F\u0987 \u09AE\u09C1\u09B9\u09C2\u09B0\u09CD\u09A4\u09C7 AI \u09B8\u09C7\u09AC\u09BE\u09B0 \u09B8\u09C0\u09AE\u09BE \u09B8\u09BE\u09AE\u09AF\u09BC\u09BF\u0995\u09AD\u09BE\u09AC\u09C7 \u09AA\u09C2\u09B0\u09CD\u09A3\u0964 \u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u0995\u09BF\u099B\u09C1\u0995\u09CD\u09B7\u09A3 \u09AA\u09B0 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8 \u0985\u09A5\u09AC\u09BE \u09A8\u09A4\u09C1\u09A8 \u09AA\u09BE\u09B0\u09CD\u099F\u09A8\u09BE\u09B0 \u0996\u09C1\u0981\u099C\u09C1\u09A8\u0964",
      ended: "\u098F\u0987 AI \u099A\u09CD\u09AF\u09BE\u099F \u09B8\u09C7\u09B6\u09A8\u099F\u09BF \u09B6\u09C7\u09B7 \u09B9\u09AF\u09BC\u09C7 \u0997\u09C7\u099B\u09C7\u0964 \u09A8\u09A4\u09C1\u09A8 \u099A\u09CD\u09AF\u09BE\u099F \u09B6\u09C1\u09B0\u09C1 \u0995\u09B0\u09C1\u09A8\u0964"
    },
    en: {
      unavailable: "Sorry, Iqraful AI Chat Partner is temporarily unavailable. Please try again shortly.",
      quota: "AI chat capacity is temporarily full. Please wait a moment and try again, or keep searching for a human partner.",
      ended: "This AI chat session has ended. Start a new chat to continue."
    },
    ar: {
      unavailable: "\u0639\u0630\u0631\u064B\u0627\u060C \u0634\u0631\u064A\u0643 \u0627\u0644\u062F\u0631\u062F\u0634\u0629 \u0627\u0644\u0630\u0643\u064A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D \u0645\u0624\u0642\u062A\u064B\u0627. \u064A\u0631\u062C\u0649 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0644\u0627\u062D\u0642\u064B\u0627.",
      quota: "\u062A\u0645 \u0628\u0644\u0648\u063A \u0627\u0644\u062D\u062F \u0627\u0644\u0645\u0624\u0642\u062A \u0644\u062E\u062F\u0645\u0629 \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A. \u064A\u0631\u062C\u0649 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0628\u0639\u062F \u0642\u0644\u064A\u0644.",
      ended: "\u0627\u0646\u062A\u0647\u062A \u062C\u0644\u0633\u0629 \u0627\u0644\u062F\u0631\u062F\u0634\u0629 \u0645\u0639 \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A."
    },
    hi: {
      unavailable: "\u0915\u094D\u0937\u092E\u093E \u0915\u0930\u0947\u0902, Iqraful AI Chat Partner \u0905\u092D\u0940 \u0905\u0938\u094D\u0925\u093E\u092F\u0940 \u0930\u0942\u092A \u0938\u0947 \u0905\u0928\u0941\u092A\u0932\u092C\u094D\u0927 \u0939\u0948\u0964 \u0915\u0943\u092A\u092F\u093E \u0925\u094B\u0921\u093C\u0940 \u0926\u0947\u0930 \u092C\u093E\u0926 \u092A\u094D\u0930\u092F\u093E\u0938 \u0915\u0930\u0947\u0902\u0964",
      quota: "AI \u091A\u0948\u091F \u0938\u0940\u092E\u093E \u0905\u0938\u094D\u0925\u093E\u092F\u0940 \u0930\u0942\u092A \u0938\u0947 \u092A\u0942\u0930\u0940 \u0939\u0948\u0964 \u0915\u0943\u092A\u092F\u093E \u0915\u0941\u091B \u0926\u0947\u0930 \u092C\u093E\u0926 \u092A\u0941\u0928\u0903 \u092A\u094D\u0930\u092F\u093E\u0938 \u0915\u0930\u0947\u0902\u0964",
      ended: "\u092F\u0939 AI \u091A\u0948\u091F \u0938\u0924\u094D\u0930 \u0938\u092E\u093E\u092A\u094D\u0924 \u0939\u094B \u0917\u092F\u093E \u0939\u0948\u0964"
    },
    ur: {
      unavailable: "\u0645\u0639\u0630\u0631\u062A\u060C Iqraful AI Chat Partner \u0639\u0627\u0631\u0636\u06CC \u0637\u0648\u0631 \u067E\u0631 \u062F\u0633\u062A\u06CC\u0627\u0628 \u0646\u06C1\u06CC\u06BA \u06C1\u06D2\u06D4 \u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u06A9\u0686\u06BE \u062F\u06CC\u0631 \u0628\u0639\u062F \u06A9\u0648\u0634\u0634 \u06A9\u0631\u06CC\u06BA\u06D4",
      quota: "AI \u0686\u06CC\u0679 \u06A9\u06CC \u062D\u062F \u0639\u0627\u0631\u0636\u06CC \u0637\u0648\u0631 \u067E\u0631 \u0645\u06A9\u0645\u0644 \u06C1\u06D2\u06D4 \u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u06A9\u0686\u06BE \u062F\u06CC\u0631 \u0628\u0639\u062F \u062F\u0648\u0628\u0627\u0631\u06C1 \u06A9\u0648\u0634\u0634 \u06A9\u0631\u06CC\u06BA\u06D4",
      ended: "\u06CC\u06C1 AI \u0686\u06CC\u0679 \u0633\u06CC\u0634\u0646 \u062E\u062A\u0645 \u06C1\u0648 \u0686\u06A9\u0627 \u06C1\u06D2\u06D4"
    }
  };
  return map[effective][kind];
}
async function activateAiPartner(sessionId, preferredLanguage) {
  sweepHybridCaches();
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data: session } = await admin.from("anon_chat_sessions").select("id, status, current_room_id, queued_at, preferred_language").eq("id", sessionId).maybeSingle();
    if (!session || session.status === "ended") {
      return {
        activated: false,
        status: "ended",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 0
      };
    }
    if (session.status === "matched" && session.current_room_id) {
      const humanMatch = await joinQueueAtomic(sessionId, preferredLanguage);
      return {
        activated: false,
        status: "matched_human",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 0,
        humanMatch
      };
    }
    if (session.status !== "waiting" || !session.queued_at) {
      return {
        activated: false,
        status: "waiting",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: AI_FALLBACK_AFTER_SEC
      };
    }
    const queuedAtMs = Date.parse(session.queued_at);
    const elapsedMs = Number.isFinite(queuedAtMs) ? Math.max(0, Date.now() - queuedAtMs) : 0;
    if (elapsedMs + AI_TIMER_GRACE_MS < AI_FALLBACK_AFTER_MS) {
      return {
        activated: false,
        status: "waiting",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: Math.max(1, Math.ceil((AI_FALLBACK_AFTER_MS - elapsedMs) / 1e3))
      };
    }
    const lastTryHuman = await joinQueueAtomic(sessionId, preferredLanguage);
    if (lastTryHuman.status === "matched" && lastTryHuman.partner) {
      return {
        activated: false,
        status: "matched_human",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 0,
        humanMatch: lastTryHuman
      };
    }
    const waitKey = `${sessionId}:${session.queued_at}`;
    const existing = activeAiByWaitKey.get(waitKey);
    if (existing && !endedAiRooms.has(existing.aiRoomId)) {
      return {
        activated: true,
        status: "matched_ai",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 0,
        aiToken: existing.aiToken,
        roomId: existing.aiRoomId,
        partner: existing.partner,
        greeting: existing.greeting
      };
    }
    const { data: transitioned } = await admin.from("anon_chat_sessions").update({
      status: "idle",
      queued_at: null,
      last_heartbeat: (/* @__PURE__ */ new Date()).toISOString()
    }).eq("id", sessionId).eq("status", "waiting").select("id").maybeSingle();
    if (!transitioned) {
      const recheck = await admin.from("anon_chat_sessions").select("status, current_room_id").eq("id", sessionId).maybeSingle();
      if (recheck.data?.status === "matched" && recheck.data.current_room_id) {
        const humanMatch = await joinQueueAtomic(sessionId, preferredLanguage);
        return {
          activated: false,
          status: "matched_human",
          aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
          secondsRemaining: 0,
          humanMatch
        };
      }
      return {
        activated: false,
        status: "waiting",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 1
      };
    }
    const effectiveLang2 = preferredLanguage !== "any" ? preferredLanguage : session.preferred_language || "en";
    const aiRoomId2 = `ai-${crypto3.createHmac("sha256", HYBRID_SECRET).update(waitKey).digest("hex").slice(0, 24)}`;
    const ctrl = new AbortController();
    activeAiControllers.set(aiRoomId2, ctrl);
    let replyRes2;
    try {
      replyRes2 = await runMultiProviderChatReply({
        userMessage: "",
        preferredLanguage: effectiveLang2,
        isGreeting: true,
        signal: ctrl.signal
      });
    } catch (err) {
      activeAiControllers.delete(aiRoomId2);
      await admin.from("anon_chat_sessions").update({
        status: "waiting",
        queued_at: session.queued_at,
        last_heartbeat: (/* @__PURE__ */ new Date()).toISOString()
      }).eq("id", sessionId).eq("status", "idle");
      const status = err?.status === 429 ? 429 : 503;
      const wrapped = new Error(
        localizedAiError(effectiveLang2, status === 429 ? "quota" : "unavailable")
      );
      wrapped.status = status;
      throw wrapped;
    } finally {
      activeAiControllers.delete(aiRoomId2);
    }
    const greeting2 = {
      id: `ai-greet-${aiRoomId2}`,
      sender: "partner",
      content: replyRes2.reply,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      partnerType: "ai"
    };
    const partner2 = buildAiPartnerPayload(effectiveLang2);
    const aiToken2 = signAiRoomToken({
      sid: sessionId,
      aiRoomId: aiRoomId2,
      lang: effectiveLang2,
      startedAt: Date.now()
    });
    activeAiByWaitKey.set(waitKey, {
      expiresAt: Date.now() + AI_ROOM_TTL_MS,
      aiToken: aiToken2,
      aiRoomId: aiRoomId2,
      greeting: greeting2,
      partner: partner2
    });
    return {
      activated: true,
      status: "matched_ai",
      aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
      secondsRemaining: 0,
      aiToken: aiToken2,
      roomId: aiRoomId2,
      partner: partner2,
      greeting: greeting2,
      provider: replyRes2.provider,
      model: replyRes2.model,
      fallbackUsed: replyRes2.fallbackUsed
    };
  }
  const effectiveLang = preferredLanguage !== "any" ? preferredLanguage : "en";
  const aiRoomId = `ai-${crypto3.createHmac("sha256", HYBRID_SECRET).update(`${sessionId}:local`).digest("hex").slice(0, 24)}`;
  const replyRes = await runMultiProviderChatReply({
    userMessage: "",
    preferredLanguage: effectiveLang,
    isGreeting: true
  });
  const greeting = {
    id: `ai-greet-${aiRoomId}`,
    sender: "partner",
    content: replyRes.reply,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    partnerType: "ai"
  };
  const partner = buildAiPartnerPayload(effectiveLang);
  const aiToken = signAiRoomToken({
    sid: sessionId,
    aiRoomId,
    lang: effectiveLang,
    startedAt: Date.now()
  });
  return {
    activated: true,
    status: "matched_ai",
    aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
    secondsRemaining: 0,
    aiToken,
    roomId: aiRoomId,
    partner,
    greeting,
    provider: replyRes.provider,
    model: replyRes.model,
    fallbackUsed: replyRes.fallbackUsed
  };
}
async function sendAiChatMessage(params) {
  sweepHybridCaches();
  const token = verifyAiRoomToken(params.aiToken, params.sessionId);
  if (!token) {
    const err = new Error("AI chat session expired or invalid.");
    err.status = 401;
    err.roomEnded = true;
    throw err;
  }
  if (endedAiRooms.has(token.aiRoomId)) {
    const err = new Error(localizedAiError(token.lang, "ended"));
    err.status = 410;
    err.roomEnded = true;
    throw err;
  }
  if (!allowAiMessage(params.sessionId)) {
    const err = new Error("You are sending messages too quickly. Please wait a moment.");
    err.status = 429;
    throw err;
  }
  const clean = sanitizeMessageText(params.content);
  const safety = checkChatMessageSafety(params.sessionId, clean);
  if (!safety.ok) {
    const err = new Error(safety.reason || "Message blocked by safety checks.");
    err.status = 422;
    err.warning = err.message;
    throw err;
  }
  const msgId = params.clientMsgId && /^[0-9a-f-]{36}$/i.test(params.clientMsgId) ? params.clientMsgId : crypto3.randomUUID();
  const cacheKey = `${token.aiRoomId}:${msgId}`;
  const cached = handledClientMsgCache.get(cacheKey);
  if (cached) return cached.response;
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = await getSupabaseAdmin();
    const { data: session } = await admin.from("anon_chat_sessions").select("id, status, current_room_id").eq("id", params.sessionId).maybeSingle();
    if (!session || session.status === "ended") {
      const err = new Error(localizedAiError(token.lang, "ended"));
      err.status = 410;
      err.roomEnded = true;
      throw err;
    }
    if (session.status === "matched" && session.current_room_id) {
      markAiRoomEnded(token.aiRoomId);
      const err = new Error("You are now connected to a human partner.");
      err.status = 409;
      err.switchedToHuman = true;
      throw err;
    }
    void admin.from("anon_chat_sessions").update({ last_heartbeat: (/* @__PURE__ */ new Date()).toISOString() }).eq("id", params.sessionId);
  }
  const safeHistory = (params.history ?? []).slice(-MAX_HISTORY_TURNS).map((h) => ({
    role: h.role,
    content: sanitizeMessageText(h.content).slice(0, 700)
  })).filter((h) => h.content.length > 0);
  const ctrl = new AbortController();
  activeAiControllers.set(token.aiRoomId, ctrl);
  let replyRes;
  try {
    replyRes = await runMultiProviderChatReply({
      userMessage: clean,
      history: safeHistory,
      preferredLanguage: token.lang,
      isGreeting: false,
      signal: ctrl.signal
    });
  } catch (err) {
    if (endedAiRooms.has(token.aiRoomId) || ctrl.signal.aborted) {
      const e = new Error(localizedAiError(token.lang, "ended"));
      e.status = 410;
      e.roomEnded = true;
      throw e;
    }
    const status = err?.status === 429 ? 429 : 503;
    const wrapped = new Error(
      localizedAiError(token.lang, status === 429 ? "quota" : "unavailable")
    );
    wrapped.status = status;
    throw wrapped;
  } finally {
    if (activeAiControllers.get(token.aiRoomId) === ctrl) {
      activeAiControllers.delete(token.aiRoomId);
    }
  }
  if (endedAiRooms.has(token.aiRoomId)) {
    const e = new Error(localizedAiError(token.lang, "ended"));
    e.status = 410;
    e.roomEnded = true;
    throw e;
  }
  const now = (/* @__PURE__ */ new Date()).toISOString();
  const result = {
    ok: true,
    userMessage: {
      id: msgId,
      sender: "self",
      content: clean,
      createdAt: now
    },
    aiMessage: {
      id: `ai-reply-${crypto3.createHash("sha256").update(cacheKey).digest("hex").slice(0, 20)}`,
      sender: "partner",
      content: replyRes.reply,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      partnerType: "ai"
    },
    provider: replyRes.provider,
    model: replyRes.model,
    fallbackUsed: replyRes.fallbackUsed
  };
  handledClientMsgCache.set(cacheKey, {
    expiresAt: Date.now() + 5 * 6e4,
    response: result
  });
  return result;
}
async function checkHumanMatchAvailable(sessionId, preferredLanguage) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (!caps.supabaseSchemaReady || !isSupabaseConfigured()) {
    return { available: false, waitingCount: 0 };
  }
  const admin = await getSupabaseAdmin();
  const { data: self } = await admin.from("anon_chat_sessions").select("id, client_hash, status").eq("id", sessionId).maybeSingle();
  if (!self || self.status === "ended" || self.status === "matched") {
    return { available: false, waitingCount: 0 };
  }
  const activeCutoff = new Date(Date.now() - HEARTBEAT_ACTIVE_MS2).toISOString();
  const { data: candidates } = await admin.from("anon_chat_sessions").select("client_hash, country_label, preferred_language, queued_at").neq("id", sessionId).eq("status", "waiting").is("current_room_id", null).gt("last_heartbeat", activeCutoff).order("queued_at", { ascending: true }).limit(12);
  if (!candidates || candidates.length === 0) {
    return { available: false, waitingCount: 0 };
  }
  const compatible = candidates.filter((c) => {
    if (c.client_hash === self.client_hash) return false;
    if (preferredLanguage !== "any" && c.preferred_language !== "any" && c.preferred_language !== preferredLanguage) {
      return false;
    }
    return true;
  });
  if (compatible.length === 0) {
    return { available: false, waitingCount: candidates.length };
  }
  const hexHashRe = /^[a-f0-9]{16,64}$/i;
  const selfHash = String(self.client_hash || "");
  const candidateHashes = compatible.map((c) => String(c.client_hash || "")).filter((h) => hexHashRe.test(h));
  const blockedSet = /* @__PURE__ */ new Set();
  if (hexHashRe.test(selfHash) && candidateHashes.length > 0) {
    const { data: blocks } = await admin.from("anon_chat_blocks").select("blocker_hash, blocked_hash").gt("expires_at", (/* @__PURE__ */ new Date()).toISOString()).or(
      `and(blocker_hash.eq.${selfHash},blocked_hash.in.(${candidateHashes.join(",")})),and(blocked_hash.eq.${selfHash},blocker_hash.in.(${candidateHashes.join(",")}))`
    );
    for (const b of blocks ?? []) {
      if (b.blocker_hash === selfHash) blockedSet.add(b.blocked_hash);
      if (b.blocked_hash === selfHash) blockedSet.add(b.blocker_hash);
    }
  }
  const pick = compatible.find((c) => !blockedSet.has(c.client_hash));
  if (!pick) {
    return { available: false, waitingCount: compatible.length };
  }
  return {
    available: true,
    waitingCount: compatible.length,
    preview: {
      countryLabel: pick.country_label || "Global",
      language: pick.preferred_language || "any"
    }
  };
}
async function switchFromAiToHuman(params) {
  if (params.aiToken) {
    const token = verifyAiRoomToken(params.aiToken, params.sessionId);
    if (token) {
      markAiRoomEnded(token.aiRoomId);
    }
  }
  return joinQueueAtomic(params.sessionId, params.preferredLanguage);
}
function endAiChatSession(sessionId, aiToken) {
  if (!aiToken) return { ok: true };
  const token = verifyAiRoomToken(aiToken, sessionId);
  if (token) {
    markAiRoomEnded(token.aiRoomId);
  }
  return { ok: true };
}

// server/lib/anonChatRoutes.ts
var sessionBootBuckets = /* @__PURE__ */ new Map();
function allowSessionBootstrap(ipHash) {
  const now = Date.now();
  const list = (sessionBootBuckets.get(ipHash) ?? []).filter((t) => now - t < 6e4);
  if (list.length >= 40) return false;
  list.push(now);
  sessionBootBuckets.set(ipHash, list);
  return true;
}
function readToken(req, bodyToken) {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ")) return auth.slice(7).trim();
  if (typeof bodyToken === "string" && bodyToken.length > 0) return bodyToken.trim();
  return null;
}
function parseBodySafe(raw) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      return {};
    }
  }
  return {};
}
var langSchema = z.enum(["any", "en", "bn", "ar", "hi", "ur"]).default("any");
function createAnonChatRouter() {
  const router = express.Router();
  router.use("/leave", express.text({ type: "text/plain", limit: "4kb" }));
  router.get("/config", async (_req, res) => {
    try {
      const config = await getPublicChatConfig();
      res.setHeader("Cache-Control", "no-store");
      res.json(config);
    } catch {
      res.status(503).json({
        realtimeEnabled: false,
        supabaseUrl: null,
        supabaseAnonKey: null,
        transport: "server_http_sync",
        backend: "server_memory_fallback",
        supabaseConfigured: false,
        supabaseSchemaReady: false,
        realtimeBroadcastOk: false,
        missingMigration: "002_anonymous_chat.sql"
      });
    }
  });
  router.get("/status", async (req, res) => {
    try {
      const probe = req.query.probe === "1";
      const status = await getAnonChatStatus(probe);
      res.setHeader("Cache-Control", "no-store");
      res.json(status);
    } catch {
      res.status(503).json({
        onlineCount: 0,
        waitingCount: 0,
        activeRooms: 0,
        backend: "server_memory_fallback",
        transport: "http_sync",
        supabaseConfigured: false,
        supabaseChatReady: false
      });
    }
  });
  const sessionSchema = z.object({
    sessionToken: z.string().optional(),
    deviceKey: z.string().min(8).max(120).optional(),
    preferredLanguage: langSchema
  });
  router.post("/session", async (req, res) => {
    const ipHash = extractIpHash(req);
    if (!allowSessionBootstrap(ipHash)) {
      return res.status(429).json({ error: "Too many chat sessions created. Please wait a minute." });
    }
    const parsed = sessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid session request." });
    }
    try {
      const country = extractCountryFromReq(req);
      const token = readToken(req, parsed.data.sessionToken);
      const data = await initOrResumeSession({
        sessionToken: token ?? void 0,
        deviceKey: parsed.data.deviceKey,
        preferredLanguage: parsed.data.preferredLanguage,
        country
      });
      const senderTag = data.channelName ? computeSenderTag(data.channelName, data.sessionId) : "";
      const { sessionId: _omit, ...clientSafe } = data;
      return res.json({ ...clientSafe, senderTag });
    } catch (err) {
      return res.status(500).json({ error: err.message || "Unable to start chat session." });
    }
  });
  router.get("/sync", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session expired or invalid." });
    try {
      const data = await syncSessionState(sid);
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      res.setHeader("Cache-Control", "no-store");
      return res.json({ ...data, senderTag });
    } catch {
      return res.status(500).json({ error: "Unable to sync chat state." });
    }
  });
  router.post("/heartbeat", async (req, res) => {
    const sid = verifySessionToken(readToken(req, req.body?.sessionToken));
    if (!sid) return res.status(401).json({ error: "Chat session expired." });
    try {
      const data = await syncSessionState(sid);
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      return res.json({ ok: true, ...data, senderTag });
    } catch {
      return res.status(500).json({ error: "Heartbeat failed." });
    }
  });
  const queueSchema = z.object({
    preferredLanguage: langSchema
  });
  router.post("/queue/join", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = queueSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid language preference." });
    try {
      const data = await joinQueueAtomic(sid, parsed.data.preferredLanguage);
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      return res.json({ ...data, senderTag });
    } catch (err) {
      const msg = err.message || "";
      if (msg.startsWith("RATE_LIMIT:")) return res.status(429).json({ error: msg.slice(11) });
      if (msg.startsWith("SESSION_EXPIRED:")) return res.status(401).json({ error: msg.slice(16) });
      return res.status(500).json({ error: "Matchmaking is temporarily unavailable." });
    }
  });
  router.post("/queue/cancel", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    try {
      const data = await cancelQueue(sid);
      return res.json(data);
    } catch {
      return res.status(500).json({ error: "Could not cancel queue." });
    }
  });
  const messageSchema = z.object({
    content: z.string().min(1).max(1200),
    clientMsgId: z.string().max(80).optional()
  });
  router.post("/message", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = messageSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Please enter a valid message (1\u20131000 characters)." });
    try {
      const result = await sendChatMessage({
        sessionId: sid,
        content: parsed.data.content,
        clientMsgId: parsed.data.clientMsgId
      });
      return res.json(result);
    } catch (err) {
      const msg = err.message || "";
      if (msg.startsWith("WARNING:")) return res.status(422).json({ warning: msg.slice(8), error: msg.slice(8) });
      if (msg.startsWith("NOT_MATCHED:")) return res.status(409).json({ error: msg.slice(12) });
      if (msg.startsWith("ROOM_ENDED:")) return res.status(410).json({ error: msg.slice(11), roomEnded: true });
      return res.status(500).json({ error: "Unable to send message right now." });
    }
  });
  router.post("/typing", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const isTyping = Boolean(req.body?.isTyping);
    try {
      await broadcastTyping(sid, isTyping);
      return res.json({ ok: true });
    } catch {
      return res.json({ ok: false });
    }
  });
  router.post("/end", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    try {
      await endActiveRoom(sid, "ended");
      return res.json({ ok: true, reason: "ended" });
    } catch {
      return res.status(500).json({ error: "Unable to end chat." });
    }
  });
  router.post("/next", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const parsed = queueSchema.safeParse(req.body ?? {});
    const lang = parsed.success ? parsed.data.preferredLanguage : "any";
    try {
      await endActiveRoom(sid, "next");
      const data = await joinQueueAtomic(sid, lang);
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      return res.json({ ...data, senderTag });
    } catch (err) {
      const msg = err.message || "";
      if (msg.startsWith("RATE_LIMIT:")) return res.status(429).json({ error: msg.slice(11) });
      return res.status(500).json({ error: "Unable to search for a new partner." });
    }
  });
  router.post("/block", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    try {
      const result = await blockPartnerAndEnd(sid);
      return res.json(result);
    } catch {
      return res.status(500).json({ error: "Unable to block user." });
    }
  });
  const reportSchema = z.object({
    reason: z.enum(["spam", "harassment", "inappropriate", "scam", "other"]),
    details: z.string().max(500).optional(),
    alsoBlock: z.boolean().default(true)
  });
  router.post("/report", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const parsed = reportSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid report submission." });
    try {
      const result = await reportPartner({
        sessionId: sid,
        reason: parsed.data.reason,
        details: parsed.data.details ?? "",
        alsoBlock: parsed.data.alsoBlock
      });
      return res.json(result);
    } catch {
      return res.status(500).json({ error: "Unable to submit report." });
    }
  });
  router.post("/leave", async (req, res) => {
    const body = parseBodySafe(req.body);
    const sid = verifySessionToken(readToken(req, body.sessionToken));
    if (!sid) return res.status(200).json({ ok: true });
    try {
      await endActiveRoom(sid, "left");
    } catch {
    }
    return res.json({ ok: true });
  });
  router.post("/ai/activate", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = queueSchema.safeParse(req.body ?? {});
    const lang = parsed.success ? parsed.data.preferredLanguage : "any";
    try {
      const result = await activateAiPartner(sid, lang);
      if (result.status === "matched_human" && result.humanMatch) {
        const senderTag = result.humanMatch.channelName ? computeSenderTag(result.humanMatch.channelName, sid) : "";
        return res.json({
          ...result,
          humanMatch: { ...result.humanMatch, senderTag }
        });
      }
      return res.json(result);
    } catch (err) {
      const e = err;
      return res.status(e.status || 503).json({
        error: e.message || "AI chat partner is temporarily unavailable."
      });
    }
  });
  const aiHistoryItemSchema = z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(1e3)
  });
  const aiMessageSchema = z.object({
    aiToken: z.string().min(20).max(1500),
    content: z.string().min(1).max(1200),
    clientMsgId: z.string().max(80).optional(),
    history: z.array(aiHistoryItemSchema).max(20).optional()
  });
  router.post("/ai/message", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = aiMessageSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "Please enter a valid message (1\u20131000 characters)." });
    }
    try {
      const result = await sendAiChatMessage({
        sessionId: sid,
        aiToken: parsed.data.aiToken,
        content: parsed.data.content,
        history: parsed.data.history,
        clientMsgId: parsed.data.clientMsgId
      });
      return res.json(result);
    } catch (err) {
      const e = err;
      return res.status(e.status || 503).json({
        error: e.message || "Unable to get a reply from AI Chat Partner.",
        warning: e.warning,
        roomEnded: e.roomEnded,
        switchedToHuman: e.switchedToHuman
      });
    }
  });
  router.post("/ai/check-human", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const parsed = queueSchema.safeParse(req.body ?? {});
    const lang = parsed.success ? parsed.data.preferredLanguage : "any";
    try {
      const result = await checkHumanMatchAvailable(sid, lang);
      return res.json(result);
    } catch {
      return res.json({ available: false, waitingCount: 0 });
    }
  });
  const aiSwitchSchema = z.object({
    aiToken: z.string().max(1500).optional(),
    preferredLanguage: langSchema
  });
  router.post("/ai/switch-human", async (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = aiSwitchSchema.safeParse(req.body ?? {});
    const lang = parsed.success ? parsed.data.preferredLanguage : "any";
    try {
      const data = await switchFromAiToHuman({
        sessionId: sid,
        aiToken: parsed.success ? parsed.data.aiToken : void 0,
        preferredLanguage: lang
      });
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      return res.json({ ...data, senderTag });
    } catch (err) {
      const msg = err.message || "";
      if (msg.startsWith("RATE_LIMIT:")) return res.status(429).json({ error: msg.slice(11) });
      return res.status(500).json({ error: "Unable to switch to human chat right now." });
    }
  });
  router.post("/ai/end", (req, res) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const aiToken = typeof req.body?.aiToken === "string" ? req.body.aiToken : void 0;
    return res.json(endAiChatSession(sid, aiToken));
  });
  return router;
}

// server/lib/providers.ts
var DEFAULT_UA = "IqrafulGlobalSearch/1.0 (+https://iqraful.search; Arif Bin Younus)";
var gdeltCooldownUntil = 0;
var newsCache = /* @__PURE__ */ new Map();
var trendingCache = null;
var trendingInFlight = null;
function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}
async function fetchJsonWithTimeout(url, init = {}, timeoutMs = 8e3) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "application/json",
        ...init.headers ?? {}
      }
    });
    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}
async function fetchTextWithTimeout(url, timeoutMs = 8e3) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": DEFAULT_UA, Accept: "application/xml,text/xml,application/rss+xml,*/*" }
    });
    if (!res.ok) throw new Error(`Upstream HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}
function stripTags(input) {
  return input.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/\s+/g, " ").trim();
}
function domainOf2(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
function getSerpApiKey2() {
  return process.env.SERPAPI_KEY?.trim() || process.env.SERPAPI_API_KEY?.trim() || void 0;
}
function getProvidersStatus() {
  return {
    gemini: { configured: isGeminiConfigured(), envVar: "GEMINI_API_KEY", role: "Primary AI Search, Grounding, Vision & Live Voice" },
    groq: { configured: Boolean(process.env.GROQ_API_KEY?.trim()), envVar: "GROQ_API_KEY", role: "Fallback AI Synthesis (Dynamic Model)" },
    openrouter: { configured: Boolean(process.env.OPENROUTER_API_KEY?.trim()), envVar: "OPENROUTER_API_KEY", role: "Fallback AI Synthesis (Free Router)" },
    brave: { configured: Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim()), envVar: "BRAVE_SEARCH_API_KEY", role: "Web Search Upgrade" },
    tavily: { configured: Boolean(process.env.TAVILY_API_KEY?.trim()), envVar: "TAVILY_API_KEY", role: "Web Evidence Retrieval Upgrade" },
    unsplash: { configured: Boolean(process.env.UNSPLASH_ACCESS_KEY?.trim()), envVar: "UNSPLASH_ACCESS_KEY", role: "Image Search Upgrade" },
    pixabay: { configured: Boolean(process.env.PIXABAY_API_KEY?.trim()), envVar: "PIXABAY_API_KEY", role: "Image Search Upgrade" },
    youtube: { configured: Boolean(process.env.YOUTUBE_API_KEY?.trim()), envVar: "YOUTUBE_API_KEY", role: "YouTube Data API v3" },
    serpapi: { configured: Boolean(getSerpApiKey2()), envVar: "SERPAPI_KEY", role: "Shopping Merchant Feed & Web Evidence Fallback" },
    openApisActive: [
      "DuckDuckGo Instant Answer",
      "Wikipedia OpenSearch",
      "Wikimedia Commons",
      "Internet Archive Video & Texts",
      "GDELT DOC 2.0",
      "World RSS Feeds",
      "OpenAlex & Crossref",
      "Open Library & arXiv",
      "OpenStreetMap Nominatim"
    ]
  };
}
async function searchSuggestions(query, language = "en") {
  const q = normalizeQueryUnicode(query);
  if (q.length < 2) return [];
  const plan = buildMultilingualSearchPlan(q, sanitizeSupportedLanguage(language));
  const wikiLang = plan.detectedLanguage;
  try {
    const data = await fetchJsonWithTimeout(
      `https://${wikiLang}.wikipedia.org/w/api.php?action=opensearch&limit=8&namespace=0&format=json&utf8=1&search=${encodeURIComponent(q)}`,
      {},
      4e3
    );
    if (Array.isArray(data?.[1]) && data[1].length > 0) {
      return data[1].slice(0, 7);
    }
  } catch {
  }
  try {
    const ddg = await fetchJsonWithTimeout(
      `https://duckduckgo.com/ac/?q=${encodeURIComponent(q)}&type=list`,
      {},
      4e3
    );
    if (Array.isArray(ddg)) {
      return ddg.map((i) => i.phrase ?? "").filter(Boolean).slice(0, 7);
    }
  } catch {
  }
  return [];
}
async function searchWeb(params) {
  const rawQuery = normalizeQueryUnicode(params.query);
  const plan = buildMultilingualSearchPlan(rawQuery, sanitizeSupportedLanguage(params.language));
  const effectiveQuery = params.domainFilter?.trim() ? `${rawQuery} site:${params.domainFilter.trim().replace(/^https?:\/\//, "").split("/")[0]}` : rawQuery;
  const lang = plan.detectedLanguage;
  const nativeWikiQuery = plan.nativeKeywords || rawQuery;
  const page = Math.max(1, Math.min(5, params.page ?? 1));
  const results = [];
  const providersUsed = [];
  const seenUrls = /* @__PURE__ */ new Set();
  let aiOverview;
  const pushUnique = (item) => {
    if (!isSafeHttpUrl(item.url)) return;
    const key = item.url.replace(/\/$/, "");
    if (seenUrls.has(key)) return;
    seenUrls.add(key);
    results.push(item);
  };
  const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (braveKey) {
    try {
      const freshness = params.dateFilter === "day" ? "&freshness=pd" : params.dateFilter === "week" ? "&freshness=pw" : params.dateFilter === "month" ? "&freshness=pm" : "";
      const data = await fetchJsonWithTimeout(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(effectiveQuery)}&count=12&offset=${(page - 1) * 10}${freshness}`,
        { headers: { "X-Subscription-Token": braveKey } }
      );
      for (const r of data.web?.results ?? []) {
        if (r.title && r.url) {
          pushUnique({
            title: stripTags(r.title),
            url: r.url,
            domain: domainOf2(r.url),
            snippet: stripTags(r.description ?? ""),
            publishedAt: r.age,
            source: "Brave Search"
          });
        }
      }
      if ((data.web?.results ?? []).length > 0) providersUsed.push("Brave Search");
    } catch {
    }
  }
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (tavilyKey && results.length < 6) {
    try {
      const data = await fetchJsonWithTimeout("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: tavilyKey,
          query: effectiveQuery,
          max_results: 10,
          include_answer: true
        })
      });
      if (data.answer && !aiOverview) aiOverview = data.answer;
      for (const r of data.results ?? []) {
        if (r.title && r.url) {
          pushUnique({
            title: stripTags(r.title),
            url: r.url,
            domain: domainOf2(r.url),
            snippet: stripTags(r.content ?? ""),
            publishedAt: r.published_date,
            source: "Tavily"
          });
        }
      }
      if ((data.results ?? []).length > 0) providersUsed.push("Tavily");
    } catch {
    }
  }
  const parallelTasks = [];
  if (params.includeAi && isGeminiConfigured() && !isGeminiInQuotaCooldown() && page === 1 && !aiOverview) {
    parallelTasks.push(
      withTimeout(runGroundedWebSearch(effectiveQuery, lang), 4e3).then((grounded) => {
        if (grounded.overview && !aiOverview) aiOverview = grounded.overview;
        for (const c of grounded.citations) {
          pushUnique({
            title: c.title,
            url: c.url,
            domain: c.domain,
            snippet: `Verified web source retrieved for "${rawQuery}".`,
            source: "Google Search Grounding"
          });
        }
        if (grounded.citations.length > 0) providersUsed.push("Gemini Google Search Grounding");
      }).catch((err) => {
        handleGeminiError(err, "web_search_grounding");
      })
    );
  }
  parallelTasks.push(
    fetchJsonWithTimeout(
      `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(nativeWikiQuery)}&srlimit=8&sroffset=${(page - 1) * 8}&format=json&utf8=1`
    ).then((wiki) => {
      const items = wiki.query?.search ?? [];
      for (const item of items) {
        const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`;
        pushUnique({
          title: `${item.title} \u2014 Wikipedia`,
          url,
          domain: `${lang}.wikipedia.org`,
          snippet: stripTags(item.snippet),
          publishedAt: item.timestamp ? item.timestamp.slice(0, 10) : void 0,
          source: lang === "bn" ? "\u09AC\u09BE\u0982\u09B2\u09BE Wikipedia" : "Wikipedia"
        });
      }
      if (items.length > 0) providersUsed.push(lang === "bn" ? "\u09AC\u09BE\u0982\u09B2\u09BE Wikipedia" : "Wikipedia");
    }).catch(() => {
    })
  );
  if (lang === "bn" && plan.supplementaryEnQuery && page === 1) {
    parallelTasks.push(
      fetchJsonWithTimeout(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(plan.supplementaryEnQuery)}&srlimit=4&format=json&utf8=1`
      ).then((wiki) => {
        const items = wiki.query?.search ?? [];
        for (const item of items) {
          const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`;
          pushUnique({
            title: `${item.title} \u2014 Wikipedia`,
            url,
            domain: "en.wikipedia.org",
            snippet: stripTags(item.snippet),
            publishedAt: item.timestamp ? item.timestamp.slice(0, 10) : void 0,
            source: "English Wikipedia"
          });
        }
        if (items.length > 0) providersUsed.push("English Wikipedia");
      }).catch(() => {
      })
    );
  }
  if (page === 1) {
    const ddgQuery = plan.supplementaryEnQuery || rawQuery;
    parallelTasks.push(
      fetchJsonWithTimeout(
        `https://api.duckduckgo.com/?q=${encodeURIComponent(ddgQuery)}&format=json&no_redirect=1&no_html=1`
      ).then((ddg) => {
        let added = 0;
        if (ddg.AbstractText && ddg.AbstractURL) {
          pushUnique({
            title: ddg.Heading || rawQuery,
            url: ddg.AbstractURL,
            domain: domainOf2(ddg.AbstractURL),
            snippet: stripTags(ddg.AbstractText),
            source: "DuckDuckGo Instant Answer"
          });
          added++;
        }
        for (const topic of ddg.RelatedTopics ?? []) {
          if (topic.FirstURL && topic.Text) {
            pushUnique({
              title: stripTags(topic.Text).split(" - ")[0].slice(0, 100),
              url: topic.FirstURL,
              domain: domainOf2(topic.FirstURL),
              snippet: stripTags(topic.Text),
              source: "DuckDuckGo"
            });
            added++;
          }
        }
        if (added > 0) providersUsed.push("DuckDuckGo");
      }).catch(() => {
      })
    );
  }
  await Promise.all(parallelTasks);
  const filteredResults = params.domainFilter?.trim() ? results.filter((r) => r.domain.toLowerCase().includes(params.domainFilter.trim().toLowerCase())) : results;
  if (lang === "bn") {
    filteredResults.sort((a, b) => {
      const aBn = hasBengaliScript(a.title) || hasBengaliScript(a.snippet) || a.domain.startsWith("bn.") ? 1 : 0;
      const bBn = hasBengaliScript(b.title) || hasBengaliScript(b.snippet) || b.domain.startsWith("bn.") ? 1 : 0;
      return bBn - aBn;
    });
  }
  const related = await searchSuggestions(rawQuery, lang);
  return {
    query: rawQuery,
    detectedLanguage: lang,
    page,
    providers: Array.from(new Set(providersUsed)),
    aiOverview,
    results: filteredResults,
    relatedSearches: related.filter((s) => s.toLowerCase() !== rawQuery.toLowerCase()).slice(0, 6)
  };
}
async function searchImages(query, page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const mediaQuery = plan.detectedLanguage === "bn" && plan.supplementaryEnQuery ? plan.supplementaryEnQuery : originalQuery;
  const results = [];
  const providers = [];
  const unsplashKey = process.env.UNSPLASH_ACCESS_KEY?.trim();
  if (unsplashKey) {
    try {
      const data = await fetchJsonWithTimeout(
        `https://api.unsplash.com/search/photos?query=${encodeURIComponent(mediaQuery)}&page=${page}&per_page=18`,
        { headers: { Authorization: `Client-ID ${unsplashKey}` } }
      );
      for (const item of data.results ?? []) {
        if (item.urls?.regular && item.links?.html && isSafeHttpUrl(item.urls.regular) && isSafeHttpUrl(item.links.html)) {
          results.push({
            title: item.alt_description || item.description || originalQuery,
            imageUrl: item.urls.regular,
            thumbUrl: item.urls.small && isSafeHttpUrl(item.urls.small) ? item.urls.small : item.urls.regular,
            sourceUrl: item.links.html,
            width: item.width,
            height: item.height,
            license: "Unsplash License",
            author: item.user?.name,
            provider: "Unsplash"
          });
        }
      }
      if ((data.results ?? []).length > 0) providers.push("Unsplash");
    } catch {
    }
  }
  const pixabayKey = process.env.PIXABAY_API_KEY?.trim();
  if (pixabayKey && results.length < 12) {
    try {
      const data = await fetchJsonWithTimeout(
        `https://pixabay.com/api/?key=${encodeURIComponent(pixabayKey)}&q=${encodeURIComponent(mediaQuery)}&image_type=photo&page=${page}&per_page=18&safesearch=true`
      );
      for (const h of data.hits ?? []) {
        if (h.webformatURL && h.pageURL && isSafeHttpUrl(h.webformatURL) && isSafeHttpUrl(h.pageURL)) {
          results.push({
            title: h.tags || originalQuery,
            imageUrl: h.largeImageURL && isSafeHttpUrl(h.largeImageURL) ? h.largeImageURL : h.webformatURL,
            thumbUrl: h.webformatURL,
            sourceUrl: h.pageURL,
            width: h.imageWidth,
            height: h.imageHeight,
            license: "Pixabay Content License",
            author: h.user,
            provider: "Pixabay"
          });
        }
      }
      if ((data.hits ?? []).length > 0) providers.push("Pixabay");
    } catch {
    }
  }
  const seenSourceUrls = /* @__PURE__ */ new Set();
  const runCommonsSearch = async (term, limit) => {
    try {
      const offset = (page - 1) * 18;
      const wiki = await fetchJsonWithTimeout(
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(term + " filetype:bitmap")}&gsrlimit=${limit}&gsroffset=${offset}&prop=imageinfo&iiprop=url|size|extmetadata|mime&iiurlwidth=640&format=json`
      );
      const pages = Object.values(wiki.query?.pages ?? {});
      let count = 0;
      for (const p of pages) {
        const info = p.imageinfo?.[0];
        if (!info?.thumburl || !info.descriptionurl || !isSafeHttpUrl(info.thumburl) || !isSafeHttpUrl(info.descriptionurl)) continue;
        if (info.width && info.width < 200) continue;
        if (seenSourceUrls.has(info.descriptionurl)) continue;
        seenSourceUrls.add(info.descriptionurl);
        results.push({
          title: p.title.replace(/^File:/, "").replace(/\.[a-zA-Z0-9]+$/, "").replace(/_/g, " "),
          imageUrl: info.url && isSafeHttpUrl(info.url) ? info.url : info.thumburl,
          thumbUrl: info.thumburl,
          sourceUrl: info.descriptionurl,
          width: info.width,
          height: info.height,
          license: stripTags(info.extmetadata?.LicenseShortName?.value ?? "Wikimedia Commons"),
          author: stripTags(info.extmetadata?.Artist?.value ?? ""),
          provider: "Wikimedia Commons"
        });
        count++;
      }
      if (count > 0 && !providers.includes("Wikimedia Commons")) providers.push("Wikimedia Commons");
    } catch {
    }
  };
  await runCommonsSearch(plan.nativeKeywords || originalQuery, 14);
  if (results.length < 10 && plan.detectedLanguage === "bn" && plan.supplementaryEnQuery) {
    await runCommonsSearch(plan.supplementaryEnQuery, 14);
  }
  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, page, providers, results };
}
async function searchVideos(query, page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const results = [];
  const providers = [];
  const seenUrls = /* @__PURE__ */ new Set();
  const ytKey = process.env.YOUTUBE_API_KEY?.trim();
  if (ytKey) {
    try {
      const ytLangParam = plan.detectedLanguage === "bn" ? "&relevanceLanguage=bn" : "";
      const data = await fetchJsonWithTimeout(
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=12&q=${encodeURIComponent(originalQuery)}${ytLangParam}&key=${encodeURIComponent(ytKey)}`
      );
      for (const item of data.items ?? []) {
        const videoId = item.id?.videoId;
        if (!videoId || !item.snippet?.title) continue;
        const url = `https://www.youtube.com/watch?v=${videoId}`;
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        results.push({
          title: stripTags(item.snippet.title),
          url,
          thumbUrl: item.snippet.thumbnails?.high?.url || item.snippet.thumbnails?.medium?.url || "",
          channel: item.snippet.channelTitle || "YouTube",
          description: stripTags(item.snippet.description ?? ""),
          publishedAt: item.snippet.publishedAt?.slice(0, 10),
          provider: "YouTube Data API"
        });
      }
      if ((data.items ?? []).length > 0) providers.push("YouTube Data API");
    } catch {
    }
  }
  const runArchiveVideoSearch = async (term) => {
    try {
      const ia = await fetchJsonWithTimeout(
        `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(${term}) AND mediatype:movies`)}&fl[]=identifier,title,description,creator,publicdate&rows=12&page=${page}&output=json`
      );
      const docs = ia.response?.docs ?? [];
      for (const d of docs) {
        if (!d.identifier || !d.title) continue;
        const url = `https://archive.org/details/${encodeURIComponent(d.identifier)}`;
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        const desc = Array.isArray(d.description) ? d.description.join(" ") : d.description ?? "";
        const creator = Array.isArray(d.creator) ? d.creator[0] : d.creator ?? "Internet Archive";
        results.push({
          title: stripTags(d.title),
          url,
          thumbUrl: `https://archive.org/services/img/${encodeURIComponent(d.identifier)}`,
          channel: stripTags(creator || "Internet Archive"),
          description: stripTags(desc).slice(0, 220),
          publishedAt: d.publicdate ? d.publicdate.slice(0, 10) : void 0,
          provider: "Internet Archive"
        });
      }
      if (docs.length > 0 && !providers.includes("Internet Archive")) providers.push("Internet Archive");
    } catch {
    }
  };
  await runArchiveVideoSearch(plan.nativeKeywords || originalQuery);
  if (results.length < 6 && plan.detectedLanguage === "bn" && plan.supplementaryEnQuery) {
    await runArchiveVideoSearch(plan.supplementaryEnQuery);
  }
  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, page, providers, results };
}
var TOPIC_RSS_FEEDS = {
  world: [
    { name: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
    { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml" }
  ],
  technology: [
    { name: "BBC Technology", url: "https://feeds.bbci.co.uk/news/technology/rss.xml" },
    { name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index" }
  ],
  science: [
    { name: "BBC Science", url: "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml" },
    { name: "ScienceDaily", url: "https://www.sciencedaily.com/rss/top/science.xml" }
  ],
  business: [
    { name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml" }
  ],
  education: [
    { name: "BBC Education", url: "https://feeds.bbci.co.uk/news/education/rss.xml" }
  ],
  politics: [
    { name: "BBC Politics", url: "https://feeds.bbci.co.uk/news/politics/rss.xml" }
  ]
};
function parseRssItems(xml, publisher, topic) {
  const items = [];
  const itemRegex = /<item\b[\s\S]*?<\/item>/gi;
  const matches = xml.match(itemRegex) ?? [];
  for (const raw of matches.slice(0, 12)) {
    const title = raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
    const link = raw.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] ?? "";
    const desc = raw.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1] ?? "";
    const pubDate = raw.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] ?? "";
    const imgMatch = raw.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i)?.[1] || raw.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]+type=["']image/i)?.[1];
    const cleanUrl = stripTags(link);
    if (title && isSafeHttpUrl(cleanUrl)) {
      items.push({
        title: stripTags(title),
        url: cleanUrl,
        publisher,
        publishedAt: pubDate ? new Date(stripTags(pubDate)).toISOString().slice(0, 10) : "",
        snippet: stripTags(desc).slice(0, 220),
        imageUrl: imgMatch && isSafeHttpUrl(imgMatch) ? imgMatch : void 0,
        topic,
        provider: "World RSS"
      });
    }
  }
  return items;
}
async function searchNews(params) {
  const topic = (params.topic || "world").toLowerCase();
  const query = normalizeQueryUnicode(params.query ?? "");
  const plan = buildMultilingualSearchPlan(query, sanitizeSupportedLanguage(params.language));
  const isBangla = plan.detectedLanguage === "bn" || params.language === "bn";
  const cacheKey = `${topic}|${isBangla ? "bn" : "global"}|${query.toLowerCase()}|${(params.country ?? "").toLowerCase()}`;
  const cached = newsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }
  const results = [];
  const providers = [];
  const seen = /* @__PURE__ */ new Set();
  const pushUnique = (item) => {
    if (!isSafeHttpUrl(item.url) || seen.has(item.url)) return;
    seen.add(item.url);
    results.push(item);
  };
  const tasks = [];
  if (isBangla) {
    const bnFeeds = query ? [
      {
        name: "Google News \u09AC\u09BE\u0982\u09B2\u09BE",
        url: `https://news.google.com/rss/search?q=${encodeURIComponent(plan.nativeKeywords || query)}&hl=bn&gl=BD&ceid=BD:bn`,
        prefiltered: true
      },
      { name: "BBC \u09AC\u09BE\u0982\u09B2\u09BE", url: "https://feeds.bbci.co.uk/bengali/rss.xml" }
    ] : [
      { name: "BBC \u09AC\u09BE\u0982\u09B2\u09BE", url: "https://feeds.bbci.co.uk/bengali/rss.xml" },
      { name: "Google News \u09AC\u09BE\u0982\u09B2\u09BE", url: "https://news.google.com/rss?hl=bn&gl=BD&ceid=BD:bn" }
    ];
    for (const feed of bnFeeds) {
      tasks.push(
        fetchTextWithTimeout(feed.url, 4500).then((xml) => {
          const parsed = parseRssItems(xml, feed.name, topic);
          const terms = (plan.nativeKeywords || query).split(/\s+/).map((t) => t.trim()).filter((t) => t.length >= 2);
          const filtered = !query || feed.prefiltered ? parsed : parsed.filter(
            (i) => terms.some(
              (term) => i.title.includes(term) || i.snippet.includes(term)
            )
          );
          for (const item of filtered) pushUnique(item);
          if (filtered.length > 0) providers.push(feed.name);
        }).catch(() => {
        })
      );
    }
  }
  const gdeltBaseQuery = plan.detectedLanguage === "bn" && plan.supplementaryEnQuery ? plan.supplementaryEnQuery : query;
  const gdeltQuery = gdeltBaseQuery ? `${gdeltBaseQuery}${params.country ? ` sourcecountry:${params.country}` : ""}` : topic === "world" ? "international OR global" : topic;
  if (Date.now() >= gdeltCooldownUntil) {
    tasks.push(
      fetchJsonWithTimeout(
        `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(gdeltQuery)}&mode=ArtList&maxrecords=18&sort=DateDesc&format=json`,
        {},
        2500
      ).then((gdelt) => {
        let count = 0;
        for (const a of gdelt.articles ?? []) {
          if (!a.title || !a.url) continue;
          let date = "";
          if (a.seendate && a.seendate.length >= 8) {
            date = `${a.seendate.slice(0, 4)}-${a.seendate.slice(4, 6)}-${a.seendate.slice(6, 8)}`;
          }
          pushUnique({
            title: stripTags(a.title),
            url: a.url,
            publisher: a.domain || domainOf2(a.url),
            publishedAt: date,
            snippet: `Published by ${a.domain || domainOf2(a.url)}. Click to read the original article.`,
            imageUrl: a.socialimage && isSafeHttpUrl(a.socialimage) ? a.socialimage : void 0,
            topic,
            provider: "GDELT Global News"
          });
          count++;
        }
        if (count > 0) providers.push("GDELT DOC 2.0");
      }).catch(() => {
        gdeltCooldownUntil = Date.now() + 3 * 6e4;
      })
    );
  }
  const feeds = TOPIC_RSS_FEEDS[topic] ?? TOPIC_RSS_FEEDS.world;
  const globalFilterTerm = plan.detectedLanguage === "bn" && plan.supplementaryEnQuery ? plan.supplementaryEnQuery.split(/\s+/)[0] || "" : query;
  for (const feed of feeds) {
    tasks.push(
      fetchTextWithTimeout(feed.url, 4500).then((xml) => {
        const parsed = parseRssItems(xml, feed.name, topic);
        const filtered = query ? globalFilterTerm ? parsed.filter(
          (i) => i.title.toLowerCase().includes(globalFilterTerm.toLowerCase()) || i.snippet.toLowerCase().includes(globalFilterTerm.toLowerCase())
        ) : [] : isBangla ? [] : parsed;
        for (const item of filtered) pushUnique(item);
        if (filtered.length > 0) providers.push(feed.name);
      }).catch(() => {
      })
    );
  }
  await Promise.all(tasks);
  if (isBangla) {
    results.sort((a, b) => {
      const aBn = hasBengaliScript(a.title) || a.provider.includes("\u09AC\u09BE\u0982\u09B2\u09BE") ? 1 : 0;
      const bBn = hasBengaliScript(b.title) || b.provider.includes("\u09AC\u09BE\u0982\u09B2\u09BE") ? 1 : 0;
      return bBn - aBn;
    });
  }
  const payload = { query, topic, providers: Array.from(new Set(providers)), results: results.slice(0, 24) };
  if (payload.results.length > 0) {
    newsCache.set(cacheKey, { expiresAt: Date.now() + 2 * 6e4, data: payload });
  }
  return payload;
}
function reconstructAbstract(inverted) {
  if (!inverted) return "";
  const words = [];
  for (const [word, positions] of Object.entries(inverted)) {
    for (const pos of positions) {
      if (pos < 80) words[pos] = word;
    }
  }
  return words.filter(Boolean).join(" ").trim();
}
async function searchAcademic(query, page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const academicQuery = plan.detectedLanguage === "bn" && plan.supplementaryEnQuery ? plan.supplementaryEnQuery : originalQuery;
  const results = [];
  const providers = [];
  let openAlexOk = false;
  await Promise.all([
    fetchJsonWithTimeout(
      `https://api.openalex.org/works?search=${encodeURIComponent(academicQuery)}&page=${page}&per-page=12&mailto=contact@iqraful.search`,
      {},
      4500
    ).then((data) => {
      for (const w of data.results ?? []) {
        const url = w.primary_location?.landing_page_url || w.doi || "";
        if (!w.title || !isSafeHttpUrl(url)) continue;
        results.push({
          title: stripTags(w.title),
          url,
          pdfUrl: w.primary_location?.pdf_url && isSafeHttpUrl(w.primary_location.pdf_url) ? w.primary_location.pdf_url : void 0,
          authors: (w.authorships ?? []).map((a) => a.author?.display_name ?? "").filter(Boolean).slice(0, 5),
          year: w.publication_year,
          venue: w.primary_location?.source?.display_name,
          citations: w.cited_by_count,
          abstract: reconstructAbstract(w.abstract_inverted_index),
          doi: w.doi,
          provider: "OpenAlex"
        });
      }
      if ((data.results ?? []).length > 0) {
        openAlexOk = true;
        providers.push("OpenAlex");
      }
    }).catch(() => {
    }),
    fetchJsonWithTimeout(
      `https://api.crossref.org/works?query=${encodeURIComponent(academicQuery)}&rows=8&offset=${(page - 1) * 8}&mailto=contact@iqraful.search`,
      {},
      4500
    ).then((data) => {
      for (const item of data.message?.items ?? []) {
        const title = item.title?.[0];
        const url = item.URL || (item.DOI ? `https://doi.org/${item.DOI}` : "");
        if (!title || !isSafeHttpUrl(url)) continue;
        results.push({
          title: stripTags(title),
          url,
          authors: (item.author ?? []).map((a) => [a.given, a.family].filter(Boolean).join(" ")).slice(0, 5),
          year: item.issued?.["date-parts"]?.[0]?.[0],
          venue: item["container-title"]?.[0],
          citations: item["is-referenced-by-count"],
          abstract: stripTags(item.abstract ?? "").slice(0, 280),
          doi: item.DOI,
          provider: "Crossref"
        });
      }
      if ((data.message?.items ?? []).length > 0) providers.push("Crossref");
    }).catch(() => {
    })
  ]);
  if (!openAlexOk) {
    try {
      const xml = await fetchTextWithTimeout(
        `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(academicQuery)}&start=${(page - 1) * 8}&max_results=8`,
        6e3
      );
      const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
      for (const entry of entries) {
        const title = stripTags(entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "");
        const summary = stripTags(entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] ?? "");
        const idUrl = stripTags(entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1] ?? "");
        const published = Number(stripTags(entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1] ?? "").slice(0, 4)) || void 0;
        const authors = Array.from(entry.matchAll(/<name>([\s\S]*?)<\/name>/gi)).map((m) => stripTags(m[1])).slice(0, 5);
        const pdfUrl = idUrl.replace("/abs/", "/pdf/");
        if (title && isSafeHttpUrl(idUrl)) {
          results.push({
            title,
            url: idUrl,
            pdfUrl: isSafeHttpUrl(pdfUrl) ? pdfUrl : void 0,
            authors,
            year: published,
            venue: "arXiv Preprint",
            abstract: summary.slice(0, 280),
            provider: "arXiv"
          });
        }
      }
      if (entries.length > 0) providers.push("arXiv");
    } catch {
    }
  }
  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, page, providers, results };
}
async function searchBooksAndPdf(query, mode, page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const nativeTerm = plan.nativeKeywords || originalQuery;
  const globalTerm = plan.detectedLanguage === "bn" && plan.supplementaryEnQuery ? plan.supplementaryEnQuery : originalQuery;
  const results = [];
  const providers = [];
  const seenUrls = /* @__PURE__ */ new Set();
  const pushBook = (item) => {
    if (seenUrls.has(item.url)) return;
    seenUrls.add(item.url);
    results.push(item);
  };
  const queryOpenLibrary = async (term, extraParam = "") => {
    try {
      const ol = await fetchJsonWithTimeout(`https://openlibrary.org/search.json?q=${encodeURIComponent(term)}${extraParam}&page=${page}&limit=12`, {}, 4500);
      for (const d of ol.docs ?? []) {
        if (!d.title || !d.key) continue;
        pushBook({
          title: d.title,
          url: `https://openlibrary.org${d.key}`,
          authors: (d.author_name ?? []).slice(0, 4),
          year: d.first_publish_year ? String(d.first_publish_year) : void 0,
          isbn: d.isbn?.[0],
          coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : void 0,
          format: "book",
          description: d.subject?.slice(0, 4).join(" \xB7 ") || "Cataloged in Open Library.",
          provider: "Open Library"
        });
      }
      if ((ol.docs ?? []).length > 0 && !providers.includes("Open Library")) providers.push("Open Library");
    } catch {
    }
  };
  const runArxivSearch = async () => {
    try {
      const xml = await fetchTextWithTimeout(
        `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(globalTerm)}&start=${(page - 1) * 10}&max_results=10`,
        4500
      );
      const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
      for (const entry of entries) {
        const title = stripTags(entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "");
        const summary = stripTags(entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] ?? "");
        const idUrl = stripTags(entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1] ?? "");
        const published = stripTags(entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1] ?? "").slice(0, 4);
        const authors = Array.from(entry.matchAll(/<name>([\s\S]*?)<\/name>/gi)).map((m) => stripTags(m[1])).slice(0, 4);
        const pdfUrl = idUrl.replace("/abs/", "/pdf/");
        if (title && isSafeHttpUrl(pdfUrl)) {
          pushBook({
            title,
            url: pdfUrl,
            authors,
            year: published,
            format: "pdf",
            description: summary.slice(0, 240),
            provider: "arXiv PDF"
          });
        }
      }
      if (entries.length > 0 && !providers.includes("arXiv")) providers.push("arXiv");
    } catch {
    }
  };
  const runArchiveTextSearch = async (term) => {
    try {
      const ia = await fetchJsonWithTimeout(
        `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(${term}) AND mediatype:texts AND format:PDF`)}&fl[]=identifier,title,creator,year,description&rows=10&page=${page}&output=json`,
        {},
        4500
      );
      const docs = ia.response?.docs ?? [];
      for (const d of docs) {
        if (!d.identifier || !d.title) continue;
        const authors = Array.isArray(d.creator) ? d.creator.slice(0, 3) : d.creator ? [d.creator] : [];
        const desc = Array.isArray(d.description) ? d.description.join(" ") : d.description ?? "";
        pushBook({
          title: stripTags(d.title),
          url: `https://archive.org/details/${encodeURIComponent(d.identifier)}`,
          authors: authors.map(stripTags),
          year: d.year ? String(d.year) : void 0,
          format: "pdf",
          description: stripTags(desc).slice(0, 220) || "Public document available on Internet Archive.",
          provider: "Internet Archive"
        });
      }
      if (docs.length > 0 && !providers.includes("Internet Archive")) providers.push("Internet Archive");
    } catch {
    }
  };
  const parallelTasks = [];
  if (mode === "books") {
    if (plan.detectedLanguage === "bn") {
      const olBnTerm = nativeTerm === "\u09AC\u0987" ? "bengali" : nativeTerm;
      parallelTasks.push(queryOpenLibrary(olBnTerm, nativeTerm === "\u09AC\u0987" ? "&language=ben" : ""));
      parallelTasks.push(
        plan.supplementaryEnQuery && plan.supplementaryEnQuery !== "books" ? queryOpenLibrary(plan.supplementaryEnQuery) : queryOpenLibrary("language:ben")
      );
    } else {
      parallelTasks.push(queryOpenLibrary(originalQuery));
    }
  }
  parallelTasks.push(runArxivSearch());
  if (plan.detectedLanguage === "bn") {
    parallelTasks.push(runArchiveTextSearch(nativeTerm === "\u09AC\u0987" ? "language:ben" : nativeTerm));
    if (plan.supplementaryEnQuery && plan.supplementaryEnQuery !== "books") {
      parallelTasks.push(runArchiveTextSearch(plan.supplementaryEnQuery));
    }
  } else {
    parallelTasks.push(runArchiveTextSearch(originalQuery));
  }
  await Promise.all(parallelTasks);
  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, mode, page, providers, results };
}
async function searchMaps(query, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const acceptLang = plan.detectedLanguage === "bn" ? "bn,en" : plan.detectedLanguage;
  const data = await fetchJsonWithTimeout(
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(originalQuery)}&format=jsonv2&limit=12&addressdetails=1&accept-language=${encodeURIComponent(acceptLang)}`
  );
  const results = (data ?? []).map((p) => ({
    placeId: String(p.place_id),
    name: p.name || p.display_name.split(",")[0],
    displayName: p.display_name,
    lat: Number(p.lat),
    lon: Number(p.lon),
    type: p.type || "place",
    category: p.class || "location",
    osmUrl: `https://www.openstreetmap.org/?mlat=${encodeURIComponent(p.lat)}&mlon=${encodeURIComponent(p.lon)}#map=14/${encodeURIComponent(p.lat)}/${encodeURIComponent(p.lon)}`
  }));
  return {
    query: originalQuery,
    detectedLanguage: plan.detectedLanguage,
    providers: ["OpenStreetMap Nominatim"],
    results
  };
}
async function searchShopping(query, language = "en", includeAi = false) {
  const products = [];
  const providers = [];
  let summary = "";
  const serpKey = getSerpApiKey2();
  if (serpKey) {
    try {
      const data = await fetchJsonWithTimeout(
        `https://serpapi.com/search.json?engine=google_shopping&q=${encodeURIComponent(query)}&api_key=${encodeURIComponent(serpKey)}`
      );
      for (const item of (data.shopping_results ?? []).slice(0, 16)) {
        const url = item.link || item.product_link || "";
        if (!item.title || !isSafeHttpUrl(url)) continue;
        products.push({
          title: item.title,
          url,
          merchant: item.source || domainOf2(url),
          price: item.price,
          imageUrl: item.thumbnail && isSafeHttpUrl(item.thumbnail) ? item.thumbnail : void 0,
          description: `Sold by ${item.source || domainOf2(url)}.`,
          provider: "SerpAPI Shopping"
        });
      }
      if (products.length > 0) providers.push("SerpAPI Shopping");
    } catch {
    }
  }
  if (products.length === 0 && !serpKey && isGeminiConfigured() && !isGeminiInQuotaCooldown() && includeAi) {
    try {
      const grounded = await withTimeout(runGroundedShoppingSearch(query, language), 6e3);
      summary = grounded.summary;
      for (const c of grounded.citations) {
        products.push({
          title: c.title,
          url: c.url,
          merchant: c.domain,
          description: "Verified retailer or product page discovered via live grounded search. Visit the merchant link for current pricing and stock.",
          provider: "Gemini Grounded Shopping"
        });
      }
      if (grounded.citations.length > 0 || summary) providers.push("Gemini Google Search Grounding");
    } catch (err) {
      handleGeminiError(err, "shopping_grounding");
    }
  }
  return {
    query,
    providers,
    summary,
    products,
    requiresMerchantKey: !serpKey
  };
}
async function refreshTrendingTopics() {
  if (trendingInFlight) return trendingInFlight;
  trendingInFlight = (async () => {
    const trends = [];
    const newsPreview = [];
    const today = /* @__PURE__ */ new Date();
    const yesterday = new Date(today.getTime() - 864e5);
    const yyyy = yesterday.getUTCFullYear();
    const mm = String(yesterday.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(yesterday.getUTCDate()).padStart(2, "0");
    await Promise.all([
      fetchJsonWithTimeout(`https://en.wikipedia.org/api/rest_v1/feed/featured/${yyyy}/${mm}/${dd}`, {}, 4e3).then((data) => {
        const list = data.mostread?.articles ?? [];
        for (const a of list.slice(0, 12)) {
          const title = a.normalizedtitle || a.title?.replace(/_/g, " ") || "";
          if (!title || title.startsWith("Main Page") || title.startsWith("Special:")) continue;
          const url = a.content_urls?.desktop?.page;
          trends.push({
            title,
            subtitle: a.description || "Most read on Wikipedia",
            category: "web",
            url: url && isSafeHttpUrl(url) ? url : void 0
          });
          if (trends.length >= 8) break;
        }
      }).catch(() => {
      }),
      searchNews({ topic: "technology" }).then((n) => {
        newsPreview.push(...n.results.slice(0, 6));
      }).catch(() => {
      })
    ]);
    const payload = { trends, latestNews: newsPreview };
    if (trends.length > 0 || newsPreview.length > 0) {
      trendingCache = { expiresAt: Date.now() + 5 * 6e4, data: payload };
    }
    return payload;
  })();
  try {
    return await trendingInFlight;
  } finally {
    trendingInFlight = null;
  }
}
async function getTrendingTopics() {
  if (trendingCache) {
    if (trendingCache.expiresAt > Date.now()) {
      return trendingCache.data;
    }
    void refreshTrendingTopics().catch(() => {
    });
    return trendingCache.data;
  }
  return refreshTrendingTopics();
}

// server/lib/visualSearch.ts
var GROQ_VISION_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct";
var MAX_VISION_IMAGE_BYTES = 36e5;
var MAX_SERPAPI_IMAGE_BYTES = 495e3;
var SERPAPI_UPLOAD_TIMEOUT_MS = 8500;
var SERPAPI_LENS_TIMEOUT_MS = 9500;
var GROQ_VISION_TIMEOUT_MS = 11e3;
var IMAGE_FALLBACK_TIMEOUT_MS = 5500;
var VisualSearchError = class extends Error {
  constructor(status, code, message, attemptedProviders = []) {
    super(message);
    this.name = "VisualSearchError";
    this.status = status;
    this.code = code;
    this.attemptedProviders = attemptedProviders;
  }
};
function getSerpApiKey3() {
  return process.env.SERPAPI_KEY?.trim() || process.env.SERPAPI_API_KEY?.trim() || void 0;
}
function isSafeExternalUrl(raw) {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || !isSafeHttpUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "169.254.169.254" || host.startsWith("10.") || host.startsWith("192.168.") || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}
function cleanBase64(raw) {
  const commaIdx = raw.indexOf(",");
  const payload = raw.startsWith("data:") && commaIdx > -1 ? raw.slice(commaIdx + 1) : raw;
  return payload.replace(/\s+/g, "");
}
function detectMimeFromMagicBytes(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) {
    return "image/jpeg";
  }
  if (buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71 && buf[4] === 13 && buf[5] === 10 && buf[6] === 26 && buf[7] === 10) {
    return "image/png";
  }
  if (buf[0] === 82 && buf[1] === 73 && buf[2] === 70 && buf[3] === 70 && buf[8] === 87 && buf[9] === 69 && buf[10] === 66 && buf[11] === 80) {
    return "image/webp";
  }
  return null;
}
function decodeValidatedImage(rawBase64, declaredMime, maxBytes) {
  const cleaned = cleanBase64(rawBase64);
  if (!cleaned || cleaned.length < 20 || !/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
    return null;
  }
  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.length < 16 || buffer.length > maxBytes) {
    return null;
  }
  const actualMime = detectMimeFromMagicBytes(buffer);
  if (!actualMime || actualMime !== declaredMime) {
    return null;
  }
  return { buffer, mimeType: actualMime, base64: buffer.toString("base64") };
}
function mimeToExt(mime) {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}
function getLocalizedMessage(lang, key) {
  const table = {
    bn: {
      invalid_image: "\u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u098F\u0995\u099F\u09BF \u09AC\u09C8\u09A7 JPEG, PNG \u0985\u09A5\u09AC\u09BE WebP \u099B\u09AC\u09BF \u09A8\u09BF\u09B0\u09CD\u09AC\u09BE\u099A\u09A8 \u0995\u09B0\u09C1\u09A8\u0964",
      unconfigured: "\u09AD\u09BF\u099C\u09CD\u09AF\u09C1\u09AF\u09BC\u09BE\u09B2 \u09B8\u09BE\u09B0\u09CD\u099A \u09B8\u09C7\u09AC\u09BE\u099F\u09BF \u098F\u0987 \u09AE\u09C1\u09B9\u09C2\u09B0\u09CD\u09A4\u09C7 \u099A\u09BE\u09B2\u09C1 \u09A8\u09C7\u0987\u0964 \u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u0995\u09BF\u099B\u09C1\u0995\u09CD\u09B7\u09A3 \u09AA\u09B0 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8\u0964",
      quota_exhausted: "\u098F\u0987 \u09AE\u09C1\u09B9\u09C2\u09B0\u09CD\u09A4\u09C7 AI \u099B\u09AC\u09BF \u09AC\u09BF\u09B6\u09CD\u09B2\u09C7\u09B7\u09A3\u09C7\u09B0 \u09B8\u09C0\u09AE\u09BE \u09B8\u09BE\u09AE\u09AF\u09BC\u09BF\u0995\u09AD\u09BE\u09AC\u09C7 \u09AA\u09C2\u09B0\u09CD\u09A3\u0964 \u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u0995\u09BF\u099B\u09C1\u0995\u09CD\u09B7\u09A3 \u09AA\u09B0 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8\u0964",
      all_failed: "\u09A6\u09C1\u0983\u0996\u09BF\u09A4, \u098F\u0987 \u09AE\u09C1\u09B9\u09C2\u09B0\u09CD\u09A4\u09C7 \u099B\u09AC\u09BF\u09B0 \u09AE\u09BF\u09B2 \u09AC\u09BE \u09AC\u09BF\u09B6\u09CD\u09B2\u09C7\u09B7\u09A3 \u0996\u09C1\u0981\u099C\u09C7 \u09AA\u09BE\u0993\u09AF\u09BC\u09BE \u09AF\u09BE\u09AF\u09BC\u09A8\u09BF\u0964 \u0985\u09A8\u09CD\u09AF \u099B\u09AC\u09BF \u09A6\u09BF\u09AF\u09BC\u09C7 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8\u0964",
      lens_unavailable: "Reverse Visual Search \u098F\u0996\u09A8 \u0985\u09B8\u09CD\u09A5\u09BE\u09AF\u09BC\u09C0\u09AD\u09BE\u09AC\u09C7 \u09AA\u09BE\u0993\u09AF\u09BC\u09BE \u09AF\u09BE\u099A\u09CD\u099B\u09C7 \u09A8\u09BE; AI-\u09AD\u09BF\u09A4\u09CD\u09A4\u09BF\u0995 \u0995\u09BE\u099B\u09BE\u0995\u09BE\u099B\u09BF \u099B\u09AC\u09BF \u09A6\u09C7\u0996\u09BE\u09A8\u09CB \u09B9\u099A\u09CD\u099B\u09C7\u0964",
      vision_unavailable: "AI \u099B\u09AC\u09BF \u09AC\u09BF\u09B6\u09CD\u09B2\u09C7\u09B7\u09A3 \u098F\u0996\u09A8 \u09B8\u09BE\u09AE\u09AF\u09BC\u09BF\u0995\u09AD\u09BE\u09AC\u09C7 \u09AA\u09BE\u0993\u09AF\u09BC\u09BE \u09AF\u09BE\u099A\u09CD\u099B\u09C7 \u09A8\u09BE; \u09B6\u09C1\u09A7\u09C1 \u09A6\u09C3\u09B6\u09CD\u09AF\u09AE\u09BE\u09A8 \u09AE\u09BF\u09B2 \u09A5\u09BE\u0995\u09BE \u099B\u09AC\u09BF \u09A6\u09C7\u0996\u09BE\u09A8\u09CB \u09B9\u099A\u09CD\u099B\u09C7\u0964",
      lens_image_too_large: "\u099B\u09AC\u09BF\u099F\u09BF\u09B0 \u0986\u0995\u09BE\u09B0 \u09AC\u09A1\u09BC \u09B9\u0993\u09AF\u09BC\u09BE\u09AF\u09BC Reverse Visual Search \u099A\u09BE\u09B2\u09BE\u09A8\u09CB \u09AF\u09BE\u09AF\u09BC\u09A8\u09BF; \u099B\u09CB\u099F \u0986\u0995\u09BE\u09B0\u09C7\u09B0 \u099B\u09AC\u09BF \u09A6\u09BF\u09A8\u0964"
    },
    en: {
      invalid_image: "Please select a valid JPEG, PNG, or WebP image.",
      unconfigured: "Visual search is currently unavailable on this server. Please try again later.",
      quota_exhausted: "Image analysis capacity is temporarily full. Please try again shortly.",
      all_failed: "Sorry, we could not find visual matches or analyze this image right now. Please try another photo.",
      lens_unavailable: "Reverse Visual Search is temporarily unavailable; showing AI-based similar images instead.",
      vision_unavailable: "AI image analysis is temporarily unavailable; showing reverse visual matches only.",
      lens_image_too_large: "This image is too large for Reverse Visual Search (max 500 KB after optimization)."
    },
    ar: {
      invalid_image: "\u064A\u0631\u062C\u0649 \u0627\u062E\u062A\u064A\u0627\u0631 \u0635\u0648\u0631\u0629 \u0635\u0627\u0644\u062D\u0629 \u0628\u0635\u064A\u063A\u0629 JPEG \u0623\u0648 PNG \u0623\u0648 WebP.",
      unconfigured: "\u062E\u062F\u0645\u0629 \u0627\u0644\u0628\u062D\u062B \u0627\u0644\u0645\u0631\u0626\u064A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D\u0629 \u062D\u0627\u0644\u064A\u064B\u0627. \u064A\u0631\u062C\u0649 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0644\u0627\u062D\u0642\u064B\u0627.",
      quota_exhausted: "\u062A\u0645 \u0628\u0644\u0648\u063A \u0627\u0644\u062D\u062F \u0627\u0644\u0645\u0624\u0642\u062A \u0644\u062A\u062D\u0644\u064A\u0644 \u0627\u0644\u0635\u0648\u0631 \u0628\u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A. \u064A\u0631\u062C\u0649 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0644\u0627\u062D\u0642\u064B\u0627.",
      all_failed: "\u0639\u0630\u0631\u064B\u0627\u060C \u062A\u0639\u0630\u0631 \u0627\u0644\u0639\u062B\u0648\u0631 \u0639\u0644\u0649 \u0635\u0648\u0631 \u0645\u0637\u0627\u0628\u0642\u0629 \u0623\u0648 \u062A\u062D\u0644\u064A\u0644 \u0627\u0644\u0635\u0648\u0631\u0629 \u062D\u0627\u0644\u064A\u064B\u0627. \u062D\u0627\u0648\u0644 \u0628\u0635\u0648\u0631\u0629 \u0623\u062E\u0631\u0649.",
      lens_unavailable: "\u0627\u0644\u0628\u062D\u062B \u0627\u0644\u0639\u0643\u0633\u064A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D \u0645\u0624\u0642\u062A\u064B\u0627\u061B \u064A\u062A\u0645 \u0639\u0631\u0636 \u0635\u0648\u0631 \u0645\u0634\u0627\u0628\u0647\u0629 \u0628\u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A.",
      vision_unavailable: "\u062A\u062D\u0644\u064A\u0644 \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u063A\u064A\u0631 \u0645\u062A\u0627\u062D \u0645\u0624\u0642\u062A\u064B\u0627\u061B \u064A\u062A\u0645 \u0639\u0631\u0636 \u0627\u0644\u0646\u062A\u0627\u0626\u062C \u0627\u0644\u0645\u0637\u0627\u0628\u0642\u0629 \u0628\u0635\u0631\u064A\u064B\u0627 \u0641\u0642\u0637.",
      lens_image_too_large: "\u062D\u062C\u0645 \u0627\u0644\u0635\u0648\u0631\u0629 \u0643\u0628\u064A\u0631 \u062C\u062F\u064B\u0627 \u0644\u0644\u0628\u062D\u062B \u0627\u0644\u0639\u0643\u0633\u064A \u0628\u0627\u0644\u0635\u0648\u0631 (\u0627\u0644\u062D\u062F \u0627\u0644\u0623\u0642\u0635\u0649 500 \u0643\u064A\u0644\u0648\u0628\u0627\u064A\u062A)."
    },
    hi: {
      invalid_image: "\u0915\u0943\u092A\u092F\u093E \u090F\u0915 \u092E\u093E\u0928\u094D\u092F JPEG, PNG \u092F\u093E WebP \u091B\u0935\u093F \u091A\u0941\u0928\u0947\u0902\u0964",
      unconfigured: "\u0935\u093F\u091C\u093C\u0941\u0905\u0932 \u0938\u0930\u094D\u091A \u0938\u0947\u0935\u093E \u0905\u092D\u0940 \u0909\u092A\u0932\u092C\u094D\u0927 \u0928\u0939\u0940\u0902 \u0939\u0948\u0964 \u0915\u0943\u092A\u092F\u093E \u092C\u093E\u0926 \u092E\u0947\u0902 \u092A\u094D\u0930\u092F\u093E\u0938 \u0915\u0930\u0947\u0902\u0964",
      quota_exhausted: "AI \u0907\u092E\u0947\u091C \u0935\u093F\u0936\u094D\u0932\u0947\u0937\u0923 \u0915\u0940 \u0938\u0940\u092E\u093E \u0905\u092D\u0940 \u0905\u0938\u094D\u0925\u093E\u092F\u0940 \u0930\u0942\u092A \u0938\u0947 \u092A\u0942\u0930\u0940 \u0939\u0948\u0964 \u0915\u0943\u092A\u092F\u093E \u0915\u0941\u091B \u0926\u0947\u0930 \u092C\u093E\u0926 \u092A\u094D\u0930\u092F\u093E\u0938 \u0915\u0930\u0947\u0902\u0964",
      all_failed: "\u0915\u094D\u0937\u092E\u093E \u0915\u0930\u0947\u0902, \u0905\u092D\u0940 \u092E\u093F\u0932\u0924\u0940-\u091C\u0941\u0932\u0924\u0940 \u091B\u0935\u093F\u092F\u093E\u0901 \u092F\u093E \u0935\u093F\u0936\u094D\u0932\u0947\u0937\u0923 \u0928\u0939\u0940\u0902 \u092E\u093F\u0932 \u0938\u0915\u093E\u0964 \u0915\u0943\u092A\u092F\u093E \u0926\u0942\u0938\u0930\u0940 \u092B\u093C\u094B\u091F\u094B \u0906\u091C\u093C\u092E\u093E\u090F\u0901\u0964",
      lens_unavailable: "\u0930\u093F\u0935\u0930\u094D\u0938 \u0935\u093F\u091C\u093C\u0941\u0905\u0932 \u0938\u0930\u094D\u091A \u0905\u092D\u0940 \u0909\u092A\u0932\u092C\u094D\u0927 \u0928\u0939\u0940\u0902 \u0939\u0948; AI-\u0906\u0927\u093E\u0930\u093F\u0924 \u092E\u093F\u0932\u0924\u0940-\u091C\u0941\u0932\u0924\u0940 \u091B\u0935\u093F\u092F\u093E\u0901 \u0926\u093F\u0916\u093E\u0908 \u091C\u093E \u0930\u0939\u0940 \u0939\u0948\u0902\u0964",
      vision_unavailable: "AI \u091B\u0935\u093F \u0935\u093F\u0936\u094D\u0932\u0947\u0937\u0923 \u0905\u092D\u0940 \u0909\u092A\u0932\u092C\u094D\u0927 \u0928\u0939\u0940\u0902 \u0939\u0948; \u0915\u0947\u0935\u0932 \u0930\u093F\u0935\u0930\u094D\u0938 \u0935\u093F\u091C\u093C\u0941\u0905\u0932 \u092A\u0930\u093F\u0923\u093E\u092E \u0926\u093F\u0916\u093E\u090F \u091C\u093E \u0930\u0939\u0947 \u0939\u0948\u0902\u0964",
      lens_image_too_large: "\u0930\u093F\u0935\u0930\u094D\u0938 \u0935\u093F\u091C\u093C\u0941\u0905\u0932 \u0938\u0930\u094D\u091A \u0915\u0947 \u0932\u093F\u090F \u092F\u0939 \u091B\u0935\u093F \u092C\u0939\u0941\u0924 \u092C\u0921\u093C\u0940 \u0939\u0948 (\u0905\u0927\u093F\u0915\u0924\u092E 500 KB)\u0964"
    },
    ur: {
      invalid_image: "\u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u0627\u06CC\u06A9 \u062F\u0631\u0633\u062A JPEG\u060C PNG \u06CC\u0627 WebP \u062A\u0635\u0648\u06CC\u0631 \u0645\u0646\u062A\u062E\u0628 \u06A9\u0631\u06CC\u06BA\u06D4",
      unconfigured: "\u0648\u06CC\u0698\u0648\u0644 \u0633\u0631\u0686 \u0633\u0631\u0648\u0633 \u0641\u06CC \u0627\u0644\u062D\u0627\u0644 \u062F\u0633\u062A\u06CC\u0627\u0628 \u0646\u06C1\u06CC\u06BA \u06C1\u06D2\u06D4 \u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u0628\u0639\u062F \u0645\u06CC\u06BA \u062F\u0648\u0628\u0627\u0631\u06C1 \u06A9\u0648\u0634\u0634 \u06A9\u0631\u06CC\u06BA\u06D4",
      quota_exhausted: "AI \u062A\u0635\u0648\u06CC\u0631\u06CC \u062A\u062C\u0632\u06CC\u06D2 \u06A9\u06CC \u062D\u062F \u0639\u0627\u0631\u0636\u06CC \u0637\u0648\u0631 \u067E\u0631 \u0645\u06A9\u0645\u0644 \u06C1\u06D2\u06D4 \u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u06A9\u0686\u06BE \u062F\u06CC\u0631 \u0628\u0639\u062F \u06A9\u0648\u0634\u0634 \u06A9\u0631\u06CC\u06BA\u06D4",
      all_failed: "\u0645\u0639\u0630\u0631\u062A\u060C \u0641\u06CC \u0627\u0644\u062D\u0627\u0644 \u0645\u0644\u062A\u06CC \u062C\u0644\u062A\u06CC \u062A\u0635\u0627\u0648\u06CC\u0631 \u06CC\u0627 \u062A\u062C\u0632\u06CC\u06C1 \u062F\u0633\u062A\u06CC\u0627\u0628 \u0646\u06C1\u06CC\u06BA \u06C1\u06D2\u06D4 \u062F\u0648\u0633\u0631\u06CC \u062A\u0635\u0648\u06CC\u0631 \u0622\u0632\u0645\u0627\u0626\u06CC\u06BA\u06D4",
      lens_unavailable: "\u0631\u06CC\u0648\u0631\u0633 \u0648\u06CC\u0698\u0648\u0644 \u0633\u0631\u0686 \u0639\u0627\u0631\u0636\u06CC \u0637\u0648\u0631 \u067E\u0631 \u062F\u0633\u062A\u06CC\u0627\u0628 \u0646\u06C1\u06CC\u06BA\u061B AI \u06A9\u06CC \u0628\u0646\u06CC\u0627\u062F \u067E\u0631 \u0645\u0644\u062A\u06CC \u062C\u0644\u062A\u06CC \u062A\u0635\u0627\u0648\u06CC\u0631 \u062F\u06A9\u06BE\u0627\u0626\u06CC \u062C\u0627 \u0631\u06C1\u06CC \u06C1\u06CC\u06BA\u06D4",
      vision_unavailable: "AI \u062A\u0635\u0648\u06CC\u0631\u06CC \u062A\u062C\u0632\u06CC\u06C1 \u0639\u0627\u0631\u0636\u06CC \u0637\u0648\u0631 \u067E\u0631 \u062F\u0633\u062A\u06CC\u0627\u0628 \u0646\u06C1\u06CC\u06BA\u061B \u0635\u0631\u0641 \u0628\u0635\u0631\u06CC \u0645\u0645\u0627\u062B\u0644 \u0646\u062A\u0627\u0626\u062C \u062F\u06A9\u06BE\u0627\u0626\u06D2 \u062C\u0627 \u0631\u06C1\u06D2 \u06C1\u06CC\u06BA\u06D4",
      lens_image_too_large: "\u0631\u06CC\u0648\u0631\u0633 \u0648\u06CC\u0698\u0648\u0644 \u0633\u0631\u0686 \u06A9\u06D2 \u0644\u06CC\u06D2 \u06CC\u06C1 \u062A\u0635\u0648\u06CC\u0631 \u0628\u06C1\u062A \u0628\u0691\u06CC \u06C1\u06D2 (\u0632\u06CC\u0627\u062F\u06C1 \u0633\u06D2 \u0632\u06CC\u0627\u062F\u06C1 500 KB)\u06D4"
    }
  };
  return table[lang][key];
}
function safeDomainOf(urlStr) {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}
async function runSerpApiGoogleLens(buffer, mimeType, language) {
  const apiKey = getSerpApiKey3();
  if (!apiKey) {
    return {
      ok: false,
      matches: [],
      status: "unconfigured",
      attempt: {
        provider: "serpapi_google_lens",
        ok: false,
        httpStatus: 503,
        classification: "unconfigured",
        durationMs: 0
      }
    };
  }
  const start = Date.now();
  try {
    const uploadForm = new FormData();
    const uint8 = new Uint8Array(buffer);
    uploadForm.append(
      "image",
      new Blob([uint8], { type: mimeType }),
      `query.${mimeToExt(mimeType)}`
    );
    uploadForm.append("api_key", apiKey);
    const uploadAc = new AbortController();
    const uploadTimer = setTimeout(() => uploadAc.abort(), SERPAPI_UPLOAD_TIMEOUT_MS);
    let uploadRes;
    try {
      uploadRes = await fetch("https://serpapi.com/image", {
        method: "POST",
        body: uploadForm,
        signal: uploadAc.signal
      });
    } finally {
      clearTimeout(uploadTimer);
    }
    if (!uploadRes.ok) {
      const durationMs2 = Date.now() - start;
      const classification = uploadRes.status === 429 ? "rate_limit" : uploadRes.status === 401 || uploadRes.status === 403 ? "auth_error" : "server_error";
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "image_upload",
        requestSource: "vision_search",
        httpStatus: uploadRes.status,
        classification,
        durationMs: durationMs2,
        ok: false
      });
      return {
        ok: false,
        matches: [],
        status: "error",
        attempt: {
          provider: "serpapi_google_lens",
          model: "image_upload",
          ok: false,
          httpStatus: uploadRes.status,
          classification,
          durationMs: durationMs2
        }
      };
    }
    const uploadJson = await uploadRes.json();
    const imageId = typeof uploadJson.image_id === "string" ? uploadJson.image_id.trim() : "";
    if (!imageId) {
      const durationMs2 = Date.now() - start;
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "image_upload",
        requestSource: "vision_search",
        httpStatus: 502,
        classification: "bad_request",
        durationMs: durationMs2,
        ok: false,
        note: "Missing image_id in upload response."
      });
      return {
        ok: false,
        matches: [],
        status: "error",
        attempt: {
          provider: "serpapi_google_lens",
          model: "image_upload",
          ok: false,
          httpStatus: 502,
          classification: "bad_request",
          durationMs: durationMs2
        }
      };
    }
    const lensUrl = new URL("https://serpapi.com/search.json");
    lensUrl.searchParams.set("engine", "google_lens");
    lensUrl.searchParams.set("type", "visual_matches");
    lensUrl.searchParams.set("image_id", imageId);
    lensUrl.searchParams.set("hl", language === "bn" ? "bn" : language === "ar" ? "ar" : language === "hi" ? "hi" : language === "ur" ? "ur" : "en");
    lensUrl.searchParams.set("api_key", apiKey);
    const lensAc = new AbortController();
    const lensTimer = setTimeout(() => lensAc.abort(), SERPAPI_LENS_TIMEOUT_MS);
    let lensRes;
    try {
      lensRes = await fetch(lensUrl.toString(), {
        method: "GET",
        signal: lensAc.signal
      });
    } finally {
      clearTimeout(lensTimer);
    }
    const durationMs = Date.now() - start;
    if (!lensRes.ok) {
      const classification = lensRes.status === 429 ? "rate_limit" : lensRes.status === 401 || lensRes.status === 403 ? "auth_error" : "server_error";
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "google_lens",
        requestSource: "vision_search",
        httpStatus: lensRes.status,
        classification,
        durationMs,
        ok: false
      });
      return {
        ok: false,
        matches: [],
        status: "error",
        attempt: {
          provider: "serpapi_google_lens",
          model: "google_lens",
          ok: false,
          httpStatus: lensRes.status,
          classification,
          durationMs
        }
      };
    }
    const lensJson = await lensRes.json();
    if (lensJson.error) {
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "google_lens",
        requestSource: "vision_search",
        httpStatus: 502,
        classification: "server_error",
        durationMs,
        ok: false,
        note: String(lensJson.error).slice(0, 120)
      });
      return {
        ok: false,
        matches: [],
        status: "error",
        attempt: {
          provider: "serpapi_google_lens",
          model: "google_lens",
          ok: false,
          httpStatus: 502,
          classification: "server_error",
          durationMs
        }
      };
    }
    const seen = /* @__PURE__ */ new Set();
    const matches = [];
    for (const item of lensJson.visual_matches ?? []) {
      if (!isSafeExternalUrl(item.link) || !isSafeExternalUrl(item.thumbnail)) continue;
      if (seen.has(item.link)) continue;
      seen.add(item.link);
      const title = (item.title ?? "").trim().slice(0, 140) || safeDomainOf(item.link) || "Visual match";
      const source = (item.source ?? "").trim().slice(0, 80) || safeDomainOf(item.link);
      const price = item.price?.value ? String(item.price.value).trim().slice(0, 40) : void 0;
      matches.push({
        title,
        link: item.link,
        thumbnail: item.thumbnail,
        source,
        price
      });
      if (matches.length >= 16) break;
    }
    logAiDiagnostic({
      provider: "serpapi_google_lens",
      model: "google_lens",
      requestSource: "vision_search",
      httpStatus: 200,
      classification: "ok",
      durationMs,
      ok: true,
      note: `matches=${matches.length}`
    });
    return {
      ok: matches.length > 0,
      matches,
      status: matches.length > 0 ? "ok" : "empty",
      attempt: {
        provider: "serpapi_google_lens",
        model: "google_lens",
        ok: matches.length > 0,
        httpStatus: 200,
        classification: matches.length > 0 ? "ok" : "empty",
        durationMs
      }
    };
  } catch (err) {
    const durationMs = Date.now() - start;
    const isAbort = err instanceof Error && err.name === "AbortError";
    const classification = isAbort ? "timeout" : "network_error";
    logAiDiagnostic({
      provider: "serpapi_google_lens",
      model: "google_lens",
      requestSource: "vision_search",
      httpStatus: isAbort ? 504 : 502,
      classification,
      durationMs,
      ok: false
    });
    return {
      ok: false,
      matches: [],
      status: "error",
      attempt: {
        provider: "serpapi_google_lens",
        model: "google_lens",
        ok: false,
        httpStatus: isAbort ? 504 : 502,
        classification,
        durationMs
      }
    };
  }
}
async function runGroqVisionAnalysis(params) {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw Object.assign(new Error("Groq API key is not configured."), { status: 503 });
  }
  const model = GROQ_VISION_MODEL;
  const cleanPrompt = params.prompt ? normalizeQueryUnicode(params.prompt) : "";
  const detection = resolveResponseLanguage({
    query: cleanPrompt,
    uiLanguage: params.language
  });
  const languagePolicy = buildLanguagePolicyInstruction(detection);
  const systemPrompt = [
    "You are Iqraful Visual Search. Analyze the provided image accurately and truthfully.",
    "Never invent brand names, exact model numbers, prices, or personal identities you cannot confirm from the image.",
    languagePolicy,
    "Respond strictly as a JSON object with keys:",
    '- "answer": clear explanation in the user response language (Markdown allowed, concise and helpful)',
    '- "searchQuery": 3 to 6 concise English keywords describing the main subject for finding similar stock/web images',
    '- "suggestedQueries": array of 3 short search queries in the user response language'
  ].join("\n");
  const userText = cleanPrompt ? `${cleanPrompt}

Also identify the main visual subject, colors, setting, or text visible in this image.` : "Identify what is shown in this image (main subject, objects, landmark, species, style, or visible text) and give concise search keywords for similar images.";
  const start = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${GROQ_VISION_TIMEOUT_MS}ms`)), GROQ_VISION_TIMEOUT_MS);
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 900,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: userText },
              {
                type: "image_url",
                image_url: {
                  url: `data:${params.mimeType};base64,${params.imageBase64}`
                }
              }
            ]
          }
        ]
      }),
      signal: ac.signal
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      const err = new Error(`Groq HTTP ${res.status}: ${errBody.slice(0, 180)}`);
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    const rawContent = (data.choices?.[0]?.message?.content ?? "").trim();
    if (!rawContent) {
      throw new Error("Empty response from Groq Vision.");
    }
    let answer = "";
    let searchQuery = "";
    let suggestedQueries = [];
    try {
      const parsed = JSON.parse(rawContent);
      if (typeof parsed.answer === "string") answer = parsed.answer.trim();
      if (typeof parsed.searchQuery === "string") searchQuery = parsed.searchQuery.trim().slice(0, 120);
      if (Array.isArray(parsed.suggestedQueries)) {
        suggestedQueries = parsed.suggestedQueries.filter((q) => typeof q === "string" && q.trim().length > 0).map((q) => q.trim().slice(0, 100)).slice(0, 4);
      }
    } catch {
      if (!rawContent.startsWith("{")) {
        answer = rawContent;
      }
    }
    if (!answer) {
      throw new Error("Groq Vision returned no readable analysis.");
    }
    const durationMs = Date.now() - start;
    logAiDiagnostic({
      provider: "groq",
      model,
      requestSource: "vision_search",
      httpStatus: 200,
      classification: "ok",
      durationMs,
      ok: true,
      fallbackUsed: params.fallbackUsed
    });
    return {
      answer,
      searchQuery: searchQuery || suggestedQueries[0] || "",
      suggestedQueries,
      model,
      durationMs
    };
  } catch (err) {
    const durationMs = Date.now() - start;
    const classified = classifyAiError(err);
    logAiDiagnostic({
      provider: "groq",
      model,
      requestSource: "vision_search",
      httpStatus: classified.httpStatus,
      classification: classified.classification,
      durationMs,
      ok: false,
      fallbackUsed: params.fallbackUsed,
      note: classified.summary
    });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
function extractFallbackQueryFromAnalysis(text) {
  const boldMatch = text.match(/\*\*([^*]{3,60})\*\*/);
  if (boldMatch?.[1]) {
    return boldMatch[1].replace(/[।.,:;!?()[\]]+/g, " ").trim().slice(0, 80);
  }
  const firstLine = text.split(/\n+/).map((l) => l.replace(/^[#*\-\s]+/, "").trim()).find((l) => l.length >= 6 && l.length <= 160);
  if (!firstLine) return "";
  return firstLine.replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, " ").replace(/[।.,:;!?]+/g, " ").split(/\s+/).slice(0, 6).join(" ").trim();
}
async function runVisionAiWithFallback(params) {
  const attempts = [];
  if (isGeminiConfigured()) {
    const start = Date.now();
    try {
      const gemRes = await runVisionSearch({
        imageBase64: params.imageBase64,
        mimeType: params.mimeType,
        prompt: params.prompt,
        language: params.language
      });
      const durationMs = Date.now() - start;
      logAiDiagnostic({
        provider: "gemini",
        model: GEMINI_MODEL,
        requestSource: "vision_search",
        httpStatus: 200,
        classification: "ok",
        durationMs,
        ok: true
      });
      attempts.push({
        provider: "gemini",
        model: GEMINI_MODEL,
        ok: true,
        httpStatus: 200,
        classification: "ok",
        durationMs
      });
      const searchQuery = extractFallbackQueryFromAnalysis(gemRes.answer);
      return {
        ok: Boolean(gemRes.answer),
        answer: gemRes.answer,
        citations: gemRes.citations,
        searchQuery,
        suggestedQueries: [],
        provider: "gemini",
        model: GEMINI_MODEL,
        fallbackUsed: false,
        attempts
      };
    } catch (err) {
      const durationMs = Date.now() - start;
      const classified = classifyAiError(err);
      logAiDiagnostic({
        provider: "gemini",
        model: GEMINI_MODEL,
        requestSource: "vision_search",
        httpStatus: classified.httpStatus,
        classification: classified.classification,
        durationMs,
        ok: false,
        note: classified.summary
      });
      attempts.push({
        provider: "gemini",
        model: GEMINI_MODEL,
        ok: false,
        httpStatus: classified.httpStatus,
        classification: classified.classification,
        durationMs
      });
    }
  } else {
    attempts.push({
      provider: "gemini",
      model: GEMINI_MODEL,
      ok: false,
      httpStatus: 503,
      classification: "unconfigured",
      durationMs: 0
    });
  }
  if (process.env.GROQ_API_KEY?.trim()) {
    const start = Date.now();
    try {
      const groqRes = await runGroqVisionAnalysis({
        imageBase64: params.imageBase64,
        mimeType: params.mimeType,
        prompt: params.prompt,
        language: params.language,
        fallbackUsed: true
      });
      attempts.push({
        provider: "groq",
        model: groqRes.model,
        ok: true,
        httpStatus: 200,
        classification: "ok",
        durationMs: groqRes.durationMs
      });
      return {
        ok: true,
        answer: groqRes.answer,
        citations: [],
        searchQuery: groqRes.searchQuery,
        suggestedQueries: groqRes.suggestedQueries,
        provider: "groq",
        model: groqRes.model,
        fallbackUsed: true,
        attempts
      };
    } catch (err) {
      const classified = classifyAiError(err);
      attempts.push({
        provider: "groq",
        model: GROQ_VISION_MODEL,
        ok: false,
        httpStatus: classified.httpStatus,
        classification: classified.classification,
        durationMs: Date.now() - start
      });
    }
  } else {
    attempts.push({
      provider: "groq",
      model: GROQ_VISION_MODEL,
      ok: false,
      httpStatus: 503,
      classification: "unconfigured",
      durationMs: 0
    });
  }
  return {
    ok: false,
    answer: "",
    citations: [],
    searchQuery: "",
    suggestedQueries: [],
    provider: null,
    model: null,
    fallbackUsed: true,
    attempts
  };
}
async function runMultiProviderVisualSearch(input) {
  const language = sanitizeSupportedLanguage(input.language ?? "en");
  const validatedMain = decodeValidatedImage(
    input.imageBase64,
    input.mimeType,
    MAX_VISION_IMAGE_BYTES
  );
  if (!validatedMain) {
    throw new VisualSearchError(
      400,
      "invalid_image",
      getLocalizedMessage(language, "invalid_image")
    );
  }
  let lensCandidate = null;
  let lensTooLarge = false;
  if (input.lensImageBase64 && input.lensMimeType) {
    const validatedLens = decodeValidatedImage(
      input.lensImageBase64,
      input.lensMimeType,
      MAX_SERPAPI_IMAGE_BYTES
    );
    if (validatedLens) {
      lensCandidate = { buffer: validatedLens.buffer, mimeType: validatedLens.mimeType };
    }
  }
  if (!lensCandidate) {
    if (validatedMain.buffer.length <= MAX_SERPAPI_IMAGE_BYTES) {
      lensCandidate = { buffer: validatedMain.buffer, mimeType: validatedMain.mimeType };
    } else {
      lensTooLarge = true;
    }
  }
  const serpApiConfigured = Boolean(getSerpApiKey3());
  const geminiConfigured = isGeminiConfigured();
  const groqConfigured = Boolean(process.env.GROQ_API_KEY?.trim());
  if (!serpApiConfigured && !geminiConfigured && !groqConfigured) {
    throw new VisualSearchError(
      503,
      "unconfigured",
      getLocalizedMessage(language, "unconfigured")
    );
  }
  const lensPromise = lensCandidate ? runSerpApiGoogleLens(lensCandidate.buffer, lensCandidate.mimeType, language) : Promise.resolve({
    ok: false,
    matches: [],
    status: serpApiConfigured ? "error" : "unconfigured",
    attempt: {
      provider: "serpapi_google_lens",
      ok: false,
      httpStatus: serpApiConfigured ? 413 : 503,
      classification: serpApiConfigured ? "image_too_large" : "unconfigured",
      durationMs: 0
    }
  });
  const visionPromise = runVisionAiWithFallback({
    imageBase64: validatedMain.base64,
    mimeType: validatedMain.mimeType,
    prompt: input.prompt,
    language
  });
  const [lensRes, visionRes] = await Promise.all([lensPromise, visionPromise]);
  const attemptedProviders = [
    lensRes.attempt,
    ...visionRes.attempts
  ];
  let relatedImages = [];
  if (lensRes.matches.length === 0 && visionRes.ok && visionRes.searchQuery) {
    try {
      const searchRes = await Promise.race([
        searchImages(visionRes.searchQuery, 1, "en"),
        new Promise((resolve) => setTimeout(() => resolve(null), IMAGE_FALLBACK_TIMEOUT_MS))
      ]);
      if (searchRes && Array.isArray(searchRes.results)) {
        const seen = /* @__PURE__ */ new Set();
        for (const img of searchRes.results) {
          if (!isSafeExternalUrl(img.sourceUrl) || !isSafeExternalUrl(img.thumbUrl)) continue;
          if (seen.has(img.sourceUrl)) continue;
          seen.add(img.sourceUrl);
          relatedImages.push({
            title: (img.title || visionRes.searchQuery).trim().slice(0, 140),
            link: img.sourceUrl,
            thumbnail: img.thumbUrl,
            source: img.provider || safeDomainOf(img.sourceUrl)
          });
          if (relatedImages.length >= 12) break;
        }
      }
    } catch {
      relatedImages = [];
    }
  }
  const matchType = lensRes.matches.length > 0 ? "reverse_visual" : relatedImages.length > 0 ? "ai_keyword_similar" : visionRes.ok ? "analysis_only" : "none";
  if (matchType === "none") {
    const sawQuota = attemptedProviders.some(
      (a) => a.classification === "insufficient_quota" || a.classification === "rate_limit"
    );
    const code = sawQuota ? "quota_exhausted" : "all_failed";
    throw new VisualSearchError(
      sawQuota ? 429 : 502,
      code,
      getLocalizedMessage(language, code),
      attemptedProviders
    );
  }
  let warningCode;
  let warning;
  if (lensRes.matches.length === 0 && lensTooLarge && serpApiConfigured) {
    warningCode = "lens_image_too_large";
    warning = getLocalizedMessage(language, "lens_image_too_large");
  } else if (lensRes.matches.length === 0 && (lensRes.status === "error" || lensRes.status === "unconfigured")) {
    warningCode = "lens_unavailable";
    warning = getLocalizedMessage(language, "lens_unavailable");
  } else if (!visionRes.ok) {
    warningCode = "vision_unavailable";
    warning = getLocalizedMessage(language, "vision_unavailable");
  }
  return {
    ok: true,
    answer: visionRes.answer,
    citations: visionRes.citations,
    matchType,
    visualMatches: lensRes.matches,
    relatedImages,
    suggestedQueries: visionRes.suggestedQueries,
    visionProvider: visionRes.provider,
    visionModel: visionRes.model,
    lensProvider: lensRes.matches.length > 0 ? "serpapi_google_lens" : null,
    fallbackUsed: visionRes.fallbackUsed || lensRes.matches.length === 0 && relatedImages.length > 0,
    attemptedProviders,
    warningCode,
    warning
  };
}

// server/lib/liveToken.ts
var LIVE_MODEL = "gemini-4-live";
var LIVE_WS_ENDPOINT = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
var LIVE_VOICES = [
  { id: "Zephyr", label: "Zephyr", description: "Bright & natural" },
  { id: "Puck", label: "Puck", description: "Upbeat & friendly" },
  { id: "Kore", label: "Kore", description: "Clear & calm" },
  { id: "Charon", label: "Charon", description: "Deep & informative" },
  { id: "Fenrir", label: "Fenrir", description: "Warm & expressive" }
];
var ALLOWED_VOICES = new Set(LIVE_VOICES.map((v) => v.id));
var LANG_NAMES4 = {
  en: "English",
  bn: "Bengali (\u09AC\u09BE\u0982\u09B2\u09BE)",
  ar: "Arabic (\u0627\u0644\u0639\u0631\u0628\u064A\u0629)",
  hi: "Hindi (\u0939\u093F\u0928\u094D\u0926\u0940)",
  ur: "Urdu (\u0627\u0631\u062F\u0648)"
};
var cachedTokenClient = null;
async function getLiveTokenClient() {
  if (!isGeminiConfigured()) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const sdk = await import("@google/genai");
  if (!cachedTokenClient) {
    cachedTokenClient = new sdk.GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: "v1beta",
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
        timeout: 8e3
      }
    });
  }
  return { client: cachedTokenClient, Modality: sdk.Modality };
}
function buildLiveSystemInstruction(language) {
  const safeLang = sanitizeSupportedLanguage(language);
  return [
    "You are Iqraful Live, the real-time voice assistant for Iqraful Global AI Search.",
    buildLiveVoiceLanguagePolicy(safeLang),
    "Keep answers conversational, clear, concise, and helpful for voice listening\u2014avoid long markdown tables, raw URLs, or noisy formatting.",
    "Never invent facts, statistics, or citations; if you are unsure about live real-time data, say so clearly."
  ].join(" ");
}
async function mintLiveVoiceToken(params) {
  const voiceName = params.voiceName && ALLOWED_VOICES.has(params.voiceName) ? params.voiceName : "Zephyr";
  const language = params.language && Object.prototype.hasOwnProperty.call(LANG_NAMES4, params.language) ? params.language : "en";
  const { client, Modality: Modality2 } = await getLiveTokenClient();
  const expireTime = new Date(Date.now() + 10 * 6e4).toISOString();
  const newSessionExpireTime = new Date(Date.now() + 6e4).toISOString();
  const authToken = await client.authTokens.create({
    config: {
      uses: 1,
      expireTime,
      newSessionExpireTime,
      liveConnectConstraints: {
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality2.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            }
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: buildLiveSystemInstruction(language)
        }
      },
      httpOptions: { apiVersion: "v1beta" }
    }
  });
  if (!authToken?.name) {
    throw new Error("Upstream did not return a valid ephemeral Live Voice token.");
  }
  return {
    token: authToken.name,
    wsEndpoint: LIVE_WS_ENDPOINT,
    model: LIVE_MODEL,
    voiceName,
    language,
    expiresAt: expireTime
  };
}

// server/lib/pdfProxy.ts
import dns from "dns/promises";
import net from "net";
var MAX_PDF_BYTES = 15 * 1024 * 1024;
var MAX_REDIRECTS = 5;
var FETCH_TIMEOUT_MS = 15e3;
var PDF_UA = "IqrafulGlobalSearch/1.0 (+https://iqraful.search; Arif Bin Younus)";
var ARCHIVE_METADATA_HOST = "archive.org";
function isPrivateIpv4(ip) {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}
function isPrivateIpv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::" || lower === "0:0:0:0:0:0:0:1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
  if (lower.startsWith("fe80:") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true;
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice(7);
    if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
  }
  return false;
}
function isBlockedIp(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true;
}
async function assertPublicHttpUrl(rawUrl) {
  if (!isSafeHttpUrl(rawUrl)) {
    throw new Error("Only http and https URLs are supported.");
  }
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Access to local or internal hosts is not permitted.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs containing credentials are not permitted.");
  }
  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error("Access to private or reserved IP ranges is not permitted.");
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error("Unable to resolve document host.");
  }
  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new Error("Access to private or internal network addresses is not permitted.");
    }
  }
  return parsed;
}
async function fetchWithSafeRedirects(initialUrl, accept, timeoutMs = FETCH_TIMEOUT_MS) {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const safeUrl = await assertPublicHttpUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(safeUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": PDF_UA,
          Accept: accept
        }
      });
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error("Upstream redirect was missing a destination.");
      }
      currentUrl = new URL(location, safeUrl.toString()).toString();
      continue;
    }
    return res;
  }
  throw new Error("Too many redirects while loading document.");
}
async function readStreamWithLimit(res, maxBytes) {
  const lenHeader = Number(res.headers.get("content-length") ?? "0");
  if (lenHeader > maxBytes) {
    throw new Error("This PDF exceeds the 15 MB in-browser preview limit.");
  }
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error("This PDF exceeds the 15 MB in-browser preview limit.");
    }
    return buf;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error("This PDF exceeds the 15 MB in-browser preview limit.");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}
async function resolveCandidatePdfUrl(rawUrl) {
  const parsed = await assertPublicHttpUrl(rawUrl);
  const host = parsed.hostname.toLowerCase();
  if (host === "arxiv.org" || host === "export.arxiv.org") {
    const absMatch = parsed.pathname.match(/^\/abs\/([^?#]+)/i);
    if (absMatch) {
      return `https://arxiv.org/pdf/${absMatch[1]}.pdf`;
    }
    if (parsed.pathname.startsWith("/pdf/") && !parsed.pathname.endsWith(".pdf")) {
      return `https://arxiv.org${parsed.pathname}.pdf`;
    }
  }
  if (host === ARCHIVE_METADATA_HOST || host === `www.${ARCHIVE_METADATA_HOST}`) {
    const detailsMatch = parsed.pathname.match(/^\/details\/([^/?#]+)/i);
    if (detailsMatch) {
      const identifier = detailsMatch[1];
      const metaUrl = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
      const metaRes = await fetchWithSafeRedirects(metaUrl, "application/json", 8e3);
      if (!metaRes.ok) {
        throw new Error("Unable to locate a downloadable PDF on Internet Archive.");
      }
      const metaJson = await metaRes.json();
      const pdfFile = (metaJson.files ?? []).find((f) => {
        if (!f.name || f.private === "true") return false;
        const lower = f.name.toLowerCase();
        return lower.endsWith(".pdf") && !lower.includes("_encrypted");
      });
      if (!pdfFile?.name) {
        throw new Error(
          "This Internet Archive item does not provide a public direct PDF (it may be borrow-only or another format). You can open the original page or upload your own PDF."
        );
      }
      return `https://archive.org/download/${encodeURIComponent(identifier)}/${pdfFile.name.split("/").map(encodeURIComponent).join("/")}`;
    }
  }
  if (host === "openlibrary.org" || host === "www.openlibrary.org") {
    throw new Error(
      "Open Library provides book metadata and lending links rather than direct PDFs. Open the original link to check availability, or upload a local PDF to read and summarize."
    );
  }
  return parsed.toString();
}
async function fetchVerifiedPdfBuffer(rawUrl) {
  const candidateUrl = await resolveCandidatePdfUrl(rawUrl);
  const res = await fetchWithSafeRedirects(candidateUrl, "application/pdf,application/octet-stream;q=0.9,*/*;q=0.2");
  if (!res.ok) {
    throw new Error(
      res.status === 403 || res.status === 401 ? "The publisher restricts automated PDF loading. Open the original link in a new tab or upload a local copy." : `Could not load PDF from source (HTTP ${res.status}).`
    );
  }
  const buffer = await readStreamWithLimit(res, MAX_PDF_BYTES);
  if (buffer.length < 5) {
    throw new Error("The source returned an empty file.");
  }
  const headerProbe = buffer.subarray(0, 1024).toString("latin1");
  if (!headerProbe.includes("%PDF-")) {
    throw new Error(
      "This link did not return a direct PDF document (it may be a publisher landing page). Open the original link or upload a local PDF."
    );
  }
  let filename = "document.pdf";
  try {
    const parsed = new URL(candidateUrl);
    const lastSeg = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || "document.pdf");
    const safeName = lastSeg.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    filename = safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`;
  } catch {
    filename = "document.pdf";
  }
  return { buffer, resolvedUrl: candidateUrl, filename };
}

// server/app.ts
function createApp() {
  const app3 = express2();
  app3.set("trust proxy", 1);
  app3.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "microphone=(self), camera=(self), geolocation=(self)");
    next();
  });
  app3.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Vary", "Authorization");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  });
  app3.use(express2.json({ limit: "7mb" }));
  app3.use((err, _req, res, next) => {
    if (err && (err.type === "entity.parse.failed" || err.status === 400)) {
      return res.status(400).json({ error: "Invalid JSON request body." });
    }
    return next(err);
  });
  const rateBuckets = /* @__PURE__ */ new Map();
  function rateLimit(maxRequests, windowMs) {
    return (req, res, next) => {
      const key = `${req.ip || "unknown"}:${req.path}`;
      const now = Date.now();
      const bucket = rateBuckets.get(key);
      if (!bucket || now > bucket.resetAt) {
        rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
        return next();
      }
      bucket.count += 1;
      if (bucket.count > maxRequests) {
        return res.status(429).json({ error: "Too many requests. Please slow down and try again." });
      }
      return next();
    };
  }
  async function maybeLogSearch(req, query, category, language, provider) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return;
    try {
      const user = await resolveUserFromToken(authHeader);
      if (user && user.id !== "admin-console") {
        await addSearchHistory(user.id, { query, category, language, provider });
      }
    } catch {
    }
  }
  app3.get("/api/health", (_req, res) => {
    const geminiHealth = getGeminiHealthStatus();
    const aiHealth = getAiProvidersHealth();
    const geminiEntry = aiHealth.providers.find((p) => p.id === "gemini");
    const effectiveGeminiStatus = !isGeminiConfigured() ? "unconfigured" : geminiEntry?.status === "quota_exhausted" || geminiEntry?.status === "rate_limited" || geminiEntry?.status === "auth_error" || geminiEntry?.status === "model_unavailable" || geminiEntry?.status === "unavailable" ? geminiEntry.status : geminiEntry?.status === "network_error" || geminiEntry?.status === "timeout" ? "unavailable" : geminiEntry?.status === "healthy" ? "online" : geminiHealth.status;
    res.json({
      ok: true,
      name: "Iqraful Global AI Search Engine",
      supabaseConfigured: isSupabaseConfigured(),
      geminiConfigured: isGeminiConfigured(),
      geminiStatus: effectiveGeminiStatus,
      geminiRetryAfterSec: Math.max(geminiEntry?.retryAfterSec ?? 0, geminiHealth.retryAfterSec ?? 0),
      geminiGenerationVerified: Boolean(geminiEntry?.generationVerified),
      geminiMessage: geminiEntry?.lastError || geminiHealth.message,
      ai: aiHealth,
      providers: getProvidersStatus()
    });
  });
  app3.get("/api/ai/status", (_req, res) => {
    res.json({
      ok: true,
      ...getAiProvidersHealth()
    });
  });
  app3.get("/api/live/status", (_req, res) => {
    const geminiHealth = getGeminiHealthStatus();
    res.json({
      ok: true,
      model: LIVE_MODEL,
      transport: "ephemeral_direct_websocket",
      serverlessCompatible: true,
      configured: isGeminiConfigured(),
      status: geminiHealth.status,
      voices: LIVE_VOICES
    });
  });
  const liveTokenSchema = z2.object({
    voiceName: z2.string().max(40).optional(),
    language: z2.enum(["en", "bn", "ar", "hi", "ur"]).default("en")
  });
  app3.post("/api/live/token", rateLimit(12, 6e4), async (req, res) => {
    const parsed = liveTokenSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid Live Voice configuration request." });
    }
    if (!isGeminiConfigured()) {
      return res.status(503).json({
        error: "Live Voice requires GEMINI_API_KEY configured on the server."
      });
    }
    const start = Date.now();
    try {
      const issued = await mintLiveVoiceToken(parsed.data);
      logAiDiagnostic({
        provider: "gemini",
        model: issued.model || LIVE_MODEL,
        requestSource: "live_token",
        httpStatus: 200,
        classification: "ok",
        durationMs: Date.now() - start,
        ok: true
      });
      return res.json({
        ok: true,
        ...issued
      });
    } catch (err) {
      const mapped = handleGeminiError(err, "live_token", Date.now() - start);
      return res.status(mapped.status).json({ error: mapped.message, classification: mapped.classification });
    }
  });
  app3.use("/api/chat", rateLimit(180, 6e4), createAnonChatRouter());
  app3.get("/api/trending", rateLimit(40, 6e4), async (_req, res) => {
    const start = Date.now();
    try {
      const data = await getTrendingTopics();
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/trending", provider: "Wikipedia+GDELT", durationMs: Date.now() - start, ok: true });
      res.removeHeader("Pragma");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=900");
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/trending", provider: "Wikipedia+GDELT", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Unable to fetch live trending topics right now.", trends: [], latestNews: [] });
    }
  });
  app3.get("/api/search/suggest", rateLimit(120, 6e4), async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 120) : "";
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    if (q.trim().length < 2) return res.json({ suggestions: [] });
    const suggestions = await searchSuggestions(q, lang);
    res.removeHeader("Pragma");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
    res.json({ suggestions });
  });
  app3.get("/api/search/web", rateLimit(60, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 300) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const domainFilter = typeof req.query.domain === "string" ? req.query.domain.slice(0, 100) : void 0;
    const rawDate = typeof req.query.date === "string" ? req.query.date : "";
    const dateFilter = ["day", "week", "month"].includes(rawDate) ? rawDate : void 0;
    try {
      const data = await searchWeb({ query: q, language: lang, page, domainFilter, dateFilter });
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/web", provider: data.providers.join(", ") || "OpenWeb", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "web", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/web", provider: "Web", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Web search providers are temporarily unavailable." });
    }
  });
  app3.get("/api/search/images", rateLimit(60, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchImages(q, page, lang);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/images", provider: data.providers.join(", ") || "Wikimedia", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "images", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/images", provider: "Images", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Image search providers are temporarily unavailable." });
    }
  });
  app3.get("/api/search/videos", rateLimit(60, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchVideos(q, page, lang);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/videos", provider: data.providers.join(", ") || "Internet Archive", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "videos", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/videos", provider: "Videos", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Video search providers are temporarily unavailable." });
    }
  });
  app3.get("/api/search/news", rateLimit(60, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    const topic = typeof req.query.topic === "string" ? req.query.topic.slice(0, 40) : "world";
    const country = typeof req.query.country === "string" ? req.query.country.slice(0, 40) : void 0;
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchNews({ query: q, topic, country, language: lang });
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/news", provider: data.providers.join(", ") || "GDELT", durationMs: Date.now() - start, ok: true });
      if (q) void maybeLogSearch(req, q, "news", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/news", provider: "News", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "News providers are temporarily unavailable." });
    }
  });
  app3.get("/api/search/academic", rateLimit(60, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 250) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchAcademic(q, page, lang);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/academic", provider: data.providers.join(", ") || "OpenAlex", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "academic", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/academic", provider: "Academic", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Academic search providers are temporarily unavailable." });
    }
  });
  app3.get("/api/search/books", rateLimit(60, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 250) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchBooksAndPdf(q, "books", page, lang);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/books", provider: data.providers.join(", ") || "Open Library", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "books", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/books", provider: "Books", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Books search providers are temporarily unavailable." });
    }
  });
  app3.get("/api/search/pdf", rateLimit(60, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 250) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchBooksAndPdf(q, "pdf", page, lang);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/pdf", provider: data.providers.join(", ") || "arXiv", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "pdf", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/pdf", provider: "PDF", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "PDF search providers are temporarily unavailable." });
    }
  });
  app3.get("/api/search/maps", rateLimit(40, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Location query is required." });
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchMaps(q, lang);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/maps", provider: "Nominatim", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "maps", lang, "OpenStreetMap Nominatim");
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/maps", provider: "Nominatim", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Map geocoding service is temporarily unavailable." });
    }
  });
  app3.get("/api/search/shopping", rateLimit(40, 6e4), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Product query is required." });
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchShopping(q, lang);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/shopping", provider: data.providers.join(", ") || "Shopping", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "shopping", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/search/shopping", provider: "Shopping", durationMs: Date.now() - start, ok: false, error: err.message });
      res.status(502).json({ error: "Shopping search is temporarily unavailable." });
    }
  });
  const aiSearchSchema = z2.object({
    query: z2.string().min(1).max(2e3),
    mode: z2.enum(["overview", "deep", "summarize", "factcheck", "translate", "compare", "writing"]).default("overview"),
    language: z2.enum(["en", "bn", "ar", "hi", "ur"]).default("en"),
    conversationId: z2.string().optional(),
    targetUrl: z2.string().optional(),
    history: z2.array(
      z2.object({
        role: z2.enum(["user", "assistant"]),
        content: z2.string().max(4e3)
      })
    ).max(10).optional()
  });
  app3.post("/api/ai/search", rateLimit(30, 6e4), async (req, res) => {
    const start = Date.now();
    const parsed = aiSearchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid AI search request." });
    }
    if (!isAnyAiProviderConfigured()) {
      return res.status(503).json({
        error: "AI Search requires GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY configured on the server."
      });
    }
    if (parsed.data.targetUrl && !isSafeHttpUrl(parsed.data.targetUrl)) {
      return res.status(400).json({ error: "Invalid target URL protocol." });
    }
    try {
      const result = await runMultiProviderAiSearch(parsed.data);
      recordTelemetry({
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        route: "/api/ai/search",
        provider: `${result.providerLabel} (${result.model})`,
        durationMs: Date.now() - start,
        ok: true
      });
      let savedConversationId = parsed.data.conversationId;
      if (req.headers.authorization?.startsWith("Bearer ")) {
        const user = await resolveUserFromToken(req.headers.authorization);
        if (user && user.id !== "admin-console") {
          void addSearchHistory(user.id, {
            query: parsed.data.query.slice(0, 300),
            category: "ai",
            language: parsed.data.language,
            provider: `${result.providerLabel}:${result.model}`
          }).catch(() => {
          });
          savedConversationId = await saveAiConversation(user.id, {
            conversationId: parsed.data.conversationId,
            title: parsed.data.query.slice(0, 120),
            mode: parsed.data.mode,
            language: parsed.data.language,
            userMessage: parsed.data.query,
            assistantMessage: result.answer,
            citations: result.citations,
            modelName: result.model
          });
        }
      }
      res.json({ ...result, conversationId: savedConversationId });
    } catch (err) {
      const e = err;
      const status = typeof e.status === "number" ? e.status : 503;
      const message = e.message || "AI Search is temporarily unavailable. Please try again.";
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/ai/search", provider: "AI Router", durationMs: Date.now() - start, ok: false, error: message });
      res.status(status).json({ error: message, attemptedProviders: e.attemptedProviders });
    }
  });
  const visionSchema = z2.object({
    imageBase64: z2.string().min(20).max(5e6),
    mimeType: z2.enum(["image/jpeg", "image/png", "image/webp"]),
    lensImageBase64: z2.string().min(20).max(7e5).optional(),
    lensMimeType: z2.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
    prompt: z2.string().max(600).optional(),
    language: z2.enum(["en", "bn", "ar", "hi", "ur"]).default("en")
  });
  app3.post("/api/ai/vision", rateLimit(20, 6e4), async (req, res) => {
    const start = Date.now();
    const parsed = visionSchema.safeParse(req.body);
    if (!parsed.success) {
      const reqLang = typeof req.body?.language === "string" ? req.body.language : "en";
      const msgByLang = {
        bn: "\u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u098F\u0995\u099F\u09BF \u09AC\u09C8\u09A7 JPEG, PNG \u0985\u09A5\u09AC\u09BE WebP \u099B\u09AC\u09BF (\u09B8\u09B0\u09CD\u09AC\u09CB\u099A\u09CD\u099A \u09E9.\u09EB MB) \u09A8\u09BF\u09B0\u09CD\u09AC\u09BE\u099A\u09A8 \u0995\u09B0\u09C1\u09A8\u0964",
        ar: "\u064A\u0631\u062C\u0649 \u0627\u062E\u062A\u064A\u0627\u0631 \u0635\u0648\u0631\u0629 \u0635\u0627\u0644\u062D\u0629 \u0628\u0635\u064A\u063A\u0629 JPEG \u0623\u0648 PNG \u0623\u0648 WebP (\u0628\u062D\u062F \u0623\u0642\u0635\u0649 3.5 \u0645\u064A\u062C\u0627\u0628\u0627\u064A\u062A).",
        hi: "\u0915\u0943\u092A\u092F\u093E \u090F\u0915 \u092E\u093E\u0928\u094D\u092F JPEG, PNG \u092F\u093E WebP \u091B\u0935\u093F (\u0905\u0927\u093F\u0915\u0924\u092E 3.5 MB) \u091A\u0941\u0928\u0947\u0902\u0964",
        ur: "\u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u0627\u06CC\u06A9 \u062F\u0631\u0633\u062A JPEG\u060C PNG \u06CC\u0627 WebP \u062A\u0635\u0648\u06CC\u0631 (\u0632\u06CC\u0627\u062F\u06C1 \u0633\u06D2 \u0632\u06CC\u0627\u062F\u06C1 3.5 MB) \u0645\u0646\u062A\u062E\u0628 \u06A9\u0631\u06CC\u06BA\u06D4"
      };
      return res.status(400).json({
        error: msgByLang[reqLang] || "Please upload a valid PNG, JPEG, or WebP image (under 3.5 MB).",
        code: "invalid_image"
      });
    }
    try {
      const result = await runMultiProviderVisualSearch(parsed.data);
      const durationMs = Date.now() - start;
      const providerLabel = [
        result.lensProvider ? "SerpAPI Google Lens" : null,
        result.visionProvider === "gemini" ? "Gemini Vision" : result.visionProvider === "groq" ? "Groq Vision" : null
      ].filter(Boolean).join(" + ") || "Visual Search";
      recordTelemetry({
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        route: "/api/ai/vision",
        provider: providerLabel,
        durationMs,
        ok: true
      });
      res.json(result);
    } catch (err) {
      const durationMs = Date.now() - start;
      if (err instanceof VisualSearchError) {
        recordTelemetry({
          timestamp: (/* @__PURE__ */ new Date()).toISOString(),
          route: "/api/ai/vision",
          provider: "Visual Search",
          durationMs,
          ok: false,
          error: err.code
        });
        return res.status(err.status).json({
          error: err.message,
          code: err.code,
          attemptedProviders: err.attemptedProviders
        });
      }
      const reqLang = parsed.data.language;
      const fallbackMsg = {
        bn: "\u09A6\u09C1\u0983\u0996\u09BF\u09A4, \u098F\u0987 \u09AE\u09C1\u09B9\u09C2\u09B0\u09CD\u09A4\u09C7 \u09AD\u09BF\u099C\u09CD\u09AF\u09C1\u09AF\u09BC\u09BE\u09B2 \u09B8\u09BE\u09B0\u09CD\u099A \u09B8\u09AE\u09CD\u09AA\u09A8\u09CD\u09A8 \u0995\u09B0\u09BE \u09AF\u09BE\u09AF\u09BC\u09A8\u09BF\u0964 \u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u0986\u09AC\u09BE\u09B0 \u099A\u09C7\u09B7\u09CD\u099F\u09BE \u0995\u09B0\u09C1\u09A8\u0964",
        ar: "\u0639\u0630\u0631\u064B\u0627\u060C \u062A\u0639\u0630\u0631 \u0625\u062A\u0645\u0627\u0645 \u0627\u0644\u0628\u062D\u062B \u0627\u0644\u0645\u0631\u0626\u064A \u062D\u0627\u0644\u064A\u064B\u0627. \u064A\u0631\u062C\u0649 \u0627\u0644\u0645\u062D\u0627\u0648\u0644\u0629 \u0645\u0631\u0629 \u0623\u062E\u0631\u0649.",
        hi: "\u0915\u094D\u0937\u092E\u093E \u0915\u0930\u0947\u0902, \u0905\u092D\u0940 \u0935\u093F\u091C\u093C\u0941\u0905\u0932 \u0938\u0930\u094D\u091A \u092A\u0942\u0930\u093E \u0928\u0939\u0940\u0902 \u0939\u094B \u0938\u0915\u093E\u0964 \u0915\u0943\u092A\u092F\u093E \u092B\u093F\u0930 \u0938\u0947 \u092A\u094D\u0930\u092F\u093E\u0938 \u0915\u0930\u0947\u0902\u0964",
        ur: "\u0645\u0639\u0630\u0631\u062A\u060C \u0627\u0633 \u0648\u0642\u062A \u0648\u06CC\u0698\u0648\u0644 \u0633\u0631\u0686 \u0645\u06A9\u0645\u0644 \u0646\u06C1\u06CC\u06BA \u06C1\u0648 \u0633\u06A9\u0627\u06D4 \u0628\u0631\u0627\u06C1 \u06A9\u0631\u0645 \u062F\u0648\u0628\u0627\u0631\u06C1 \u06A9\u0648\u0634\u0634 \u06A9\u0631\u06CC\u06BA\u06D4"
      };
      recordTelemetry({
        timestamp: (/* @__PURE__ */ new Date()).toISOString(),
        route: "/api/ai/vision",
        provider: "Visual Search",
        durationMs,
        ok: false,
        error: "visual_search_internal_error"
      });
      return res.status(502).json({
        error: fallbackMsg[reqLang] || "Sorry, visual search could not be completed right now. Please try again.",
        code: "all_failed"
      });
    }
  });
  app3.get("/api/pdf/proxy", rateLimit(30, 6e4), async (req, res) => {
    const start = Date.now();
    const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
    if (!rawUrl || !isSafeHttpUrl(rawUrl) || rawUrl.length > 1500) {
      return res.status(400).json({ error: "Please provide a valid http or https PDF URL." });
    }
    try {
      const { buffer, resolvedUrl, filename } = await fetchVerifiedPdfBuffer(rawUrl);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/pdf/proxy", provider: "PDF Proxy", durationMs: Date.now() - start, ok: true });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("X-Resolved-Pdf-Url", resolvedUrl);
      res.setHeader("Content-Length", String(buffer.length));
      return res.send(buffer);
    } catch (err) {
      const message = err.message || "Unable to load PDF document.";
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/pdf/proxy", provider: "PDF Proxy", durationMs: Date.now() - start, ok: false, error: message });
      const status = message.includes("not permitted") ? 403 : message.includes("exceeds") ? 413 : 422;
      return res.status(status).json({ error: message });
    }
  });
  const summarizeDocSchema = z2.object({
    title: z2.string().min(1).max(400),
    text: z2.string().min(40).max(32e3),
    authors: z2.array(z2.string().max(150)).max(12).optional(),
    year: z2.string().max(20).optional(),
    sourceUrl: z2.string().max(1e3).optional(),
    style: z2.enum(["executive", "takeaways", "methods", "bullets", "simple"]).default("executive"),
    language: z2.enum(["en", "bn", "ar", "hi", "ur"]).default("en")
  });
  app3.post("/api/ai/summarize-document", rateLimit(20, 6e4), async (req, res) => {
    const start = Date.now();
    const parsed = summarizeDocSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Please provide at least a short excerpt of extracted document text to summarize." });
    }
    if (!isAnyAiProviderConfigured()) {
      return res.status(503).json({ error: "Document summarization requires an AI provider key configured on the server." });
    }
    if (parsed.data.sourceUrl && !isSafeHttpUrl(parsed.data.sourceUrl)) {
      return res.status(400).json({ error: "Invalid source URL." });
    }
    try {
      const result = await runMultiProviderDocumentSummary(parsed.data);
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/ai/summarize-document", provider: `${result.providerLabel} Summary`, durationMs: Date.now() - start, ok: true });
      return res.json(result);
    } catch (err) {
      const e = err;
      const status = typeof e.status === "number" ? e.status : 503;
      const message = e.message || "Document summarization is temporarily unavailable.";
      recordTelemetry({ timestamp: (/* @__PURE__ */ new Date()).toISOString(), route: "/api/ai/summarize-document", provider: "AI Summary Router", durationMs: Date.now() - start, ok: false, error: message });
      return res.status(status).json({ error: message });
    }
  });
  const feedbackSchema = z2.object({
    query: z2.string().min(1).max(500),
    category: z2.string().min(1).max(40),
    rating: z2.enum(["helpful", "not_helpful"]),
    comment: z2.string().max(1e3).optional()
  });
  app3.post("/api/feedback", rateLimit(20, 6e4), async (req, res) => {
    const parsed = feedbackSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid feedback submission." });
    const user = await resolveUserFromToken(req.headers.authorization);
    const entry = await addFeedback({
      userId: user && user.id !== "admin-console" ? user.id : null,
      ...parsed.data
    });
    res.status(201).json({ ok: true, entry });
  });
  const registerSchema = z2.object({
    email: z2.string().email().max(200),
    password: z2.string().min(8).max(128),
    displayName: z2.string().min(1).max(100)
  });
  app3.post("/api/auth/register", rateLimit(15, 6e4), async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Please provide a valid name, email, and password (8+ characters)." });
    }
    try {
      const result = await registerUser(parsed.data);
      res.status(201).json({ ...result, storageMode: isSupabaseConfigured() ? "supabase" : "preview" });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  const loginSchema = z2.object({
    email: z2.string().email().max(200),
    password: z2.string().min(1).max(128)
  });
  app3.post("/api/auth/login", rateLimit(20, 6e4), async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Please enter a valid email and password." });
    }
    try {
      const result = await loginUser(parsed.data);
      res.json({ ...result, storageMode: isSupabaseConfigured() ? "supabase" : "preview" });
    } catch (err) {
      res.status(401).json({ error: err.message });
    }
  });
  app3.post("/api/auth/logout", (req, res) => {
    revokeBearerToken(req.headers.authorization);
    res.json({ ok: true });
  });
  app3.post("/api/auth/forgot-password", rateLimit(10, 6e4), async (req, res) => {
    const parsed = z2.object({ email: z2.string().email().max(200) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    try {
      const redirectBase = process.env.APP_URL?.trim();
      const result = await requestPasswordReset(parsed.data.email, redirectBase || void 0);
      if (!result.ok) {
        return res.status(503).json({ error: result.message });
      }
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ error: err.message || "Unable to send recovery email." });
    }
  });
  app3.get("/api/auth/me", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user) return res.status(401).json({ error: "Not signed in." });
    res.json({ user, storageMode: isSupabaseConfigured() ? "supabase" : "preview" });
  });
  app3.get("/api/dashboard", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") {
      return res.status(401).json({ error: "Please sign in to access your dashboard." });
    }
    try {
      const data = await getUserDashboardData(user.id);
      res.json({ user, storageMode: isSupabaseConfigured() ? "supabase" : "preview", ...data });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });
  app3.delete("/api/dashboard/history", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    await clearSearchHistory(user.id);
    res.json({ ok: true });
  });
  const savedSearchSchema = z2.object({
    label: z2.string().min(1).max(200),
    query: z2.string().min(1).max(500),
    category: z2.string().min(1).max(40)
  });
  app3.post("/api/dashboard/saved", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Please sign in to save searches." });
    const parsed = savedSearchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid saved search." });
    const item = await addSavedSearch(user.id, parsed.data);
    res.status(201).json({ item });
  });
  app3.delete("/api/dashboard/saved/:id", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    await deleteSavedSearch(user.id, req.params.id);
    res.json({ ok: true });
  });
  const bookmarkSchema = z2.object({
    title: z2.string().min(1).max(300),
    url: z2.string().url().max(1e3),
    snippet: z2.string().max(1e3).optional(),
    category: z2.string().max(40).optional(),
    sourceName: z2.string().max(120).optional()
  });
  app3.post("/api/dashboard/bookmarks", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Please sign in to bookmark results." });
    const parsed = bookmarkSchema.safeParse(req.body);
    if (!parsed.success || !isSafeHttpUrl(parsed.data.url)) {
      return res.status(400).json({ error: "Invalid bookmark URL." });
    }
    const item = await addBookmark(user.id, parsed.data);
    res.status(201).json({ item });
  });
  app3.delete("/api/dashboard/bookmarks/:id", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    await deleteBookmark(user.id, req.params.id);
    res.json({ ok: true });
  });
  const prefsSchema = z2.object({
    displayName: z2.string().min(1).max(100).optional(),
    theme: z2.enum(["dark", "light"]).optional(),
    language: z2.enum(["en", "bn", "ar", "hi", "ur"]).optional(),
    safeSearch: z2.boolean().optional(),
    resultsPerPage: z2.number().int().min(6).max(50).optional(),
    defaultAiMode: z2.enum(["overview", "deep", "summarize", "factcheck", "translate", "compare", "writing"]).optional()
  });
  app3.put("/api/dashboard/preferences", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    const parsed = prefsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid preferences payload." });
    const { displayName, ...prefs } = parsed.data;
    await updateUserPreferences(user.id, prefs, displayName);
    res.json({ ok: true });
  });
  app3.get("/api/admin/status", (_req, res) => {
    res.json(getAdminSetupStatus());
  });
  app3.post("/api/admin/claim", rateLimit(10, 6e4), (req, res) => {
    const parsed = z2.object({ passcode: z2.string().min(8).max(128) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Choose an admin passcode of at least 8 characters." });
    }
    const claimed = claimInitialAdminPasscode(parsed.data.passcode);
    if (!claimed) {
      return res.status(403).json({ error: "Admin passcode is already configured." });
    }
    res.json({ ok: true, token: createAdminSessionToken() });
  });
  app3.post("/api/admin/login", rateLimit(10, 6e4), (req, res) => {
    const parsed = z2.object({ passcode: z2.string().min(1).max(128) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter the admin passcode." });
    if (!verifyAdminPasscode(parsed.data.passcode)) {
      return res.status(401).json({ error: "Incorrect admin passcode." });
    }
    res.json({ ok: true, token: createAdminSessionToken() });
  });
  app3.get("/api/admin/overview", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    const adminTokenOk = isAdminTokenValid(req.headers.authorization);
    if (!adminTokenOk && user?.role !== "admin") {
      return res.status(403).json({ error: "Admin authorization required." });
    }
    const overview = await getAdminOverview();
    res.json({
      ...overview,
      providers: getProvidersStatus(),
      setup: getAdminSetupStatus()
    });
  });
  app3.patch("/api/admin/feedback/:id", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!isAdminTokenValid(req.headers.authorization) && user?.role !== "admin") {
      return res.status(403).json({ error: "Admin authorization required." });
    }
    const parsed = z2.object({ status: z2.enum(["open", "reviewed", "resolved"]) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid status." });
    await updateFeedbackStatus(req.params.id, parsed.data.status);
    res.json({ ok: true });
  });
  return app3;
}
var app = createApp();

// server/lib/liveVoice.ts
import { GoogleGenAI, Modality } from "@google/genai";
import { WebSocketServer } from "ws";
var LIVE_MODEL2 = "gemini-4-live";
var LIVE_VOICES2 = [
  { id: "Zephyr", label: "Zephyr", description: "Bright & natural" },
  { id: "Puck", label: "Puck", description: "Upbeat & friendly" },
  { id: "Kore", label: "Kore", description: "Clear & calm" },
  { id: "Charon", label: "Charon", description: "Deep & informative" },
  { id: "Fenrir", label: "Fenrir", description: "Warm & expressive" }
];
var ALLOWED_VOICES2 = new Set(LIVE_VOICES2.map((v) => v.id));
var LANG_NAMES5 = {
  en: "English",
  bn: "Bengali (\u09AC\u09BE\u0982\u09B2\u09BE)",
  ar: "Arabic (\u0627\u0644\u0639\u0631\u0628\u064A\u0629)",
  hi: "Hindi (\u0939\u093F\u0928\u094D\u0926\u0940)",
  ur: "Urdu (\u0627\u0631\u062F\u0648)"
};
var cachedLiveClient = null;
function getLiveClient() {
  if (!isGeminiConfigured()) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  if (!cachedLiveClient) {
    cachedLiveClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build"
        }
      }
    });
  }
  return cachedLiveClient;
}
function buildLiveSystemInstruction2(language) {
  const safeLang = sanitizeSupportedLanguage(language);
  return [
    "You are Iqraful Live, the real-time voice assistant for Iqraful Global AI Search.",
    buildLiveVoiceLanguagePolicy(safeLang),
    "Keep answers conversational, clear, concise, and helpful for voice listening\u2014avoid long markdown tables, raw URLs, or noisy formatting.",
    "Never invent facts, statistics, or citations; if you are unsure about live real-time data, say so clearly."
  ].join(" ");
}
function safeSendJson(ws, payload) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
    }
  }
}
var MAX_GLOBAL_SESSIONS = 20;
var MAX_PER_IP_SESSIONS = 3;
var activeGlobalSessions = 0;
var activeIpCounts = /* @__PURE__ */ new Map();
function extractClientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  if (raw) return raw.split(",")[0]?.trim() || "unknown";
  return req.socket?.remoteAddress || "unknown";
}
function sanitizeVoice(raw) {
  if (typeof raw === "string" && ALLOWED_VOICES2.has(raw)) return raw;
  return "Zephyr";
}
function sanitizeLanguage(raw) {
  if (typeof raw === "string" && Object.prototype.hasOwnProperty.call(LANG_NAMES5, raw)) {
    return raw;
  }
  return "en";
}
function formatUpstreamLiveError(err) {
  const raw = err instanceof Error ? err.message : String(err ?? "Live session error.");
  const lower = raw.toLowerCase();
  if (raw.includes("429") || lower.includes("quota") || lower.includes("resource_exhausted")) {
    return "Voice conversations are temporarily paused due to Gemini API quota limits. Check Settings > Secrets.";
  }
  if (raw.includes("401") || raw.includes("403") || lower.includes("api key") || lower.includes("permission")) {
    return "The configured GEMINI_API_KEY was rejected. Please verify it in Settings > Secrets.";
  }
  if (raw.includes("404") || lower.includes("not found")) {
    return "The gemini-4-live model is unavailable on this API key or endpoint.";
  }
  return "Unable to connect to the Live voice session right now. Please try again.";
}
function attachGeminiLiveServer(httpServer) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1048576
    // 1 MB max frame size
  });
  httpServer.on("upgrade", (req, socket, head) => {
    try {
      const host = req.headers.host || "localhost";
      const url = new URL(req.url || "/", `http://${host}`);
      if (url.pathname !== "/ws/live") {
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, url);
      });
    } catch {
      socket.destroy();
    }
  });
  wss.on("connection", async (clientWs, req, url) => {
    const ip = extractClientIp(req);
    const ipCount = activeIpCounts.get(ip) ?? 0;
    if (!isGeminiConfigured()) {
      safeSendJson(clientWs, {
        type: "error",
        message: "Live voice conversations require GEMINI_API_KEY configured on the server."
      });
      clientWs.close(1011, "unconfigured");
      return;
    }
    if (activeGlobalSessions >= MAX_GLOBAL_SESSIONS || ipCount >= MAX_PER_IP_SESSIONS) {
      safeSendJson(clientWs, {
        type: "error",
        message: "Too many active voice sessions. Please wait a moment and try again."
      });
      clientWs.close(1013, "busy");
      return;
    }
    activeGlobalSessions += 1;
    activeIpCounts.set(ip, ipCount + 1);
    const voiceName = sanitizeVoice(url.searchParams.get("voice"));
    const language = sanitizeLanguage(url.searchParams.get("lang"));
    let closed = false;
    let liveSession = null;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      activeGlobalSessions = Math.max(0, activeGlobalSessions - 1);
      const curr = activeIpCounts.get(ip) ?? 1;
      if (curr <= 1) activeIpCounts.delete(ip);
      else activeIpCounts.set(ip, curr - 1);
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
        }
        liveSession = null;
      }
    };
    try {
      const liveAi = getLiveClient();
      const sessionPromise = liveAi.live.connect({
        model: LIVE_MODEL2,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName }
            }
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: buildLiveSystemInstruction2(language)
        },
        callbacks: {
          onmessage: (message) => {
            if (closed) return;
            const content = message.serverContent;
            if (!content) return;
            if (content.inputTranscription?.text) {
              safeSendJson(clientWs, {
                type: "inputTranscript",
                text: content.inputTranscription.text
              });
            }
            if (content.outputTranscription?.text) {
              safeSendJson(clientWs, {
                type: "outputTranscript",
                text: content.outputTranscription.text
              });
            }
            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeSendJson(clientWs, {
                  type: "audio",
                  data: part.inlineData.data
                });
              }
            }
            if (content.interrupted) {
              safeSendJson(clientWs, { type: "interrupted" });
            }
            if (content.turnComplete) {
              safeSendJson(clientWs, { type: "turnComplete" });
            }
          },
          onerror: (err) => {
            safeSendJson(clientWs, {
              type: "error",
              message: formatUpstreamLiveError(err)
            });
          },
          onclose: () => {
            if (!closed) {
              safeSendJson(clientWs, { type: "closed", reason: "Session closed." });
              if (clientWs.readyState === clientWs.OPEN) {
                clientWs.close(1e3, "upstream_closed");
              }
              cleanup();
            }
          }
        }
      });
      clientWs.on("message", (rawData) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(rawData.toString());
          if (parsed.type === "stop") {
            cleanup();
            if (clientWs.readyState === clientWs.OPEN) {
              clientWs.close(1e3, "client_stopped");
            }
            return;
          }
          void sessionPromise.then((session) => {
            if (closed) return;
            if (parsed.type === "audio" && typeof parsed.audio === "string" && parsed.audio.length > 0 && parsed.audio.length <= 2e5) {
              session.sendRealtimeInput({
                audio: {
                  data: parsed.audio,
                  mimeType: "audio/pcm;rate=16000"
                }
              });
            } else if (parsed.type === "text" && typeof parsed.text === "string") {
              const trimmed = parsed.text.trim().slice(0, 1200);
              if (trimmed) {
                session.sendRealtimeInput({ text: trimmed });
              }
            }
          }).catch(() => {
          });
        } catch {
        }
      });
      clientWs.on("close", () => cleanup());
      clientWs.on("error", () => cleanup());
      liveSession = await sessionPromise;
      if (closed) {
        try {
          liveSession.close();
        } catch {
        }
        return;
      }
      safeSendJson(clientWs, {
        type: "ready",
        model: LIVE_MODEL2,
        voiceName,
        language
      });
    } catch (err) {
      safeSendJson(clientWs, {
        type: "error",
        message: formatUpstreamLiveError(err)
      });
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.close(1011, "connect_failed");
      }
      cleanup();
    }
  });
}

// server.ts
var app2 = createApp();
async function startServer() {
  const port = Number(process.env.PORT ?? 3e3);
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app2.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distPath)) {
      app2.use(
        "/assets",
        express3.static(path.join(distPath, "assets"), {
          maxAge: "1y",
          immutable: true
        })
      );
      app2.use(
        express3.static(distPath, {
          index: false,
          maxAge: "1h"
        })
      );
      app2.get("*", (req, res) => {
        if (req.path.startsWith("/api/")) {
          return res.status(404).json({ error: "API route not found." });
        }
        res.setHeader("Cache-Control", "no-cache, must-revalidate");
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }
  const httpServer = http.createServer(app2);
  attachGeminiLiveServer(httpServer);
  httpServer.listen(port, "0.0.0.0", () => {
    console.log(`Iqraful server running on http://localhost:${port}`);
  });
}
startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
