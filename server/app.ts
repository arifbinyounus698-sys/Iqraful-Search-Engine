import express, { type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { createAnonChatRouter } from "./lib/anonChatRoutes.ts";
import {
  getAiProvidersHealth,
  isAnyAiProviderConfigured,
  runMultiProviderAiSearch,
  runMultiProviderDocumentSummary,
} from "./lib/aiRouter.ts";
import { logAiDiagnostic } from "./lib/aiDiagnostics.ts";
import {
  GEMINI_MODEL,
  getGeminiHealthStatus,
  handleGeminiError,
  isGeminiConfigured,
  isSafeHttpUrl,
} from "./lib/gemini.ts";
import {
  VisualSearchError,
  getVisionProvidersHealth,
  runMultiProviderVisualSearch,
} from "./lib/visualSearch.ts";
import { LIVE_MODEL, LIVE_VOICES, mintLiveVoiceToken } from "./lib/liveToken.ts";
import { fetchVerifiedPdfBuffer } from "./lib/pdfProxy.ts";
import {
  getProvidersStatus,
  getTrendingTopics,
  searchAcademic,
  searchBooksAndPdf,
  searchImages,
  searchMaps,
  searchNews,
  searchShopping,
  searchSuggestions,
  searchVideos,
  searchWeb,
} from "./lib/providers.ts";
import {
  addBookmark,
  addFeedback,
  addSavedSearch,
  addSearchHistory,
  claimInitialAdminPasscode,
  clearSearchHistory,
  createAdminSessionToken,
  deleteBookmark,
  deleteSavedSearch,
  getAdminOverview,
  getAdminSetupStatus,
  getUserDashboardData,
  isAdminTokenValid,
  isSupabaseConfigured,
  loginUser,
  recordTelemetry,
  registerUser,
  requestPasswordReset,
  resolveUserFromToken,
  revokeBearerToken,
  saveAiConversation,
  updateFeedbackStatus,
  updateUserPreferences,
  verifyAdminPasscode,
} from "./lib/store.ts";

export function createApp() {
  const app = express();
  app.set("trust proxy", 1);

  // Basic HTTP Security Headers (no X-Frame-Options so preview iframe works cleanly)
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "microphone=(self), camera=(self), geolocation=(self)");
    next();
  });

  // Never allow CDNs/proxies or search crawlers to cache or index dynamic/authenticated API responses
  app.use("/api", (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Vary", "Authorization");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    next();
  });

  app.use(express.json({ limit: "7mb" }));
  app.use((err: Error & { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (err && (err.type === "entity.parse.failed" || err.status === 400)) {
      return res.status(400).json({ error: "Invalid JSON request body." });
    }
    return next(err);
  });

  // Lightweight in-memory rate limiter for API routes
  const rateBuckets = new Map<string, { count: number; resetAt: number }>();
  function rateLimit(maxRequests: number, windowMs: number) {
    return (req: Request, res: Response, next: NextFunction) => {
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

  async function maybeLogSearch(req: Request, query: string, category: string, language: string, provider?: string) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return;
    try {
      const user = await resolveUserFromToken(authHeader);
      if (user && user.id !== "admin-console") {
        await addSearchHistory(user.id, { query, category, language, provider });
      }
    } catch {
      // Do not block public search on history logging
    }
  }

  // -------------------------------------------------------------------------
  // Health & Public Status
  // -------------------------------------------------------------------------
  app.get("/api/health", (_req, res) => {
    const geminiHealth = getGeminiHealthStatus();
    const aiHealth = getAiProvidersHealth();
    const geminiEntry = aiHealth.providers.find((p) => p.id === "gemini");
    const effectiveGeminiStatus = !isGeminiConfigured()
      ? "unconfigured"
      : geminiEntry?.status === "quota_exhausted" ||
          geminiEntry?.status === "rate_limited" ||
          geminiEntry?.status === "auth_error" ||
          geminiEntry?.status === "model_unavailable" ||
          geminiEntry?.status === "unavailable"
        ? geminiEntry.status
        : geminiEntry?.status === "network_error" || geminiEntry?.status === "timeout"
          ? "unavailable"
          : geminiEntry?.status === "healthy"
            ? "online"
            : geminiHealth.status;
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
      vision: getVisionProvidersHealth(),
      providers: getProvidersStatus(),
    });
  });

  // Honest AI provider readiness endpoint (never exposes secrets)
  app.get("/api/ai/status", (_req, res) => {
    res.json({
      ok: true,
      ...getAiProvidersHealth(),
    });
  });

  // Serverless-ready Gemini Live API status & single-use ephemeral token minting
  app.get("/api/live/status", (_req, res) => {
    const geminiHealth = getGeminiHealthStatus();
    res.json({
      ok: true,
      model: LIVE_MODEL,
      transport: "ephemeral_direct_websocket",
      serverlessCompatible: true,
      configured: isGeminiConfigured(),
      status: geminiHealth.status,
      voices: LIVE_VOICES,
    });
  });

  const liveTokenSchema = z.object({
    voiceName: z.string().max(40).optional(),
    language: z.enum(["en", "bn", "ar", "hi", "ur"]).default("en"),
  });

  app.post("/api/live/token", rateLimit(12, 60_000), async (req, res) => {
    const parsed = liveTokenSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid Live Voice configuration request." });
    }
    if (!isGeminiConfigured()) {
      return res.status(503).json({
        error: "Live Voice requires GEMINI_API_KEY configured on the server.",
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
        ok: true,
      });
      return res.json({
        ok: true,
        ...issued,
      });
    } catch (err) {
      const mapped = handleGeminiError(err, "live_token", Date.now() - start);
      return res.status(mapped.status).json({ error: mapped.message, classification: mapped.classification });
    }
  });

  // Serverless-ready Anonymous Global Chat endpoints (Supabase Realtime + Atomic RPC)
  app.use("/api/chat", rateLimit(180, 60_000), createAnonChatRouter());

  app.get("/api/trending", rateLimit(40, 60_000), async (_req, res) => {
    const start = Date.now();
    try {
      const data = await getTrendingTopics();
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/trending", provider: "Wikipedia+GDELT", durationMs: Date.now() - start, ok: true });
      res.removeHeader("Pragma");
      res.setHeader("Vary", "Accept-Encoding");
      res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=900");
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/trending", provider: "Wikipedia+GDELT", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Unable to fetch live trending topics right now.", trends: [], latestNews: [] });
    }
  });

  // -------------------------------------------------------------------------
  // Search Suggestions
  // -------------------------------------------------------------------------
  app.get("/api/search/suggest", rateLimit(120, 60_000), async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 120) : "";
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    if (q.trim().length < 2) return res.json({ suggestions: [] });
    const suggestions = await searchSuggestions(q, lang);
    res.removeHeader("Pragma");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("Cache-Control", "public, s-maxage=120, stale-while-revalidate=300");
    res.json({ suggestions });
  });

  // -------------------------------------------------------------------------
  // Web Search
  // -------------------------------------------------------------------------
  app.get("/api/search/web", rateLimit(60, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 300) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const domainFilter = typeof req.query.domain === "string" ? req.query.domain.slice(0, 100) : undefined;
    const rawDate = typeof req.query.date === "string" ? req.query.date : "";
    const dateFilter = ["day", "week", "month"].includes(rawDate) ? rawDate : undefined;

    try {
      const data = await searchWeb({ query: q, language: lang, page, domainFilter, dateFilter });
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/web", provider: data.providers.join(", ") || "OpenWeb", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "web", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/web", provider: "Web", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Web search providers are temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // Image Search
  // -------------------------------------------------------------------------
  app.get("/api/search/images", rateLimit(60, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchImages(q, page, lang);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/images", provider: data.providers.join(", ") || "Wikimedia", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "images", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/images", provider: "Images", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Image search providers are temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // Video Search
  // -------------------------------------------------------------------------
  app.get("/api/search/videos", rateLimit(60, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchVideos(q, page, lang);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/videos", provider: data.providers.join(", ") || "Internet Archive", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "videos", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/videos", provider: "Videos", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Video search providers are temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // News Search
  // -------------------------------------------------------------------------
  app.get("/api/search/news", rateLimit(60, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    const topic = typeof req.query.topic === "string" ? req.query.topic.slice(0, 40) : "world";
    const country = typeof req.query.country === "string" ? req.query.country.slice(0, 40) : undefined;
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchNews({ query: q, topic, country, language: lang });
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/news", provider: data.providers.join(", ") || "GDELT", durationMs: Date.now() - start, ok: true });
      if (q) void maybeLogSearch(req, q, "news", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/news", provider: "News", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "News providers are temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // Academic Search
  // -------------------------------------------------------------------------
  app.get("/api/search/academic", rateLimit(60, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 250) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchAcademic(q, page, lang);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/academic", provider: data.providers.join(", ") || "OpenAlex", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "academic", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/academic", provider: "Academic", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Academic search providers are temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // Books & PDF Search
  // -------------------------------------------------------------------------
  app.get("/api/search/books", rateLimit(60, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 250) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchBooksAndPdf(q, "books", page, lang);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/books", provider: data.providers.join(", ") || "Open Library", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "books", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/books", provider: "Books", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Books search providers are temporarily unavailable." });
    }
  });

  app.get("/api/search/pdf", rateLimit(60, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 250) : "";
    if (!q) return res.status(400).json({ error: "Search query is required." });
    const page = Math.max(1, Math.min(5, Number(req.query.page ?? 1) || 1));
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchBooksAndPdf(q, "pdf", page, lang);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/pdf", provider: data.providers.join(", ") || "arXiv", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "pdf", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/pdf", provider: "PDF", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "PDF search providers are temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // Maps Search
  // -------------------------------------------------------------------------
  app.get("/api/search/maps", rateLimit(40, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Location query is required." });
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchMaps(q, lang);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/maps", provider: "Nominatim", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "maps", lang, "OpenStreetMap Nominatim");
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/maps", provider: "Nominatim", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Map geocoding service is temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // Shopping Search
  // -------------------------------------------------------------------------
  app.get("/api/search/shopping", rateLimit(40, 60_000), async (req, res) => {
    const start = Date.now();
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (!q) return res.status(400).json({ error: "Product query is required." });
    const lang = typeof req.query.lang === "string" ? req.query.lang : "en";
    try {
      const data = await searchShopping(q, lang);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/shopping", provider: data.providers.join(", ") || "Shopping", durationMs: Date.now() - start, ok: true });
      void maybeLogSearch(req, q, "shopping", lang, data.providers[0]);
      res.json(data);
    } catch (err) {
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/search/shopping", provider: "Shopping", durationMs: Date.now() - start, ok: false, error: (err as Error).message });
      res.status(502).json({ error: "Shopping search is temporarily unavailable." });
    }
  });

  // -------------------------------------------------------------------------
  // AI Search & Visual Search (Server-Side Gemini Interactions API)
  // -------------------------------------------------------------------------
  const aiSearchSchema = z.object({
    query: z.string().min(1).max(2000),
    mode: z.enum(["overview", "deep", "summarize", "factcheck", "translate", "compare", "writing"]).default("overview"),
    language: z.enum(["en", "bn", "ar", "hi", "ur"]).default("en"),
    conversationId: z.string().optional(),
    targetUrl: z.string().optional(),
    history: z
      .array(
        z.object({
          role: z.enum(["user", "assistant"]),
          content: z.string().max(4000),
        })
      )
      .max(10)
      .optional(),
  });

  app.post("/api/ai/search", rateLimit(30, 60_000), async (req, res) => {
    const start = Date.now();
    const parsed = aiSearchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Invalid AI search request." });
    }
    if (!isAnyAiProviderConfigured()) {
      return res.status(503).json({
        error: "AI Search requires GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY configured on the server.",
      });
    }
    if (parsed.data.targetUrl && !isSafeHttpUrl(parsed.data.targetUrl)) {
      return res.status(400).json({ error: "Invalid target URL protocol." });
    }

    try {
      const result = await runMultiProviderAiSearch(parsed.data);
      recordTelemetry({
        timestamp: new Date().toISOString(),
        route: "/api/ai/search",
        provider: `${result.providerLabel} (${result.model})`,
        durationMs: Date.now() - start,
        ok: true,
      });

      let savedConversationId = parsed.data.conversationId;
      if (req.headers.authorization?.startsWith("Bearer ")) {
        const user = await resolveUserFromToken(req.headers.authorization);
        if (user && user.id !== "admin-console") {
          void addSearchHistory(user.id, {
            query: parsed.data.query.slice(0, 300),
            category: "ai",
            language: parsed.data.language,
            provider: `${result.providerLabel}:${result.model}`,
          }).catch(() => {});
          savedConversationId = await saveAiConversation(user.id, {
            conversationId: parsed.data.conversationId,
            title: parsed.data.query.slice(0, 120),
            mode: parsed.data.mode,
            language: parsed.data.language,
            userMessage: parsed.data.query,
            assistantMessage: result.answer,
            citations: result.citations,
            modelName: result.model,
          });
        }
      }

      res.json({ ...result, conversationId: savedConversationId });
    } catch (err) {
      const e = err as Error & { status?: number; attemptedProviders?: unknown };
      const status = typeof e.status === "number" ? e.status : 503;
      const message = e.message || "AI Search is temporarily unavailable. Please try again.";
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/ai/search", provider: "AI Router", durationMs: Date.now() - start, ok: false, error: message });
      res.status(status).json({ error: message, attemptedProviders: e.attemptedProviders });
    }
  });

  const visionSchema = z.object({
    imageBase64: z.string().min(20).max(5_000_000),
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    lensImageBase64: z.string().min(20).max(700_000).optional(),
    lensMimeType: z.enum(["image/jpeg", "image/png", "image/webp"]).optional(),
    prompt: z.string().max(600).optional(),
    language: z.enum(["en", "bn", "ar", "hi", "ur"]).default("en"),
  });

  app.post("/api/ai/vision", rateLimit(20, 60_000), async (req, res) => {
    const start = Date.now();
    const parsed = visionSchema.safeParse(req.body);
    if (!parsed.success) {
      const reqLang =
        typeof req.body?.language === "string" ? req.body.language : "en";
      const msgByLang: Record<string, string> = {
        bn: "অনুগ্রহ করে একটি বৈধ JPEG, PNG অথবা WebP ছবি (সর্বোচ্চ ৩.৫ MB) নির্বাচন করুন।",
        ar: "يرجى اختيار صورة صالحة بصيغة JPEG أو PNG أو WebP (بحد أقصى 3.5 ميجابايت).",
        hi: "कृपया एक मान्य JPEG, PNG या WebP छवि (अधिकतम 3.5 MB) चुनें।",
        ur: "براہ کرم ایک درست JPEG، PNG یا WebP تصویر (زیادہ سے زیادہ 3.5 MB) منتخب کریں۔",
      };
      return res.status(400).json({
        error:
          msgByLang[reqLang] ||
          "Please upload a valid PNG, JPEG, or WebP image (under 3.5 MB).",
        code: "invalid_image",
      });
    }
    try {
      const result = await runMultiProviderVisualSearch(parsed.data);
      const durationMs = Date.now() - start;
      const providerLabel = [
        result.lensProvider ? "SerpAPI Google Lens" : null,
        result.visionProvider === "gemini"
          ? "Gemini Vision"
          : result.visionProvider === "groq"
          ? "Groq Vision"
          : result.visionProvider === "openrouter"
          ? "OpenRouter Vision"
          : null,
      ]
        .filter(Boolean)
        .join(" + ") || "Visual Search";
      recordTelemetry({
        timestamp: new Date().toISOString(),
        route: "/api/ai/vision",
        provider: providerLabel,
        durationMs,
        ok: true,
      });
      res.json(result);
    } catch (err) {
      const durationMs = Date.now() - start;
      if (err instanceof VisualSearchError) {
        recordTelemetry({
          timestamp: new Date().toISOString(),
          route: "/api/ai/vision",
          provider: "Visual Search",
          durationMs,
          ok: false,
          error: err.code,
        });
        return res.status(err.status).json({
          error: err.message,
          code: err.code,
          attemptedProviders: err.attemptedProviders,
        });
      }
      const reqLang = parsed.data.language;
      const fallbackMsg: Record<string, string> = {
        bn: "দুঃখিত, এই মুহূর্তে ভিজ্যুয়াল সার্চ সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।",
        ar: "عذرًا، تعذر إتمام البحث المرئي حاليًا. يرجى المحاولة مرة أخرى.",
        hi: "क्षमा करें, अभी विज़ुअल सर्च पूरा नहीं हो सका। कृपया फिर से प्रयास करें।",
        ur: "معذرت، اس وقت ویژول سرچ مکمل نہیں ہو سکا۔ براہ کرم دوبارہ کوشش کریں۔",
      };
      recordTelemetry({
        timestamp: new Date().toISOString(),
        route: "/api/ai/vision",
        provider: "Visual Search",
        durationMs,
        ok: false,
        error: "visual_search_internal_error",
      });
      return res.status(502).json({
        error:
          fallbackMsg[reqLang] ||
          "Sorry, visual search could not be completed right now. Please try again.",
        code: "all_failed",
      });
    }
  });

  // -------------------------------------------------------------------------
  // In-Browser PDF Proxy & Document AI Summarization
  // -------------------------------------------------------------------------
  app.get("/api/pdf/proxy", rateLimit(30, 60_000), async (req, res) => {
    const start = Date.now();
    const rawUrl = typeof req.query.url === "string" ? req.query.url.trim() : "";
    if (!rawUrl || !isSafeHttpUrl(rawUrl) || rawUrl.length > 1500) {
      return res.status(400).json({ error: "Please provide a valid http or https PDF URL." });
    }
    try {
      const { buffer, resolvedUrl, filename } = await fetchVerifiedPdfBuffer(rawUrl);
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/pdf/proxy", provider: "PDF Proxy", durationMs: Date.now() - start, ok: true });
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=300");
      res.setHeader("X-Resolved-Pdf-Url", resolvedUrl);
      res.setHeader("Content-Length", String(buffer.length));
      return res.send(buffer);
    } catch (err) {
      const message = (err as Error).message || "Unable to load PDF document.";
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/pdf/proxy", provider: "PDF Proxy", durationMs: Date.now() - start, ok: false, error: message });
      const status = message.includes("not permitted") ? 403 : message.includes("exceeds") ? 413 : 422;
      return res.status(status).json({ error: message });
    }
  });

  const summarizeDocSchema = z.object({
    title: z.string().min(1).max(400),
    text: z.string().min(40).max(32_000),
    authors: z.array(z.string().max(150)).max(12).optional(),
    year: z.string().max(20).optional(),
    sourceUrl: z.string().max(1000).optional(),
    style: z.enum(["executive", "takeaways", "methods", "bullets", "simple"]).default("executive"),
    language: z.enum(["en", "bn", "ar", "hi", "ur"]).default("en"),
  });

  app.post("/api/ai/summarize-document", rateLimit(20, 60_000), async (req, res) => {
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
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/ai/summarize-document", provider: `${result.providerLabel} Summary`, durationMs: Date.now() - start, ok: true });
      return res.json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      const status = typeof e.status === "number" ? e.status : 503;
      const message = e.message || "Document summarization is temporarily unavailable.";
      recordTelemetry({ timestamp: new Date().toISOString(), route: "/api/ai/summarize-document", provider: "AI Summary Router", durationMs: Date.now() - start, ok: false, error: message });
      return res.status(status).json({ error: message });
    }
  });

  // -------------------------------------------------------------------------
  // Feedback
  // -------------------------------------------------------------------------
  const feedbackSchema = z.object({
    query: z.string().min(1).max(500),
    category: z.string().min(1).max(40),
    rating: z.enum(["helpful", "not_helpful"]),
    comment: z.string().max(1000).optional(),
  });

  app.post("/api/feedback", rateLimit(20, 60_000), async (req, res) => {
    const parsed = feedbackSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid feedback submission." });
    const user = await resolveUserFromToken(req.headers.authorization);
    const entry = await addFeedback({
      userId: user && user.id !== "admin-console" ? user.id : null,
      ...parsed.data,
    });
    res.status(201).json({ ok: true, entry });
  });

  // -------------------------------------------------------------------------
  // Authentication Routes
  // -------------------------------------------------------------------------
  const registerSchema = z.object({
    email: z.string().email().max(200),
    password: z.string().min(8).max(128),
    displayName: z.string().min(1).max(100),
  });

  app.post("/api/auth/register", rateLimit(15, 60_000), async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Please provide a valid name, email, and password (8+ characters)." });
    }
    try {
      const result = await registerUser(parsed.data);
      res.status(201).json({ ...result, storageMode: isSupabaseConfigured() ? "supabase" : "preview" });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  const loginSchema = z.object({
    email: z.string().email().max(200),
    password: z.string().min(1).max(128),
  });

  app.post("/api/auth/login", rateLimit(20, 60_000), async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Please enter a valid email and password." });
    }
    try {
      const result = await loginUser(parsed.data);
      res.json({ ...result, storageMode: isSupabaseConfigured() ? "supabase" : "preview" });
    } catch (err) {
      res.status(401).json({ error: (err as Error).message });
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    revokeBearerToken(req.headers.authorization);
    res.json({ ok: true });
  });

  app.post("/api/auth/forgot-password", rateLimit(10, 60_000), async (req, res) => {
    const parsed = z.object({ email: z.string().email().max(200) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Please enter a valid email address." });
    }
    try {
      const redirectBase = process.env.APP_URL?.trim();
      const result = await requestPasswordReset(parsed.data.email, redirectBase || undefined);
      if (!result.ok) {
        return res.status(503).json({ error: result.message });
      }
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ error: (err as Error).message || "Unable to send recovery email." });
    }
  });

  app.get("/api/auth/me", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user) return res.status(401).json({ error: "Not signed in." });
    res.json({ user, storageMode: isSupabaseConfigured() ? "supabase" : "preview" });
  });

  // -------------------------------------------------------------------------
  // Authenticated User Dashboard Routes
  // -------------------------------------------------------------------------
  app.get("/api/dashboard", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") {
      return res.status(401).json({ error: "Please sign in to access your dashboard." });
    }
    try {
      const data = await getUserDashboardData(user.id);
      res.json({ user, storageMode: isSupabaseConfigured() ? "supabase" : "preview", ...data });
    } catch (err) {
      res.status(500).json({ error: (err as Error).message });
    }
  });

  app.delete("/api/dashboard/history", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    await clearSearchHistory(user.id);
    res.json({ ok: true });
  });

  const savedSearchSchema = z.object({
    label: z.string().min(1).max(200),
    query: z.string().min(1).max(500),
    category: z.string().min(1).max(40),
  });

  app.post("/api/dashboard/saved", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Please sign in to save searches." });
    const parsed = savedSearchSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid saved search." });
    const item = await addSavedSearch(user.id, parsed.data);
    res.status(201).json({ item });
  });

  app.delete("/api/dashboard/saved/:id", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    await deleteSavedSearch(user.id, req.params.id);
    res.json({ ok: true });
  });

  const bookmarkSchema = z.object({
    title: z.string().min(1).max(300),
    url: z.string().url().max(1000),
    snippet: z.string().max(1000).optional(),
    category: z.string().max(40).optional(),
    sourceName: z.string().max(120).optional(),
  });

  app.post("/api/dashboard/bookmarks", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Please sign in to bookmark results." });
    const parsed = bookmarkSchema.safeParse(req.body);
    if (!parsed.success || !isSafeHttpUrl(parsed.data.url)) {
      return res.status(400).json({ error: "Invalid bookmark URL." });
    }
    const item = await addBookmark(user.id, parsed.data);
    res.status(201).json({ item });
  });

  app.delete("/api/dashboard/bookmarks/:id", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    await deleteBookmark(user.id, req.params.id);
    res.json({ ok: true });
  });

  const prefsSchema = z.object({
    displayName: z.string().min(1).max(100).optional(),
    theme: z.enum(["dark", "light"]).optional(),
    language: z.enum(["en", "bn", "ar", "hi", "ur"]).optional(),
    safeSearch: z.boolean().optional(),
    resultsPerPage: z.number().int().min(6).max(50).optional(),
    defaultAiMode: z.enum(["overview", "deep", "summarize", "factcheck", "translate", "compare", "writing"]).optional(),
  });

  app.put("/api/dashboard/preferences", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!user || user.id === "admin-console") return res.status(401).json({ error: "Unauthorized" });
    const parsed = prefsSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid preferences payload." });
    const { displayName, ...prefs } = parsed.data;
    await updateUserPreferences(user.id, prefs, displayName);
    res.json({ ok: true });
  });

  // -------------------------------------------------------------------------
  // Protected Admin Control Center Routes
  // -------------------------------------------------------------------------
  app.get("/api/admin/status", (_req, res) => {
    res.json(getAdminSetupStatus());
  });

  app.post("/api/admin/claim", rateLimit(10, 60_000), (req, res) => {
    const parsed = z.object({ passcode: z.string().min(8).max(128) }).safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: "Choose an admin passcode of at least 8 characters." });
    }
    const claimed = claimInitialAdminPasscode(parsed.data.passcode);
    if (!claimed) {
      return res.status(403).json({ error: "Admin passcode is already configured." });
    }
    res.json({ ok: true, token: createAdminSessionToken() });
  });

  app.post("/api/admin/login", rateLimit(10, 60_000), (req, res) => {
    const parsed = z.object({ passcode: z.string().min(1).max(128) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Enter the admin passcode." });
    if (!verifyAdminPasscode(parsed.data.passcode)) {
      return res.status(401).json({ error: "Incorrect admin passcode." });
    }
    res.json({ ok: true, token: createAdminSessionToken() });
  });

  app.get("/api/admin/overview", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    const adminTokenOk = isAdminTokenValid(req.headers.authorization);
    if (!adminTokenOk && user?.role !== "admin") {
      return res.status(403).json({ error: "Admin authorization required." });
    }
    const overview = await getAdminOverview();
    res.json({
      ...overview,
      providers: getProvidersStatus(),
      setup: getAdminSetupStatus(),
    });
  });

  app.patch("/api/admin/feedback/:id", async (req, res) => {
    const user = await resolveUserFromToken(req.headers.authorization);
    if (!isAdminTokenValid(req.headers.authorization) && user?.role !== "admin") {
      return res.status(403).json({ error: "Admin authorization required." });
    }
    const parsed = z.object({ status: z.enum(["open", "reviewed", "resolved"]) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "Invalid status." });
    await updateFeedbackStatus(req.params.id, parsed.data.status);
    res.json({ ok: true });
  });

  return app;
}

const app = createApp();
export default app;
