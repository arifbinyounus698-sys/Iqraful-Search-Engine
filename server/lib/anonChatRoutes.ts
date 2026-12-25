import express, { type Request, type Response, type Router } from "express";
import { z } from "zod";
import {
  blockPartnerAndEnd,
  broadcastTyping,
  cancelQueue,
  computeSenderTag,
  endActiveRoom,
  extractCountryFromReq,
  extractIpHash,
  getAnonChatStatus,
  getPublicChatConfig,
  initOrResumeSession,
  joinQueueAtomic,
  reportPartner,
  sendChatMessage,
  syncSessionState,
  verifySessionToken,
  type ChatLanguage,
} from "./anonChatService.ts";
import {
  activateAiPartner,
  checkHumanMatchAvailable,
  endAiChatSession,
  sendAiChatMessage,
  switchFromAiToHuman,
} from "./anonChatHybrid.ts";

// Lightweight per-IP rate limiter for session bootstrap (hashed IP only, never stored in DB)
const sessionBootBuckets = new Map<string, number[]>();
function allowSessionBootstrap(ipHash: string): boolean {
  const now = Date.now();
  const list = (sessionBootBuckets.get(ipHash) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= 40) return false;
  list.push(now);
  sessionBootBuckets.set(ipHash, list);
  return true;
}

function readToken(req: Request, bodyToken?: unknown): string | null {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith("Bearer ")) return auth.slice(7).trim();
  if (typeof bodyToken === "string" && bodyToken.length > 0) return bodyToken.trim();
  return null;
}

function parseBodySafe(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

const langSchema = z.enum(["any", "en", "bn", "ar", "hi", "ur"]).default("any");

export function createAnonChatRouter(): Router {
  const router = express.Router();

  // Accept text/plain for navigator.sendBeacon teardown calls
  router.use("/leave", express.text({ type: "text/plain", limit: "4kb" }));

  // Public client config (ONLY public anon key + URL; NEVER service role key!)
  router.get("/config", async (_req: Request, res: Response) => {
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
        missingMigration: "002_anonymous_chat.sql",
      });
    }
  });

  // Live diagnostics & real online counts
  router.get("/status", async (req: Request, res: Response) => {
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
        supabaseChatReady: false,
      });
    }
  });

  // Create or resume anonymous session (NO account, email, phone, or profile required)
  const sessionSchema = z.object({
    sessionToken: z.string().optional(),
    deviceKey: z.string().min(8).max(120).optional(),
    preferredLanguage: langSchema,
  });

  router.post("/session", async (req: Request, res: Response) => {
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
        sessionToken: token ?? undefined,
        deviceKey: parsed.data.deviceKey,
        preferredLanguage: parsed.data.preferredLanguage as ChatLanguage,
        country,
      });
      const senderTag = data.channelName ? computeSenderTag(data.channelName, data.sessionId) : "";
      const { sessionId: _omit, ...clientSafe } = data;
      return res.json({ ...clientSafe, senderTag });
    } catch (err) {
      return res.status(500).json({ error: (err as Error).message || "Unable to start chat session." });
    }
  });

  // Authoritative session sync (reconnect recovery + waiting fallback)
  router.get("/sync", async (req: Request, res: Response) => {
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

  // Lightweight heartbeat + live stats
  router.post("/heartbeat", async (req: Request, res: Response) => {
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

  // Atomic queue join / global matchmaking
  const queueSchema = z.object({
    preferredLanguage: langSchema,
  });

  router.post("/queue/join", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = queueSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid language preference." });
    try {
      const data = await joinQueueAtomic(sid, parsed.data.preferredLanguage as ChatLanguage);
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      return res.json({ ...data, senderTag });
    } catch (err) {
      const msg = (err as Error).message || "";
      if (msg.startsWith("RATE_LIMIT:")) return res.status(429).json({ error: msg.slice(11) });
      if (msg.startsWith("SESSION_EXPIRED:")) return res.status(401).json({ error: msg.slice(16) });
      return res.status(500).json({ error: "Matchmaking is temporarily unavailable." });
    }
  });

  router.post("/queue/cancel", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    try {
      const data = await cancelQueue(sid);
      return res.json(data);
    } catch {
      return res.status(500).json({ error: "Could not cancel queue." });
    }
  });

  // Verified server-moderated message relay
  const messageSchema = z.object({
    content: z.string().min(1).max(1200),
    clientMsgId: z.string().max(80).optional(),
  });

  router.post("/message", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = messageSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Please enter a valid message (1–1000 characters)." });
    try {
      const result = await sendChatMessage({
        sessionId: sid,
        content: parsed.data.content,
        clientMsgId: parsed.data.clientMsgId,
      });
      return res.json(result);
    } catch (err) {
      const msg = (err as Error).message || "";
      if (msg.startsWith("WARNING:")) return res.status(422).json({ warning: msg.slice(8), error: msg.slice(8) });
      if (msg.startsWith("NOT_MATCHED:")) return res.status(409).json({ error: msg.slice(12) });
      if (msg.startsWith("ROOM_ENDED:")) return res.status(410).json({ error: msg.slice(11), roomEnded: true });
      return res.status(500).json({ error: "Unable to send message right now." });
    }
  });

  // Typing indicator broadcast
  router.post("/typing", async (req: Request, res: Response) => {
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

  // End chat & purge messages immediately
  router.post("/end", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    try {
      await endActiveRoom(sid, "ended");
      return res.json({ ok: true, reason: "ended" });
    } catch {
      return res.status(500).json({ error: "Unable to end chat." });
    }
  });

  // End current chat and immediately enter matchmaking for Next Partner
  router.post("/next", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const parsed = queueSchema.safeParse(req.body ?? {});
    const lang = (parsed.success ? parsed.data.preferredLanguage : "any") as ChatLanguage;
    try {
      await endActiveRoom(sid, "next");
      const data = await joinQueueAtomic(sid, lang);
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      return res.json({ ...data, senderTag });
    } catch (err) {
      const msg = (err as Error).message || "";
      if (msg.startsWith("RATE_LIMIT:")) return res.status(429).json({ error: msg.slice(11) });
      return res.status(500).json({ error: "Unable to search for a new partner." });
    }
  });

  // Block partner (24h hashed mutual block) & end room
  router.post("/block", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    try {
      const result = await blockPartnerAndEnd(sid);
      return res.json(result);
    } catch {
      return res.status(500).json({ error: "Unable to block user." });
    }
  });

  // Report partner anonymously
  const reportSchema = z.object({
    reason: z.enum(["spam", "harassment", "inappropriate", "scam", "other"]),
    details: z.string().max(500).optional(),
    alsoBlock: z.boolean().default(true),
  });

  router.post("/report", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const parsed = reportSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: "Invalid report submission." });
    try {
      const result = await reportPartner({
        sessionId: sid,
        reason: parsed.data.reason,
        details: parsed.data.details ?? "",
        alsoBlock: parsed.data.alsoBlock,
      });
      return res.json(result);
    } catch {
      return res.status(500).json({ error: "Unable to submit report." });
    }
  });

  // Immediate teardown on Leave or browser tab close (supports sendBeacon)
  router.post("/leave", async (req: Request, res: Response) => {
    const body = parseBodySafe(req.body);
    const sid = verifySessionToken(readToken(req, body.sessionToken));
    if (!sid) return res.status(200).json({ ok: true });
    try {
      await endActiveRoom(sid, "left");
    } catch {
      // Best-effort cleanup
    }
    return res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Human + AI Hybrid Random Chat Routes (Server-Authoritative, Zero DB Change)
  // -------------------------------------------------------------------------
  router.post("/ai/activate", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = queueSchema.safeParse(req.body ?? {});
    const lang = (parsed.success ? parsed.data.preferredLanguage : "any") as ChatLanguage;
    try {
      const result = await activateAiPartner(sid, lang);
      if (result.status === "matched_human" && result.humanMatch) {
        const senderTag = result.humanMatch.channelName
          ? computeSenderTag(result.humanMatch.channelName, sid)
          : "";
        return res.json({
          ...result,
          humanMatch: { ...result.humanMatch, senderTag },
        });
      }
      return res.json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      return res.status(e.status || 503).json({
        error: e.message || "AI chat partner is temporarily unavailable.",
      });
    }
  });

  const aiHistoryItemSchema = z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string().min(1).max(1000),
  });
  const aiMessageSchema = z.object({
    aiToken: z.string().min(20).max(1500),
    content: z.string().min(1).max(1200),
    clientMsgId: z.string().max(80).optional(),
    history: z.array(aiHistoryItemSchema).max(20).optional(),
  });

  router.post("/ai/message", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = aiMessageSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "Please enter a valid message (1–1000 characters)." });
    }
    try {
      const result = await sendAiChatMessage({
        sessionId: sid,
        aiToken: parsed.data.aiToken,
        content: parsed.data.content,
        history: parsed.data.history,
        clientMsgId: parsed.data.clientMsgId,
      });
      return res.json(result);
    } catch (err) {
      const e = err as Error & {
        status?: number;
        warning?: string;
        roomEnded?: boolean;
        switchedToHuman?: boolean;
      };
      return res.status(e.status || 503).json({
        error: e.message || "Unable to get a reply from AI Chat Partner.",
        warning: e.warning,
        roomEnded: e.roomEnded,
        switchedToHuman: e.switchedToHuman,
      });
    }
  });

  router.post("/ai/check-human", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const parsed = queueSchema.safeParse(req.body ?? {});
    const lang = (parsed.success ? parsed.data.preferredLanguage : "any") as ChatLanguage;
    try {
      const result = await checkHumanMatchAvailable(sid, lang);
      return res.json(result);
    } catch {
      return res.json({ available: false, waitingCount: 0 });
    }
  });

  const aiSwitchSchema = z.object({
    aiToken: z.string().max(1500).optional(),
    preferredLanguage: langSchema,
  });

  router.post("/ai/switch-human", async (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Chat session not initialized." });
    const parsed = aiSwitchSchema.safeParse(req.body ?? {});
    const lang = (parsed.success ? parsed.data.preferredLanguage : "any") as ChatLanguage;
    try {
      const data = await switchFromAiToHuman({
        sessionId: sid,
        aiToken: parsed.success ? parsed.data.aiToken : undefined,
        preferredLanguage: lang,
      });
      const senderTag = data.channelName ? computeSenderTag(data.channelName, sid) : "";
      return res.json({ ...data, senderTag });
    } catch (err) {
      const msg = (err as Error).message || "";
      if (msg.startsWith("RATE_LIMIT:")) return res.status(429).json({ error: msg.slice(11) });
      return res.status(500).json({ error: "Unable to switch to human chat right now." });
    }
  });

  router.post("/ai/end", (req: Request, res: Response) => {
    const sid = verifySessionToken(readToken(req));
    if (!sid) return res.status(401).json({ error: "Unauthorized" });
    const aiToken = typeof req.body?.aiToken === "string" ? req.body.aiToken : undefined;
    return res.json(endAiChatSession(sid, aiToken));
  });

  return router;
}
