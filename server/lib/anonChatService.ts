import crypto from "crypto";
import type { Request } from "express";
import { getSupabaseAdmin, isSupabaseConfigured } from "./store.ts";

// ---------------------------------------------------------------------------
// Types & Constants
// ---------------------------------------------------------------------------
export type ChatLanguage = "any" | "en" | "bn" | "ar" | "hi" | "ur";
export type ChatStatus = "idle" | "waiting" | "matched" | "ended";
export type ReportReason = "spam" | "harassment" | "inappropriate" | "scam" | "other";

export interface PartnerPayload {
  alias: string;
  countryCode: string | null;
  countryLabel: string;
  language: ChatLanguage;
  partnerType?: "human" | "ai";
}

export interface ChatMessagePayload {
  id: string;
  sender: "self" | "partner";
  content: string;
  createdAt: string;
  partnerType?: "human" | "ai";
}

interface LocalSession {
  id: string;
  clientHash: string;
  alias: string;
  countryCode: string | null;
  countryLabel: string;
  preferredLanguage: ChatLanguage;
  status: ChatStatus;
  roomId: string | null;
  inboxChannel: string;
  queuedAt: number | null;
  lastHeartbeat: number;
  createdAt: number;
  msgTimestamps: number[];
  recentTexts: Array<{ text: string; at: number }>;
  abuseStrikes: number;
  cooldownUntil: number;
  joinTimestamps: number[];
}

interface LocalRoom {
  id: string;
  sessionA: string;
  sessionB: string;
  channelSecret: string;
  status: "active" | "ended";
  createdAt: number;
  messages: Array<{ id: string; senderSessionId: string; content: string; createdAt: string }>;
}

const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours max session life
const HEARTBEAT_ACTIVE_MS = 45 * 1000; // 45s active window
const STALE_CLEANUP_MS = 2 * 60 * 1000; // 2m stale cleanup
const BLOCK_TTL_MS = 24 * 60 * 60 * 1000; // 24h hashed block retention
const MAX_MESSAGES_IN_ROOM = 200;

const CHAT_SECRET =
  process.env.CHAT_SESSION_SECRET && process.env.CHAT_SESSION_SECRET.length >= 16
    ? process.env.CHAT_SESSION_SECRET
    : process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
      ? process.env.SESSION_SECRET
      : crypto.randomBytes(32).toString("hex");

function dailySalt(): string {
  const day = new Date().toISOString().slice(0, 10);
  return `${CHAT_SECRET}:${day}`;
}

function hashValue(raw: string): string {
  return crypto.createHmac("sha256", dailySalt()).update(raw).digest("hex").slice(0, 28);
}

function randomSecretHex(bytes = 24): string {
  return crypto.randomBytes(bytes).toString("hex");
}

function buildRoomTopic(roomId: string, channelSecret: string): string {
  return `iq-room-${roomId}-${channelSecret}`;
}

function buildInboxTopic(sessionId: string, rawInbox?: string | null): string {
  if (rawInbox && rawInbox.startsWith("iq-inbox-") && rawInbox.length >= 24) {
    return rawInbox;
  }
  const fallbackSig = crypto.createHmac("sha256", CHAT_SECRET).update(`inbox:${sessionId}`).digest("hex").slice(0, 32);
  return `iq-inbox-${fallbackSig}`;
}

function buildRoomSecretFallback(roomId: string, rawSecret?: string | null): string {
  if (rawSecret && rawSecret.length >= 24) return rawSecret;
  return crypto.createHmac("sha256", CHAT_SECRET).update(`room:${roomId}`).digest("hex").slice(0, 48);
}

// ---------------------------------------------------------------------------
// Anonymous Identity & Safe Country Header Helpers (NO raw IP storage!)
// ---------------------------------------------------------------------------
const ALIAS_ADJ = [
  "Cosmic", "Stellar", "Bright", "Calm", "Curious", "Gentle", "Azure",
  "Silver", "Solar", "Polar", "Aurora", "Lunar", "Swift", "Kind", "Open",
];
const ALIAS_NOUN = [
  "Traveler", "Explorer", "Listener", "Thinker", "Seeker", "Voyager",
  "Horizon", "Nomad", "Beacon", "Comet", "Navigator", "Observer", "Guest",
];

function generateAlias(): string {
  const adj = ALIAS_ADJ[crypto.randomInt(ALIAS_ADJ.length)];
  const noun = ALIAS_NOUN[crypto.randomInt(ALIAS_NOUN.length)];
  const num = crypto.randomInt(100, 999);
  return `${adj} ${noun} #${num}`;
}

const REGION_DISPLAY = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();

export function extractCountryFromReq(req: Request): { code: string | null; label: string } {
  const headerKeys = [
    "cf-ipcountry",
    "x-vercel-ip-country",
    "x-appengine-country",
    "fly-client-ip-country",
    "x-country-code",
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

export function extractIpHash(req: Request): string {
  const fwd = req.headers["x-forwarded-for"];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  const ip = raw ? raw.split(",")[0].trim() : req.socket?.remoteAddress || "unknown";
  return hashValue(`ip:${ip}`);
}

// ---------------------------------------------------------------------------
// HMAC-Signed Anonymous Session Token (stored strictly in client memory)
// ---------------------------------------------------------------------------
export function signSessionToken(sessionId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ sid: sessionId, exp: Date.now() + SESSION_TTL_MS })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", CHAT_SECRET).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionToken(token?: string | null): string | null {
  if (!token || typeof token !== "string") return null;
  const clean = token.startsWith("Bearer ") ? token.slice(7).trim() : token.trim();
  const parts = clean.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac("sha256", CHAT_SECRET).update(payload).digest("base64url");
  const bufA = Buffer.from(sig);
  const bufB = Buffer.from(expected);
  if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      sid?: string;
      exp?: number;
    };
    if (!parsed.sid || !parsed.exp || Date.now() > parsed.exp) return null;
    if (!/^[0-9a-f-]{36}$/i.test(parsed.sid)) return null;
    return parsed.sid;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Anti-Abuse, Flood Protection & Text Sanitization
// ---------------------------------------------------------------------------
const SUSPICIOUS_URL_REGEX = /(bit\.ly|tinyurl\.com|grabify\.link|iplogger\.org|free-nitro|crypto-airdrop)/i;
const SEVERE_ABUSE_REGEX = /(\bkill yourself\b|\bkys\b|\brape you\b)/i;

// Per-session ephemeral abuse counters (serverless-safe best effort + DB checks)
interface AbuseState {
  msgTimestamps: number[];
  recentTexts: Array<{ text: string; at: number }>;
  abuseStrikes: number;
  cooldownUntil: number;
  joinTimestamps: number[];
}
const abuseCounters = new Map<string, AbuseState>();

function getAbuseState(sessionId: string): AbuseState {
  let state = abuseCounters.get(sessionId);
  if (!state) {
    state = { msgTimestamps: [], recentTexts: [], abuseStrikes: 0, cooldownUntil: 0, joinTimestamps: [] };
    abuseCounters.set(sessionId, state);
  }
  return state;
}

export function sanitizeMessageText(raw: string): string {
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .trim()
    .slice(0, 1000);
}

export function checkChatMessageSafety(sessionId: string, text: string): { ok: boolean; reason?: string } {
  return checkMessageSafety(sessionId, text);
}

function checkMessageSafety(sessionId: string, text: string): { ok: boolean; reason?: string } {
  const state = getAbuseState(sessionId);
  const now = Date.now();
  if (now < state.cooldownUntil) {
    const secs = Math.ceil((state.cooldownUntil - now) / 1000);
    return { ok: false, reason: `Slow down — messaging paused for ${secs}s due to rapid activity.` };
  }
  if (!text) return { ok: false, reason: "Message cannot be empty." };

  state.msgTimestamps = state.msgTimestamps.filter((t) => now - t < 60_000);
  const burst = state.msgTimestamps.filter((t) => now - t < 4_000).length;
  if (burst >= 6 || state.msgTimestamps.length >= 30) {
    state.abuseStrikes += 1;
    if (state.abuseStrikes >= 3) state.cooldownUntil = now + 20_000;
    return { ok: false, reason: "You are sending messages too quickly. Please wait a few seconds." };
  }

  const normalized = text.toLowerCase();
  state.recentTexts = state.recentTexts.filter((r) => now - r.at < 10_000);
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
    if (state.abuseStrikes >= 2) state.cooldownUntil = now + 60_000;
    return { ok: false, reason: "Harmful or abusive content is not permitted in Anonymous Chat." };
  }

  state.msgTimestamps.push(now);
  state.recentTexts.push({ text: normalized, at: now });
  return { ok: true };
}

function checkJoinRateLimit(sessionId: string): boolean {
  const state = getAbuseState(sessionId);
  const now = Date.now();
  state.joinTimestamps = state.joinTimestamps.filter((t) => now - t < 30_000);
  if (state.joinTimestamps.length >= 10) return false;
  state.joinTimestamps.push(now);
  return true;
}

// ---------------------------------------------------------------------------
// Supabase Schema Diagnostics & Realtime HTTP Broadcast API (Server-Only!)
// ---------------------------------------------------------------------------
export interface ChatCapabilities {
  supabaseConfigured: boolean;
  supabaseSchemaReady: boolean;
  tables: Record<string, boolean>;
  realtimeColumnsReady: boolean;
  matchRpcReady: boolean;
  cleanupRpcReady: boolean;
  realtimeBroadcastOk: boolean;
  realtimeBroadcastStatus: number | null;
  missingMigration: string | null;
  checkedAt: string;
}

let cachedCaps: { value: ChatCapabilities; expiresAt: number } | null = null;
let lastCleanupAt = 0;

export async function broadcastRealtimeEvent(
  topic: string,
  event: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; status: number | null }> {
  const url = process.env.SUPABASE_URL?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !serviceKey) return { ok: false, status: null };

  const endpoint = `${url.replace(/\/+$/, "")}/realtime/v1/api/broadcast`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: [{ topic, event, payload }],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    return { ok: res.ok, status: res.status };
  } catch {
    return { ok: false, status: null };
  }
}

export async function checkSupabaseChatCapabilities(force = false): Promise<ChatCapabilities> {
  if (!force && cachedCaps && Date.now() < cachedCaps.expiresAt) {
    return cachedCaps.value;
  }

  const configured = isSupabaseConfigured();
  const emptyTables: Record<string, boolean> = {
    anon_chat_sessions: false,
    anon_chat_rooms: false,
    anon_chat_messages: false,
    anon_chat_blocks: false,
    anon_chat_reports: false,
  };

  if (!configured) {
    const val: ChatCapabilities = {
      supabaseConfigured: false,
      supabaseSchemaReady: false,
      tables: emptyTables,
      realtimeColumnsReady: false,
      matchRpcReady: false,
      cleanupRpcReady: false,
      realtimeBroadcastOk: false,
      realtimeBroadcastStatus: null,
      missingMigration: "002_anonymous_chat.sql",
      checkedAt: new Date().toISOString(),
    };
    cachedCaps = { value: val, expiresAt: Date.now() + 30_000 };
    return val;
  }

  const admin = (await getSupabaseAdmin())!;
  const tableNames = Object.keys(emptyTables);
  const tableChecks = await Promise.all(
    tableNames.map(async (name) => {
      try {
        // Real GET select (limit 1) avoids false positives from HEAD responses
        const { error } = await admin.from(name).select("created_at").limit(1);
        return [name, !error] as const;
      } catch {
        return [name, false] as const;
      }
    })
  );
  const tables: Record<string, boolean> = {};
  for (const [k, ok] of tableChecks) tables[k] = ok;
  const allTablesExist = Object.values(tables).every(Boolean);

  // Check additive columns for Supabase Realtime cross-instance delivery
  let realtimeColumnsReady = false;
  if (tables.anon_chat_sessions && tables.anon_chat_rooms) {
    try {
      const [sRes, rRes] = await Promise.all([
        admin.from("anon_chat_sessions").select("inbox_channel").limit(1),
        admin.from("anon_chat_rooms").select("channel_secret").limit(1),
      ]);
      realtimeColumnsReady = !sRes.error && !rRes.error;
    } catch {
      realtimeColumnsReady = false;
    }
  }

  // Probe cleanup RPC (safe read/delete of expired rows only)
  let cleanupRpcReady = false;
  if (allTablesExist) {
    try {
      const { error } = await admin.rpc("cleanup_expired_anonymous_chat");
      cleanupRpcReady = !error;
    } catch {
      cleanupRpcReady = false;
    }
  }

  // Probe match RPC with a non-existent UUID (non-destructive, returns matched: false)
  let matchRpcReady = false;
  if (allTablesExist) {
    try {
      const { data, error } = await admin.rpc("match_anonymous_chat_session", {
        p_session_id: "00000000-0000-0000-0000-000000000000",
        p_preferred_lang: "any",
      });
      matchRpcReady = !error && Array.isArray(data);
    } catch {
      matchRpcReady = false;
    }
  }

  // Probe Supabase Realtime HTTP Broadcast endpoint with an ephemeral unsubscribed topic
  const rtProbe = await broadcastRealtimeEvent(
    `iq-probe-${crypto.randomBytes(6).toString("hex")}`,
    "iqraful:probe",
    { ts: Date.now() }
  );

  let missingMigration: string | null = null;
  if (!allTablesExist || !cleanupRpcReady || !matchRpcReady) {
    missingMigration = "002_anonymous_chat.sql";
  } else if (!realtimeColumnsReady) {
    missingMigration = "003_anonymous_chat_realtime.sql";
  }

  const val: ChatCapabilities = {
    supabaseConfigured: true,
    supabaseSchemaReady: allTablesExist && matchRpcReady && cleanupRpcReady,
    tables,
    realtimeColumnsReady,
    matchRpcReady,
    cleanupRpcReady,
    realtimeBroadcastOk: rtProbe.ok,
    realtimeBroadcastStatus: rtProbe.status,
    missingMigration,
    checkedAt: new Date().toISOString(),
  };

  cachedCaps = { value: val, expiresAt: Date.now() + 60_000 };
  return val;
}

async function maybeCleanupExpiredSupabase() {
  const now = Date.now();
  if (now - lastCleanupAt < 25_000) return;
  lastCleanupAt = now;
  try {
    const admin = await getSupabaseAdmin();
    if (admin) await admin.rpc("cleanup_expired_anonymous_chat");
  } catch {
    // Non-fatal opportunistic sweep
  }
}

// ---------------------------------------------------------------------------
// Local In-Memory Fallback Store (only used when Supabase is NOT configured)
// ---------------------------------------------------------------------------
const localSessions = new Map<string, LocalSession>();
const localRooms = new Map<string, LocalRoom>();
const localBlocks = new Map<string, number>();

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

function isLocalBlocked(hashA: string, hashB: string): boolean {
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

function endLocalRoom(roomId: string) {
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

// ---------------------------------------------------------------------------
// Public Config & Live Status
// ---------------------------------------------------------------------------
export async function getPublicChatConfig() {
  const caps = await checkSupabaseChatCapabilities(false);
  const supabaseUrl = process.env.SUPABASE_URL?.trim() || "";
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY?.trim() || "";
  const realtimeEnabled = Boolean(
    caps.supabaseConfigured && caps.supabaseSchemaReady && caps.realtimeBroadcastOk && supabaseUrl && supabaseAnonKey
  );

  // NEVER expose SUPABASE_SERVICE_ROLE_KEY here — only the public browser anon key!
  return {
    realtimeEnabled,
    supabaseUrl: realtimeEnabled ? supabaseUrl : null,
    supabaseAnonKey: realtimeEnabled ? supabaseAnonKey : null,
    transport: realtimeEnabled ? "supabase_realtime" : caps.supabaseSchemaReady ? "supabase_http_sync" : "server_http_sync",
    backend: caps.supabaseSchemaReady ? "supabase_atomic" : "server_memory_fallback",
    supabaseConfigured: caps.supabaseConfigured,
    supabaseSchemaReady: caps.supabaseSchemaReady,
    realtimeBroadcastOk: caps.realtimeBroadcastOk,
    missingMigration: caps.missingMigration,
  };
}

const STATS_CACHE_TTL_MS = 10_000;
let liveStatsCache: {
  expiresAt: number;
  data: { onlineCount: number; waitingCount: number; activeRooms: number };
} | null = null;
let liveStatsInFlight: Promise<{ onlineCount: number; waitingCount: number; activeRooms: number }> | null = null;

export async function getLiveStats(): Promise<{
  onlineCount: number;
  waitingCount: number;
  activeRooms: number;
}> {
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
        const admin = (await getSupabaseAdmin())!;
        const activeCutoff = new Date(Date.now() - HEARTBEAT_ACTIVE_MS).toISOString();
        const [onlineRes, waitingRes, roomsRes] = await Promise.all([
          admin.from("anon_chat_sessions").select("id", { count: "exact", head: true }).gt("last_heartbeat", activeCutoff).neq("status", "ended"),
          admin.from("anon_chat_sessions").select("id", { count: "exact", head: true }).eq("status", "waiting").gt("last_heartbeat", activeCutoff),
          admin.from("anon_chat_rooms").select("id", { count: "exact", head: true }).eq("status", "active"),
        ]);
        const result = {
          onlineCount: onlineRes.count ?? 0,
          waitingCount: waitingRes.count ?? 0,
          activeRooms: roomsRes.count ?? 0,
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

export async function getAnonChatStatus(forceProbe = false) {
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
    checkedAt: caps.checkedAt,
  };
}

// ---------------------------------------------------------------------------
// 1. Session Init / Resume (NO login required)
// ---------------------------------------------------------------------------
export async function initOrResumeSession(params: {
  sessionToken?: string;
  deviceKey?: string;
  preferredLanguage: ChatLanguage;
  country: { code: string | null; label: string };
}) {
  const caps = await checkSupabaseChatCapabilities(false);
  const verifiedSid = verifySessionToken(params.sessionToken);

  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    void maybeCleanupExpiredSupabase();
    const admin = (await getSupabaseAdmin())!;

    // Try resuming valid existing session
    if (verifiedSid) {
      const { data: existing } = await admin
        .from("anon_chat_sessions")
        .select("id, alias, country_code, country_label, preferred_language, status, current_room_id, inbox_channel")
        .eq("id", verifiedSid)
        .maybeSingle();

      if (existing && existing.status !== "ended") {
        const nowIso = new Date().toISOString();
        const expiresIso = new Date(Date.now() + SESSION_TTL_MS).toISOString();
        const [, synced] = await Promise.all([
          admin
            .from("anon_chat_sessions")
            .update({ last_heartbeat: nowIso, expires_at: expiresIso })
            .eq("id", verifiedSid),
          syncSessionState(verifiedSid, existing),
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
            language: existing.preferred_language as ChatLanguage,
          },
          ...synced,
        };
      }
    }

    // Create brand-new anonymous session (no email, phone, username, or raw IP)
    const sid = crypto.randomUUID();
    const deviceMaterial = params.deviceKey || crypto.randomUUID();
    const alias = generateAlias();
    const inboxChannel = `iq-inbox-${randomSecretHex(24)}`;
    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    const baseRow: Record<string, unknown> = {
      id: sid,
      client_hash: hashValue(`dev:${deviceMaterial}`),
      alias,
      country_code: params.country.code,
      country_label: params.country.label,
      preferred_language: params.preferredLanguage,
      status: "idle",
      current_room_id: null,
      queued_at: null,
      last_heartbeat: nowIso,
      expires_at: expiresIso,
    };
    if (caps.realtimeColumnsReady) {
      baseRow.inbox_channel = inboxChannel;
    }

    const { error } = await admin.from("anon_chat_sessions").insert(baseRow);
    if (error) {
      throw new Error("Could not initialize anonymous chat session.");
    }

    const stats = await getLiveStats();
    return {
      sessionToken: signSessionToken(sid),
      sessionId: sid,
      inboxChannel: caps.realtimeColumnsReady ? inboxChannel : buildInboxTopic(sid, null),
      self: {
        alias,
        countryCode: params.country.code,
        countryLabel: params.country.label,
        language: params.preferredLanguage,
      },
      status: "idle" as ChatStatus,
      roomId: null,
      channelName: null,
      partner: null,
      messages: [] as ChatMessagePayload[],
      stats,
    };
  }

  // Local fallback when Supabase is not configured
  sweepLocalState();
  if (verifiedSid && localSessions.has(verifiedSid)) {
    const existing = localSessions.get(verifiedSid)!;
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
        language: existing.preferredLanguage,
      },
      ...synced,
    };
  }

  const sid = crypto.randomUUID();
  const inboxChannel = `iq-inbox-${randomSecretHex(24)}`;
  const session: LocalSession = {
    id: sid,
    clientHash: hashValue(`dev:${params.deviceKey || crypto.randomUUID()}`),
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
    joinTimestamps: [],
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
      language: session.preferredLanguage,
    },
    status: "idle" as ChatStatus,
    roomId: null,
    channelName: null,
    partner: null,
    messages: [] as ChatMessagePayload[],
    stats,
  };
}

// ---------------------------------------------------------------------------
// 2. Authoritative State Sync & Reconnect Recovery
// ---------------------------------------------------------------------------
export async function syncSessionState(
  sessionId: string,
  preloadedSession?: {
    id: string;
    status: string;
    current_room_id: string | null;
    queued_at?: string | null;
  }
) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const session = preloadedSession
      ? preloadedSession
      : (
          await admin
            .from("anon_chat_sessions")
            .select("id, status, current_room_id, queued_at")
            .eq("id", sessionId)
            .maybeSingle()
        ).data;

    if (!session) {
      return {
        status: "ended" as ChatStatus,
        roomId: null,
        channelName: null,
        partner: null,
        messages: [] as ChatMessagePayload[],
        stats: await getLiveStats(),
      };
    }

    // Refresh heartbeat only when not already refreshed by caller (e.g. initOrResumeSession)
    const heartbeatPromise = preloadedSession
      ? Promise.resolve()
      : admin
          .from("anon_chat_sessions")
          .update({
            last_heartbeat: new Date().toISOString(),
            expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
          })
          .eq("id", sessionId);

    if (session.status === "matched" && session.current_room_id) {
      const [, roomRes] = await Promise.all([
        heartbeatPromise,
        admin
          .from("anon_chat_rooms")
          .select("id, session_a, session_b, channel_secret, status")
          .eq("id", session.current_room_id)
          .eq("status", "active")
          .maybeSingle(),
      ]);
      const room = roomRes.data;

      if (room) {
        const partnerId = room.session_a === sessionId ? room.session_b : room.session_a;
        const [partnerRes, msgsRes] = await Promise.all([
          admin.from("anon_chat_sessions").select("id, alias, country_code, country_label, preferred_language").eq("id", partnerId).maybeSingle(),
          admin.from("anon_chat_messages").select("id, sender_session, content, created_at").eq("room_id", room.id).order("created_at", { ascending: true }).limit(MAX_MESSAGES_IN_ROOM),
        ]);

        if (partnerRes.data) {
          const channelSecret = buildRoomSecretFallback(room.id, room.channel_secret);
          return {
            status: "matched" as ChatStatus,
            roomId: room.id as string,
            channelName: buildRoomTopic(room.id, channelSecret),
            partner: {
              alias: partnerRes.data.alias,
              countryCode: partnerRes.data.country_code,
              countryLabel: partnerRes.data.country_label,
              language: partnerRes.data.preferred_language as ChatLanguage,
            } as PartnerPayload,
            messages: (msgsRes.data ?? []).map((m) => ({
              id: m.id,
              sender: m.sender_session === sessionId ? "self" : "partner",
              content: m.content,
              createdAt: m.created_at,
            })) as ChatMessagePayload[],
            stats: await getLiveStats(),
          };
        }
      }

      // Room ended or disappeared — clean dangling pointer
      await admin
        .from("anon_chat_sessions")
        .update({ status: "idle", current_room_id: null })
        .eq("id", sessionId);
      return {
        status: "ended" as ChatStatus,
        roomId: null,
        channelName: null,
        partner: null,
        messages: [] as ChatMessagePayload[],
        stats: await getLiveStats(),
      };
    }

    await heartbeatPromise;
    const queuedAtIso = session.status === "waiting" ? (session.queued_at ?? null) : null;
    const secondsWaiting =
      queuedAtIso && Number.isFinite(Date.parse(queuedAtIso))
        ? Math.max(0, Math.floor((Date.now() - Date.parse(queuedAtIso)) / 1000))
        : 0;
    return {
      status: session.status as ChatStatus,
      roomId: null,
      channelName: null,
      partner: null,
      messages: [] as ChatMessagePayload[],
      queuedAt: queuedAtIso,
      secondsWaiting,
      aiFallbackAfterSec: 12,
      stats: await getLiveStats(),
    };
  }

  // Local fallback
  const session = localSessions.get(sessionId);
  if (!session) {
    return {
      status: "ended" as ChatStatus,
      roomId: null,
      channelName: null,
      partner: null,
      messages: [] as ChatMessagePayload[],
      stats: await getLiveStats(),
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
          status: "matched" as ChatStatus,
          roomId: room.id,
          channelName: buildRoomTopic(room.id, room.channelSecret),
          partner: {
            alias: partner.alias,
            countryCode: partner.countryCode,
            countryLabel: partner.countryLabel,
            language: partner.preferredLanguage,
          },
          messages: room.messages.map((m) => ({
            id: m.id,
            sender: m.senderSessionId === sessionId ? "self" : "partner",
            content: m.content,
            createdAt: m.createdAt,
          })),
          stats: await getLiveStats(),
        };
      }
    }
    session.roomId = null;
    session.status = "idle";
  }

  const localQueuedAtIso =
    session.status === "waiting" && session.queuedAt ? new Date(session.queuedAt).toISOString() : null;
  const localSecondsWaiting =
    session.status === "waiting" && session.queuedAt
      ? Math.max(0, Math.floor((Date.now() - session.queuedAt) / 1000))
      : 0;
  return {
    status: session.status,
    roomId: null,
    channelName: null,
    partner: null,
    messages: [] as ChatMessagePayload[],
    queuedAt: localQueuedAtIso,
    secondsWaiting: localSecondsWaiting,
    aiFallbackAfterSec: 12,
    stats: await getLiveStats(),
  };
}

// ---------------------------------------------------------------------------
// 3. Atomic Global Matchmaking (FOR UPDATE SKIP LOCKED via Supabase RPC)
// ---------------------------------------------------------------------------
export async function joinQueueAtomic(sessionId: string, preferredLanguage: ChatLanguage) {
  if (!checkJoinRateLimit(sessionId)) {
    throw new Error("RATE_LIMIT:Too many match requests. Please wait a few seconds.");
  }

  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    void maybeCleanupExpiredSupabase();
    const admin = (await getSupabaseAdmin())!;

    // Update heartbeat first so caller is definitely eligible & active
    const { data: selfRow } = await admin
      .from("anon_chat_sessions")
      .select("id, alias, country_code, country_label, preferred_language, inbox_channel")
      .eq("id", sessionId)
      .maybeSingle();

    if (!selfRow) {
      throw new Error("SESSION_EXPIRED:Your temporary chat session expired. Please start again.");
    }

    await admin
      .from("anon_chat_sessions")
      .update({
        preferred_language: preferredLanguage,
        last_heartbeat: new Date().toISOString(),
        expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      })
      .eq("id", sessionId);

    const { data: rpcRows, error } = await admin.rpc("match_anonymous_chat_session", {
      p_session_id: sessionId,
      p_preferred_lang: preferredLanguage,
    });

    if (error) {
      throw new Error("Unable to access matchmaking queue right now.");
    }

    const row = Array.isArray(rpcRows) ? rpcRows[0] : rpcRows;
    if (!row || !row.matched || !row.room_id) {
      const { data: qRow } = await admin
        .from("anon_chat_sessions")
        .select("queued_at")
        .eq("id", sessionId)
        .maybeSingle();
      const queuedAtIso = qRow?.queued_at ?? new Date().toISOString();
      const secondsWaiting = Number.isFinite(Date.parse(queuedAtIso))
        ? Math.max(0, Math.floor((Date.now() - Date.parse(queuedAtIso)) / 1000))
        : 0;
      return {
        status: "waiting" as const,
        roomId: null,
        channelName: null,
        partner: null,
        messages: [] as ChatMessagePayload[],
        queuedAt: queuedAtIso,
        secondsWaiting,
        aiFallbackAfterSec: 12,
        stats: await getLiveStats(),
      };
    }

    // Fetch channel_secret & partner_inbox_channel cleanly (supports both 002 and 003 schemas)
    let channelSecret: string = row.channel_secret || "";
    let partnerInbox: string = row.partner_inbox_channel || "";
    let partnerLang: ChatLanguage = (row.partner_language as ChatLanguage) || "any";

    if (!channelSecret) {
      const { data: roomRow } = await admin.from("anon_chat_rooms").select("channel_secret").eq("id", row.room_id).maybeSingle();
      channelSecret = buildRoomSecretFallback(row.room_id, roomRow?.channel_secret ?? null);
    }
    if (!partnerInbox) {
      const { data: pRow } = await admin.from("anon_chat_sessions").select("inbox_channel, preferred_language").eq("id", row.partner_session_id).maybeSingle();
      partnerInbox = buildInboxTopic(row.partner_session_id, pRow?.inbox_channel ?? null);
      if (pRow?.preferred_language) partnerLang = pRow.preferred_language as ChatLanguage;
    }

    const channelName = buildRoomTopic(row.room_id, channelSecret);
    const partnerPayload: PartnerPayload = {
      alias: row.partner_alias,
      countryCode: row.partner_country_code,
      countryLabel: row.partner_country_label,
      language: partnerLang,
      partnerType: "human",
    };

    const selfPayload: PartnerPayload = {
      alias: selfRow.alias,
      countryCode: selfRow.country_code,
      countryLabel: selfRow.country_label,
      language: preferredLanguage,
    };

    // Notify waiting partner instantly over their private Supabase Realtime inbox channel!
    void broadcastRealtimeEvent(partnerInbox, "chat:matched", {
      roomId: row.room_id,
      channelName,
      partner: selfPayload,
    });

    // Also include existing ephemeral messages in case this was an idempotent re-join
    const { data: msgs } = await admin
      .from("anon_chat_messages")
      .select("id, sender_session, content, created_at")
      .eq("room_id", row.room_id)
      .order("created_at", { ascending: true })
      .limit(MAX_MESSAGES_IN_ROOM);

    return {
      status: "matched" as const,
      roomId: row.room_id as string,
      channelName,
      partner: partnerPayload,
      messages: (msgs ?? []).map((m) => ({
        id: m.id,
        sender: m.sender_session === sessionId ? "self" : "partner",
        content: m.content,
        createdAt: m.created_at,
      })) as ChatMessagePayload[],
      stats: await getLiveStats(),
    };
  }

  // Local fallback when Supabase is not configured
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
    (c) =>
      c.id !== self.id &&
      c.status === "waiting" &&
      !c.roomId &&
      Date.now() - c.lastHeartbeat <= HEARTBEAT_ACTIVE_MS &&
      c.clientHash !== self.clientHash &&
      !isLocalBlocked(self.clientHash, c.clientHash) &&
      (preferredLanguage === "any" || c.preferredLanguage === "any" || c.preferredLanguage === preferredLanguage)
  );

  if (candidates.length === 0) {
    const queuedAtIso = new Date(self.queuedAt).toISOString();
    return {
      status: "waiting" as const,
      roomId: null,
      channelName: null,
      partner: null,
      messages: [] as ChatMessagePayload[],
      queuedAt: queuedAtIso,
      secondsWaiting: Math.max(0, Math.floor((Date.now() - self.queuedAt) / 1000)),
      aiFallbackAfterSec: 12,
      stats: await getLiveStats(),
    };
  }

  candidates.sort((a, b) => (a.queuedAt ?? 0) - (b.queuedAt ?? 0));
  const partner = candidates[0];
  const roomId = crypto.randomUUID();
  const channelSecret = randomSecretHex(24);
  localRooms.set(roomId, {
    id: roomId,
    sessionA: self.id,
    sessionB: partner.id,
    channelSecret,
    status: "active",
    createdAt: Date.now(),
    messages: [],
  });

  self.status = "matched";
  self.roomId = roomId;
  self.queuedAt = null;
  partner.status = "matched";
  partner.roomId = roomId;
  partner.queuedAt = null;

  return {
    status: "matched" as const,
    roomId,
    channelName: buildRoomTopic(roomId, channelSecret),
    partner: {
      alias: partner.alias,
      countryCode: partner.countryCode,
      countryLabel: partner.countryLabel,
      language: partner.preferredLanguage,
      partnerType: "human" as const,
    },
    messages: [] as ChatMessagePayload[],
    stats: await getLiveStats(),
  };
}

export async function cancelQueue(sessionId: string) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    await admin
      .from("anon_chat_sessions")
      .update({ status: "idle", queued_at: null, last_heartbeat: new Date().toISOString() })
      .eq("id", sessionId)
      .eq("status", "waiting");
    return { ok: true, stats: await getLiveStats() };
  }
  const s = localSessions.get(sessionId);
  if (s && s.status === "waiting") {
    s.status = "idle";
    s.queuedAt = null;
  }
  return { ok: true, stats: await getLiveStats() };
}

// ---------------------------------------------------------------------------
// 4. Verified Real-Time Message Relay (Server-Side Moderation + Broadcast)
// ---------------------------------------------------------------------------
export async function sendChatMessage(params: {
  sessionId: string;
  content: string;
  clientMsgId?: string;
}) {
  const clean = sanitizeMessageText(params.content);
  const safety = checkMessageSafety(params.sessionId, clean);
  if (!safety.ok) {
    throw new Error(`WARNING:${safety.reason || "Message blocked by safety filter."}`);
  }

  const msgId =
    params.clientMsgId && /^[0-9a-f-]{36}$/i.test(params.clientMsgId)
      ? params.clientMsgId
      : crypto.randomUUID();
  const createdAt = new Date().toISOString();

  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data: session } = await admin
      .from("anon_chat_sessions")
      .select("id, status, current_room_id")
      .eq("id", params.sessionId)
      .maybeSingle();

    if (!session || session.status !== "matched" || !session.current_room_id) {
      throw new Error("NOT_MATCHED:You are not connected to a partner right now.");
    }

    const { data: room } = await admin
      .from("anon_chat_rooms")
      .select("id, session_a, session_b, channel_secret, status")
      .eq("id", session.current_room_id)
      .eq("status", "active")
      .maybeSingle();

    if (!room || (room.session_a !== params.sessionId && room.session_b !== params.sessionId)) {
      await admin
        .from("anon_chat_sessions")
        .update({ status: "idle", current_room_id: null })
        .eq("id", params.sessionId);
      throw new Error("ROOM_ENDED:Your partner has left the chat.");
    }

    // Idempotent insert by UUID
    const { error: insertErr } = await admin.from("anon_chat_messages").upsert(
      {
        id: msgId,
        room_id: room.id,
        sender_session: params.sessionId,
        content: clean,
        created_at: createdAt,
      },
      { onConflict: "id", ignoreDuplicates: true }
    );
    if (insertErr) {
      throw new Error("Failed to deliver message.");
    }

    const channelSecret = buildRoomSecretFallback(room.id, room.channel_secret);
    const topic = buildRoomTopic(room.id, channelSecret);

    // Broadcast to private room channel — NEVER expose sender session ID to clients!
    const senderTag = crypto.createHmac("sha256", channelSecret).update(params.sessionId).digest("hex").slice(0, 16);
    void admin
      .from("anon_chat_sessions")
      .update({ last_heartbeat: createdAt })
      .eq("id", params.sessionId);
    void broadcastRealtimeEvent(topic, "message:new", {
      roomId: room.id,
      id: msgId,
      senderTag,
      content: clean,
      createdAt,
    });

    return {
      ok: true,
      message: { id: msgId, sender: "self" as const, content: clean, createdAt },
      senderTag,
    };
  }

  // Local fallback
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
    message: { id: msgId, sender: "self" as const, content: clean, createdAt },
    senderTag: "",
  };
}

export async function broadcastTyping(sessionId: string, isTyping: boolean) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (!caps.supabaseSchemaReady || !isSupabaseConfigured()) return { ok: true };

  const admin = (await getSupabaseAdmin())!;
  const { data: session } = await admin
    .from("anon_chat_sessions")
    .select("current_room_id, status")
    .eq("id", sessionId)
    .maybeSingle();

  if (!session || session.status !== "matched" || !session.current_room_id) return { ok: false };

  const { data: room } = await admin
    .from("anon_chat_rooms")
    .select("id, channel_secret, session_a, session_b, status")
    .eq("id", session.current_room_id)
    .eq("status", "active")
    .maybeSingle();

  if (!room || (room.session_a !== sessionId && room.session_b !== sessionId)) return { ok: false };

  const channelSecret = buildRoomSecretFallback(room.id, room.channel_secret);
  const senderTag = crypto.createHmac("sha256", channelSecret).update(sessionId).digest("hex").slice(0, 16);
  await broadcastRealtimeEvent(buildRoomTopic(room.id, channelSecret), "partner:typing", {
    senderTag,
    isTyping: Boolean(isTyping),
  });
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 5. End Room, Next Partner, Block, Report & Immediate Ephemeral Purge
// ---------------------------------------------------------------------------
export async function endActiveRoom(
  sessionId: string,
  reason: "ended" | "next" | "blocked" | "left"
): Promise<{ ended: boolean; partnerHash: string | null; roomId: string | null }> {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data: session } = await admin
      .from("anon_chat_sessions")
      .select("id, current_room_id")
      .eq("id", sessionId)
      .maybeSingle();

    if (!session || !session.current_room_id) {
      await admin
        .from("anon_chat_sessions")
        .update({ status: reason === "left" ? "ended" : "idle", queued_at: null })
        .eq("id", sessionId);
      return { ended: false, partnerHash: null, roomId: null };
    }

    const roomId = session.current_room_id as string;
    const { data: room } = await admin
      .from("anon_chat_rooms")
      .select("id, session_a, session_b, channel_secret, status")
      .eq("id", roomId)
      .maybeSingle();

    let partnerHash: string | null = null;
    if (room) {
      const partnerId = room.session_a === sessionId ? room.session_b : room.session_a;
      const { data: partnerRow } = await admin
        .from("anon_chat_sessions")
        .select("client_hash")
        .eq("id", partnerId)
        .maybeSingle();
      partnerHash = partnerRow?.client_hash ?? null;

      // Immediately purge messages & room from database
      await admin.from("anon_chat_messages").delete().eq("room_id", roomId);
      await admin.from("anon_chat_rooms").delete().eq("id", roomId);

      // Transition both sessions out of the ended room
      await admin
        .from("anon_chat_sessions")
        .update({ status: "idle", current_room_id: null, queued_at: null })
        .in("id", [room.session_a, room.session_b]);

      // Notify partner over private Supabase Realtime channel
      const channelSecret = buildRoomSecretFallback(room.id, room.channel_secret);
      const senderTag = crypto.createHmac("sha256", channelSecret).update(sessionId).digest("hex").slice(0, 16);
      await broadcastRealtimeEvent(buildRoomTopic(room.id, channelSecret), "partner:left", {
        roomId: room.id,
        reason,
        senderTag,
      });
    }

    if (reason === "left") {
      await admin.from("anon_chat_sessions").delete().eq("id", sessionId);
    }

    return { ended: true, partnerHash, roomId };
  }

  // Local fallback
  const session = localSessions.get(sessionId);
  if (!session) return { ended: false, partnerHash: null, roomId: null };
  let partnerHash: string | null = null;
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

export async function blockPartnerAndEnd(sessionId: string) {
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data: self } = await admin
      .from("anon_chat_sessions")
      .select("client_hash")
      .eq("id", sessionId)
      .maybeSingle();

    const ended = await endActiveRoom(sessionId, "blocked");
    if (self?.client_hash && ended.partnerHash) {
      await admin.from("anon_chat_blocks").upsert({
        blocker_hash: self.client_hash,
        blocked_hash: ended.partnerHash,
        expires_at: new Date(Date.now() + BLOCK_TTL_MS).toISOString(),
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

export async function reportPartner(params: {
  sessionId: string;
  reason: ReportReason;
  details: string;
  alsoBlock: boolean;
}) {
  const caps = await checkSupabaseChatCapabilities(false);
  const cleanDetails = params.details.trim().slice(0, 500);

  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data: self } = await admin
      .from("anon_chat_sessions")
      .select("client_hash, current_room_id")
      .eq("id", params.sessionId)
      .maybeSingle();

    let reportedHash = "unknown";
    let roomId: string | null = self?.current_room_id ?? null;

    if (roomId) {
      const { data: room } = await admin
        .from("anon_chat_rooms")
        .select("session_a, session_b")
        .eq("id", roomId)
        .maybeSingle();
      if (room) {
        const pid = room.session_a === params.sessionId ? room.session_b : room.session_a;
        const { data: pRow } = await admin
          .from("anon_chat_sessions")
          .select("client_hash")
          .eq("id", pid)
          .maybeSingle();
        if (pRow?.client_hash) reportedHash = pRow.client_hash;
      }
    }

    await admin.from("anon_chat_reports").insert({
      room_id: roomId,
      reporter_hash: self?.client_hash ?? "unknown",
      reported_hash: reportedHash,
      reason: params.reason,
      details: cleanDetails,
    });

    if (params.alsoBlock) {
      if (self?.client_hash && reportedHash !== "unknown") {
        await admin.from("anon_chat_blocks").upsert({
          blocker_hash: self.client_hash,
          blocked_hash: reportedHash,
          expires_at: new Date(Date.now() + BLOCK_TTL_MS).toISOString(),
        });
      }
      await endActiveRoom(params.sessionId, "blocked");
    }

    return {
      ok: true,
      message: params.alsoBlock
        ? "Report submitted and user blocked. Thank you for helping keep Iqraful safe."
        : "Report submitted anonymously. Thank you for helping keep Iqraful safe.",
    };
  }

  if (params.alsoBlock) {
    await blockPartnerAndEnd(params.sessionId);
  }
  return {
    ok: true,
    message: params.alsoBlock
      ? "Report submitted and user blocked. Thank you for helping keep Iqraful safe."
      : "Report submitted anonymously. Thank you for helping keep Iqraful safe.",
  };
}

// Compute caller's private senderTag so client can filter out its own echoed broadcast cleanly
export function computeSenderTag(channelName: string, sessionId: string): string {
  // channelName format: iq-room-<uuid>-<secret>
  const secret = channelName.slice(8 + 36 + 1);
  if (!secret) return "";
  return crypto.createHmac("sha256", secret).update(sessionId).digest("hex").slice(0, 16);
}
