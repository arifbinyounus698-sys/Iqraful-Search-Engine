import crypto from "crypto";
import { runMultiProviderChatReply } from "./aiRouter.ts";
import {
  checkChatMessageSafety,
  checkSupabaseChatCapabilities,
  joinQueueAtomic,
  sanitizeMessageText,
  type ChatLanguage,
  type ChatMessagePayload,
  type PartnerPayload,
} from "./anonChatService.ts";
import { getSupabaseAdmin, isSupabaseConfigured } from "./store.ts";

export const AI_FALLBACK_AFTER_MS = 12_000;
export const AI_FALLBACK_AFTER_SEC = Math.round(AI_FALLBACK_AFTER_MS / 1000);
const AI_TIMER_GRACE_MS = 800;
const AI_ROOM_TTL_MS = 2 * 60 * 60 * 1000;
const MAX_HISTORY_TURNS = 14;
const HEARTBEAT_ACTIVE_MS = 45 * 1000;

const HYBRID_SECRET =
  process.env.CHAT_SESSION_SECRET && process.env.CHAT_SESSION_SECRET.length >= 16
    ? process.env.CHAT_SESSION_SECRET
    : process.env.SESSION_SECRET && process.env.SESSION_SECRET.length >= 16
      ? process.env.SESSION_SECRET
      : crypto.randomBytes(32).toString("hex");

// Short-lived per-container guards for idempotency & cancellation (zero permanent DB storage!)
const endedAiRooms = new Map<string, number>();
const handledClientMsgCache = new Map<
  string,
  { expiresAt: number; response: AiMessageResult }
>();
const aiRateBuckets = new Map<string, number[]>();
const activeAiByWaitKey = new Map<
  string,
  { expiresAt: number; aiToken: string; aiRoomId: string; greeting: ChatMessagePayload; partner: PartnerPayload }
>();
const activeAiControllers = new Map<string, AbortController>();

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

function allowAiMessage(sessionId: string): boolean {
  const now = Date.now();
  const list = (aiRateBuckets.get(sessionId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= 20) return false;
  list.push(now);
  aiRateBuckets.set(sessionId, list);
  return true;
}

export interface AiTokenPayload {
  kind: "iq_ai_room";
  sid: string;
  aiRoomId: string;
  lang: ChatLanguage;
  startedAt: number;
  exp: number;
}

export function signAiRoomToken(payload: Omit<AiTokenPayload, "kind" | "exp">): string {
  const full: AiTokenPayload = {
    kind: "iq_ai_room",
    ...payload,
    exp: Date.now() + AI_ROOM_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(full)).toString("base64url");
  const sig = crypto.createHmac("sha256", HYBRID_SECRET).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyAiRoomToken(token: string | null | undefined, expectedSessionId: string): AiTokenPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.trim().split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac("sha256", HYBRID_SECRET).update(encoded).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as Partial<AiTokenPayload>;
    if (
      parsed.kind !== "iq_ai_room" ||
      !parsed.sid ||
      parsed.sid !== expectedSessionId ||
      !parsed.aiRoomId ||
      !parsed.exp ||
      Date.now() > parsed.exp
    ) {
      return null;
    }
    return parsed as AiTokenPayload;
  } catch {
    return null;
  }
}

export function buildAiPartnerPayload(lang: ChatLanguage): PartnerPayload {
  return {
    alias: "Iqraful AI Chat Partner",
    countryCode: null,
    countryLabel: "AI Assistant",
    language: lang,
    partnerType: "ai",
  };
}

export function markAiRoomEnded(aiRoomId: string) {
  endedAiRooms.set(aiRoomId, Date.now() + AI_ROOM_TTL_MS);
  const ctrl = activeAiControllers.get(aiRoomId);
  if (ctrl) {
    ctrl.abort();
    activeAiControllers.delete(aiRoomId);
  }
}

function localizedAiError(lang: ChatLanguage, kind: "unavailable" | "quota" | "ended"): string {
  const effective = lang === "any" ? "en" : lang;
  const map: Record<Exclude<ChatLanguage, "any">, Record<typeof kind, string>> = {
    bn: {
      unavailable: "দুঃখিত, এই মুহূর্তে Iqraful AI Chat Partner সাড়া দিতে পারছে না। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
      quota: "এই মুহূর্তে AI সেবার সীমা সাময়িকভাবে পূর্ণ। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন অথবা নতুন পার্টনার খুঁজুন।",
      ended: "এই AI চ্যাট সেশনটি শেষ হয়ে গেছে। নতুন চ্যাট শুরু করুন।",
    },
    en: {
      unavailable: "Sorry, Iqraful AI Chat Partner is temporarily unavailable. Please try again shortly.",
      quota: "AI chat capacity is temporarily full. Please wait a moment and try again, or keep searching for a human partner.",
      ended: "This AI chat session has ended. Start a new chat to continue.",
    },
    ar: {
      unavailable: "عذرًا، شريك الدردشة الذكي غير متاح مؤقتًا. يرجى المحاولة لاحقًا.",
      quota: "تم بلوغ الحد المؤقت لخدمة الذكاء الاصطناعي. يرجى المحاولة بعد قليل.",
      ended: "انتهت جلسة الدردشة مع الذكاء الاصطناعي.",
    },
    hi: {
      unavailable: "क्षमा करें, Iqraful AI Chat Partner अभी अस्थायी रूप से अनुपलब्ध है। कृपया थोड़ी देर बाद प्रयास करें।",
      quota: "AI चैट सीमा अस्थायी रूप से पूरी है। कृपया कुछ देर बाद पुनः प्रयास करें।",
      ended: "यह AI चैट सत्र समाप्त हो गया है।",
    },
    ur: {
      unavailable: "معذرت، Iqraful AI Chat Partner عارضی طور پر دستیاب نہیں ہے۔ براہ کرم کچھ دیر بعد کوشش کریں۔",
      quota: "AI چیٹ کی حد عارضی طور پر مکمل ہے۔ براہ کرم کچھ دیر بعد دوبارہ کوشش کریں۔",
      ended: "یہ AI چیٹ سیشن ختم ہو چکا ہے۔",
    },
  };
  return map[effective][kind];
}

export interface ActivateAiResult {
  activated: boolean;
  status: "matched_human" | "matched_ai" | "waiting" | "ended";
  aiFallbackAfterSec: number;
  secondsRemaining: number;
  aiToken?: string;
  roomId?: string;
  partner?: PartnerPayload;
  greeting?: ChatMessagePayload;
  provider?: string;
  model?: string;
  fallbackUsed?: boolean;
  // If already matched with a human during the countdown:
  humanMatch?: Awaited<ReturnType<typeof joinQueueAtomic>>;
}

export async function activateAiPartner(
  sessionId: string,
  preferredLanguage: ChatLanguage
): Promise<ActivateAiResult> {
  sweepHybridCaches();
  const caps = await checkSupabaseChatCapabilities(false);

  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data: session } = await admin
      .from("anon_chat_sessions")
      .select("id, status, current_room_id, queued_at, preferred_language")
      .eq("id", sessionId)
      .maybeSingle();

    if (!session || session.status === "ended") {
      return {
        activated: false,
        status: "ended",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 0,
      };
    }

    // Human-first guarantee: if a real human matched simultaneously, Human ALWAYS wins!
    if (session.status === "matched" && session.current_room_id) {
      const humanMatch = await joinQueueAtomic(sessionId, preferredLanguage);
      return {
        activated: false,
        status: "matched_human",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 0,
        humanMatch,
      };
    }

    if (session.status !== "waiting" || !session.queued_at) {
      return {
        activated: false,
        status: "waiting",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: AI_FALLBACK_AFTER_SEC,
      };
    }

    // Server-authoritative countdown enforcement
    const queuedAtMs = Date.parse(session.queued_at);
    const elapsedMs = Number.isFinite(queuedAtMs) ? Math.max(0, Date.now() - queuedAtMs) : 0;
    if (elapsedMs + AI_TIMER_GRACE_MS < AI_FALLBACK_AFTER_MS) {
      return {
        activated: false,
        status: "waiting",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: Math.max(1, Math.ceil((AI_FALLBACK_AFTER_MS - elapsedMs) / 1000)),
      };
    }

    // One last atomic human check before activating AI (zero missed humans!)
    const lastTryHuman = await joinQueueAtomic(sessionId, preferredLanguage);
    if (lastTryHuman.status === "matched" && lastTryHuman.partner) {
      return {
        activated: false,
        status: "matched_human",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 0,
        humanMatch: lastTryHuman,
      };
    }

    // Deterministic waitKey prevents duplicate AI partners from refreshes/double-clicks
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
        greeting: existing.greeting,
      };
    }

    // Transition caller atomically out of waiting -> idle (protects against forced match while user chats with AI)
    const { data: transitioned } = await admin
      .from("anon_chat_sessions")
      .update({
        status: "idle",
        queued_at: null,
        last_heartbeat: new Date().toISOString(),
      })
      .eq("id", sessionId)
      .eq("status", "waiting")
      .select("id")
      .maybeSingle();

    if (!transitioned) {
      // Another concurrent request either matched a human or ended the wait!
      const recheck = await admin
        .from("anon_chat_sessions")
        .select("status, current_room_id")
        .eq("id", sessionId)
        .maybeSingle();
      if (recheck.data?.status === "matched" && recheck.data.current_room_id) {
        const humanMatch = await joinQueueAtomic(sessionId, preferredLanguage);
        return {
          activated: false,
          status: "matched_human",
          aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
          secondsRemaining: 0,
          humanMatch,
        };
      }
      return {
        activated: false,
        status: "waiting",
        aiFallbackAfterSec: AI_FALLBACK_AFTER_SEC,
        secondsRemaining: 1,
      };
    }

    const effectiveLang = (
      preferredLanguage !== "any" ? preferredLanguage : (session.preferred_language as ChatLanguage) || "en"
    ) as ChatLanguage;
    const aiRoomId = `ai-${crypto
      .createHmac("sha256", HYBRID_SECRET)
      .update(waitKey)
      .digest("hex")
      .slice(0, 24)}`;

    const ctrl = new AbortController();
    activeAiControllers.set(aiRoomId, ctrl);
    let replyRes;
    try {
      replyRes = await runMultiProviderChatReply({
        userMessage: "",
        preferredLanguage: effectiveLang,
        isGreeting: true,
        signal: ctrl.signal,
      });
    } catch (err) {
      activeAiControllers.delete(aiRoomId);
      // Put user cleanly back to waiting so they are not stranded!
      await admin
        .from("anon_chat_sessions")
        .update({
          status: "waiting",
          queued_at: session.queued_at,
          last_heartbeat: new Date().toISOString(),
        })
        .eq("id", sessionId)
        .eq("status", "idle");
      const status = (err as { status?: number })?.status === 429 ? 429 : 503;
      const wrapped = new Error(
        localizedAiError(effectiveLang, status === 429 ? "quota" : "unavailable")
      ) as Error & { status?: number };
      wrapped.status = status;
      throw wrapped;
    } finally {
      activeAiControllers.delete(aiRoomId);
    }

    const greeting: ChatMessagePayload = {
      id: `ai-greet-${aiRoomId}`,
      sender: "partner",
      content: replyRes.reply,
      createdAt: new Date().toISOString(),
      partnerType: "ai",
    };
    const partner = buildAiPartnerPayload(effectiveLang);
    const aiToken = signAiRoomToken({
      sid: sessionId,
      aiRoomId,
      lang: effectiveLang,
      startedAt: Date.now(),
    });
    activeAiByWaitKey.set(waitKey, {
      expiresAt: Date.now() + AI_ROOM_TTL_MS,
      aiToken,
      aiRoomId,
      greeting,
      partner,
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
      fallbackUsed: replyRes.fallbackUsed,
    };
  }

  // Fallback when Supabase is not configured (local preview)
  const effectiveLang = (preferredLanguage !== "any" ? preferredLanguage : "en") as ChatLanguage;
  const aiRoomId = `ai-${crypto.createHmac("sha256", HYBRID_SECRET).update(`${sessionId}:local`).digest("hex").slice(0, 24)}`;
  const replyRes = await runMultiProviderChatReply({
    userMessage: "",
    preferredLanguage: effectiveLang,
    isGreeting: true,
  });
  const greeting: ChatMessagePayload = {
    id: `ai-greet-${aiRoomId}`,
    sender: "partner",
    content: replyRes.reply,
    createdAt: new Date().toISOString(),
    partnerType: "ai",
  };
  const partner = buildAiPartnerPayload(effectiveLang);
  const aiToken = signAiRoomToken({
    sid: sessionId,
    aiRoomId,
    lang: effectiveLang,
    startedAt: Date.now(),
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
    fallbackUsed: replyRes.fallbackUsed,
  };
}

export interface AiMessageResult {
  ok: true;
  userMessage: ChatMessagePayload;
  aiMessage: ChatMessagePayload;
  provider: string;
  model: string;
  fallbackUsed: boolean;
}

export async function sendAiChatMessage(params: {
  sessionId: string;
  aiToken: string;
  content: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  clientMsgId?: string;
}): Promise<AiMessageResult> {
  sweepHybridCaches();
  const token = verifyAiRoomToken(params.aiToken, params.sessionId);
  if (!token) {
    const err = new Error("AI chat session expired or invalid.") as Error & { status?: number; roomEnded?: boolean };
    err.status = 401;
    err.roomEnded = true;
    throw err;
  }

  if (endedAiRooms.has(token.aiRoomId)) {
    const err = new Error(localizedAiError(token.lang, "ended")) as Error & { status?: number; roomEnded?: boolean };
    err.status = 410;
    err.roomEnded = true;
    throw err;
  }

  if (!allowAiMessage(params.sessionId)) {
    const err = new Error("You are sending messages too quickly. Please wait a moment.") as Error & { status?: number };
    err.status = 429;
    throw err;
  }

  const clean = sanitizeMessageText(params.content);
  const safety = checkChatMessageSafety(params.sessionId, clean);
  if (!safety.ok) {
    const err = new Error(safety.reason || "Message blocked by safety checks.") as Error & {
      status?: number;
      warning?: string;
    };
    err.status = 422;
    err.warning = err.message;
    throw err;
  }

  const msgId =
    params.clientMsgId && /^[0-9a-f-]{36}$/i.test(params.clientMsgId)
      ? params.clientMsgId
      : crypto.randomUUID();
  const cacheKey = `${token.aiRoomId}:${msgId}`;
  const cached = handledClientMsgCache.get(cacheKey);
  if (cached) return cached.response;

  // Verify server-side session is alive and NOT already in a real human room
  const caps = await checkSupabaseChatCapabilities(false);
  if (caps.supabaseSchemaReady && isSupabaseConfigured()) {
    const admin = (await getSupabaseAdmin())!;
    const { data: session } = await admin
      .from("anon_chat_sessions")
      .select("id, status, current_room_id")
      .eq("id", params.sessionId)
      .maybeSingle();

    if (!session || session.status === "ended") {
      const err = new Error(localizedAiError(token.lang, "ended")) as Error & { status?: number; roomEnded?: boolean };
      err.status = 410;
      err.roomEnded = true;
      throw err;
    }
    if (session.status === "matched" && session.current_room_id) {
      markAiRoomEnded(token.aiRoomId);
      const err = new Error("You are now connected to a human partner.") as Error & {
        status?: number;
        switchedToHuman?: boolean;
      };
      err.status = 409;
      err.switchedToHuman = true;
      throw err;
    }
    // Keep session heartbeat fresh so user stays eligible for background human checks
    void admin
      .from("anon_chat_sessions")
      .update({ last_heartbeat: new Date().toISOString() })
      .eq("id", params.sessionId);
  }

  const safeHistory = (params.history ?? [])
    .slice(-MAX_HISTORY_TURNS)
    .map((h) => ({
      role: h.role,
      content: sanitizeMessageText(h.content).slice(0, 700),
    }))
    .filter((h) => h.content.length > 0);

  const ctrl = new AbortController();
  activeAiControllers.set(token.aiRoomId, ctrl);
  let replyRes;
  try {
    replyRes = await runMultiProviderChatReply({
      userMessage: clean,
      history: safeHistory,
      preferredLanguage: token.lang,
      isGreeting: false,
      signal: ctrl.signal,
    });
  } catch (err) {
    if (endedAiRooms.has(token.aiRoomId) || ctrl.signal.aborted) {
      const e = new Error(localizedAiError(token.lang, "ended")) as Error & { status?: number; roomEnded?: boolean };
      e.status = 410;
      e.roomEnded = true;
      throw e;
    }
    const status = (err as { status?: number })?.status === 429 ? 429 : 503;
    const wrapped = new Error(
      localizedAiError(token.lang, status === 429 ? "quota" : "unavailable")
    ) as Error & { status?: number };
    wrapped.status = status;
    throw wrapped;
  } finally {
    if (activeAiControllers.get(token.aiRoomId) === ctrl) {
      activeAiControllers.delete(token.aiRoomId);
    }
  }

  // Discard late reply if user ended or switched away from AI while generating
  if (endedAiRooms.has(token.aiRoomId)) {
    const e = new Error(localizedAiError(token.lang, "ended")) as Error & { status?: number; roomEnded?: boolean };
    e.status = 410;
    e.roomEnded = true;
    throw e;
  }

  const now = new Date().toISOString();
  const result: AiMessageResult = {
    ok: true,
    userMessage: {
      id: msgId,
      sender: "self",
      content: clean,
      createdAt: now,
    },
    aiMessage: {
      id: `ai-reply-${crypto.createHash("sha256").update(cacheKey).digest("hex").slice(0, 20)}`,
      sender: "partner",
      content: replyRes.reply,
      createdAt: new Date().toISOString(),
      partnerType: "ai",
    },
    provider: replyRes.provider,
    model: replyRes.model,
    fallbackUsed: replyRes.fallbackUsed,
  };

  handledClientMsgCache.set(cacheKey, {
    expiresAt: Date.now() + 5 * 60_000,
    response: result,
  });
  return result;
}

// Read-only peek during AI Chat: never disturbs or locks a waiting human until the user confirms switching!
export async function checkHumanMatchAvailable(
  sessionId: string,
  preferredLanguage: ChatLanguage
): Promise<{
  available: boolean;
  waitingCount: number;
  preview?: { countryLabel: string; language: ChatLanguage };
}> {
  const caps = await checkSupabaseChatCapabilities(false);
  if (!caps.supabaseSchemaReady || !isSupabaseConfigured()) {
    return { available: false, waitingCount: 0 };
  }

  const admin = (await getSupabaseAdmin())!;
  const { data: self } = await admin
    .from("anon_chat_sessions")
    .select("id, client_hash, status")
    .eq("id", sessionId)
    .maybeSingle();

  if (!self || self.status === "ended" || self.status === "matched") {
    return { available: false, waitingCount: 0 };
  }

  const activeCutoff = new Date(Date.now() - HEARTBEAT_ACTIVE_MS).toISOString();
  const { data: candidates } = await admin
    .from("anon_chat_sessions")
    .select("client_hash, country_label, preferred_language, queued_at")
    .neq("id", sessionId)
    .eq("status", "waiting")
    .is("current_room_id", null)
    .gt("last_heartbeat", activeCutoff)
    .order("queued_at", { ascending: true })
    .limit(12);

  if (!candidates || candidates.length === 0) {
    return { available: false, waitingCount: 0 };
  }

  // Filter out self-device and compatible language
  const compatible = candidates.filter((c) => {
    if (c.client_hash === self.client_hash) return false;
    if (
      preferredLanguage !== "any" &&
      c.preferred_language !== "any" &&
      c.preferred_language !== preferredLanguage
    ) {
      return false;
    }
    return true;
  });

  if (compatible.length === 0) {
    return { available: false, waitingCount: candidates.length };
  }

  // Exclude mutually blocked hashes (strict hex validation before filter query)
  const hexHashRe = /^[a-f0-9]{16,64}$/i;
  const selfHash = String(self.client_hash || "");
  const candidateHashes = compatible
    .map((c) => String(c.client_hash || ""))
    .filter((h) => hexHashRe.test(h));

  const blockedSet = new Set<string>();
  if (hexHashRe.test(selfHash) && candidateHashes.length > 0) {
    const { data: blocks } = await admin
      .from("anon_chat_blocks")
      .select("blocker_hash, blocked_hash")
      .gt("expires_at", new Date().toISOString())
      .or(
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
      language: (pick.preferred_language as ChatLanguage) || "any",
    },
  };
}

export async function switchFromAiToHuman(params: {
  sessionId: string;
  aiToken?: string;
  preferredLanguage: ChatLanguage;
}) {
  if (params.aiToken) {
    const token = verifyAiRoomToken(params.aiToken, params.sessionId);
    if (token) {
      markAiRoomEnded(token.aiRoomId);
    }
  }
  return joinQueueAtomic(params.sessionId, params.preferredLanguage);
}

export function endAiChatSession(sessionId: string, aiToken?: string) {
  if (!aiToken) return { ok: true };
  const token = verifyAiRoomToken(aiToken, sessionId);
  if (token) {
    markAiRoomEnded(token.aiRoomId);
  }
  return { ok: true };
}
