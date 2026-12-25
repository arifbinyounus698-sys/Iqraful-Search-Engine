import {
  classifyAiError,
  getRecentAiDiagnostics,
  logAiDiagnostic,
  parseRetryAfterMs,
  type AiErrorClassification,
  type ClassifiedAiError,
} from "./aiDiagnostics.ts";
import {
  GEMINI_MODEL,
  buildSystemInstruction,
  isGeminiConfigured,
  isSafeHttpUrl,
  runAiSearch,
  runDocumentSummary,
  runGeminiChatReply,
  type AiMode,
  type Citation,
  type DocumentSummaryStyle,
} from "./gemini.ts";
import {
  buildLanguagePolicyInstruction,
  buildMultilingualSearchPlan,
  normalizeQueryUnicode,
  resolveResponseLanguage,
  type SupportedLanguage,
} from "./language.ts";

export type AiProviderId = "gemini" | "groq" | "openrouter";

export type ProviderHealthState =
  | "unconfigured"
  | "unknown"
  | "healthy"
  | "rate_limited"
  | "quota_exhausted"
  | "auth_error"
  | "model_unavailable"
  | "network_error"
  | "timeout"
  | "unavailable";

interface ProviderRuntime {
  configured: () => boolean;
  state: ProviderHealthState;
  lastClassification: AiErrorClassification | null;
  consecutiveFailures: number;
  cooldownUntil: number;
  lastCheckedAt: string | null;
  lastSuccessAt: string | null;
  lastLatencyMs: number | null;
  lastError: string | null;
  activeModel: string | null;
}

const DEFAULT_ORDER: AiProviderId[] = ["gemini", "groq", "openrouter"];
const GLOBAL_AI_BUDGET_MS = 24_000; // Leaves 6s safety buffer before Vercel's 30s maxDuration
const PROVIDER_TIMEOUT_MS: Record<AiProviderId, number> = {
  gemini: 11_000,
  groq: 8_500,
  openrouter: 9_500,
};

const LANG_NAMES: Record<string, string> = {
  en: "English",
  bn: "Bengali (বাংলা)",
  ar: "Arabic (العربية)",
  hi: "Hindi (हिन्दी)",
  ur: "Urdu (اردو)",
};

const PROVIDER_LABELS: Record<AiProviderId, string> = {
  gemini: "Gemini",
  groq: "Groq",
  openrouter: "OpenRouter",
};

const runtimeState: Record<AiProviderId, ProviderRuntime> = {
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
    activeModel: GEMINI_MODEL,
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
    activeModel: null,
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
    activeModel: null,
  },
};

// Dynamic model list caches (30-minute TTL with in-flight deduplication)
const MODEL_CACHE_TTL_MS = 30 * 60_000;
let groqModelsCache: { expiresAt: number; models: string[] } | null = null;
let groqModelsInFlight: Promise<string[]> | null = null;
let openRouterFreeCache: { expiresAt: number; models: string[] } | null = null;
let openRouterModelsInFlight: Promise<string[]> | null = null;

// Preferred Groq production text model ranking (verified against live /models endpoint)
const GROQ_PREFERRED_MODELS = [
  "openai/gpt-oss-120b",
  "llama-3.3-70b-versatile",
  "qwen/qwen3-32b",
  "qwen/qwen3.8-27b",
  "openai/gpt-oss-20b",
  "llama-3.1-8b-instant",
];

// Preferred OpenRouter free model ranking (verified against live openrouter.ai/api/v1/models)
const OPENROUTER_PREFERRED_FREE = [
  "openrouter/free",
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "google/gemma-4-26b-a4b-it:free",
  "z-ai/glm-5.3:free",
];

function domainOf(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function getAiProviderOrder(): AiProviderId[] {
  const raw = process.env.AI_PROVIDER_ORDER?.trim();
  if (!raw) return [...DEFAULT_ORDER];
  const parsed = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s): s is AiProviderId => s === "gemini" || s === "groq" || s === "openrouter");
  if (parsed.length === 0) return [...DEFAULT_ORDER];
  // Deduplicate while preserving order; append any missing known provider only if explicitly omitted? Keep explicit order first, append remaining only if not excluded.
  const unique = Array.from(new Set(parsed));
  for (const id of DEFAULT_ORDER) {
    if (!unique.includes(id)) unique.push(id);
  }
  return unique;
}

function isCircuitOpen(id: AiProviderId): boolean {
  const st = runtimeState[id];
  return st.cooldownUntil > Date.now();
}

function markSuccess(id: AiProviderId, model: string, latencyMs: number) {
  const st = runtimeState[id];
  const nowIso = new Date().toISOString();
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

function markFailure(id: AiProviderId, classified: ClassifiedAiError, countFailure = true) {
  // NEVER increment failures, overwrite real state, or extend cooldown on a local cooldown skip!
  if (classified.isCooldownSkip) {
    return;
  }

  const st = runtimeState[id];
  st.lastCheckedAt = new Date().toISOString();
  st.lastClassification = classified.classification;
  if (countFailure) {
    st.consecutiveFailures += 1;
  }
  st.lastError = classified.summary;

  if (classified.classification === "auth_error") {
    st.state = "auth_error";
    st.cooldownUntil = Date.now() + 90_000;
  } else if (classified.classification === "model_unavailable") {
    st.state = "model_unavailable";
    st.cooldownUntil = Date.now() + 60_000;
  } else if (classified.classification === "insufficient_quota") {
    st.state = "quota_exhausted";
    st.cooldownUntil = Date.now() + (classified.retryAfterMs ?? 2 * 60_000);
  } else if (classified.classification === "rate_limit") {
    st.state = "rate_limited";
    st.cooldownUntil = Date.now() + (classified.retryAfterMs ?? 30_000);
  } else if (classified.classification === "timeout") {
    st.state = "timeout";
    st.cooldownUntil = Date.now() + 15_000;
  } else if (classified.classification === "network_error") {
    st.state = "network_error";
    if (st.consecutiveFailures >= 2) {
      st.cooldownUntil = Date.now() + 20_000;
    }
  } else {
    st.state = "unavailable";
    if (st.consecutiveFailures >= 2) {
      st.cooldownUntil = Date.now() + 30_000;
    }
  }
}

export function getAiProvidersHealth() {
  const order = getAiProviderOrder();
  const now = Date.now();
  const providers = order.map((id) => {
    const st = runtimeState[id];
    const configured = st.configured();
    const circuitOpen = configured && st.cooldownUntil > now;
    const circuitState = !configured
      ? "disabled"
      : circuitOpen
        ? "open"
        : st.consecutiveFailures > 0
          ? "half_open"
          : "closed";
    // Auto-clear stale transient states once cooldown has elapsed
    let status: ProviderHealthState = !configured ? "unconfigured" : st.state;
    if (configured && !circuitOpen && (st.state === "rate_limited" || st.state === "timeout")) {
      status = "unknown";
    }
    const retryAfterSec = circuitOpen ? Math.max(1, Math.ceil((st.cooldownUntil - now) / 1000)) : 0;

    return {
      id,
      label: PROVIDER_LABELS[id],
      envVar:
        id === "gemini"
          ? "GEMINI_API_KEY"
          : id === "groq"
            ? "GROQ_API_KEY"
            : "OPENROUTER_API_KEY",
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
      lastError: configured ? st.lastError : null,
    };
  });

  const anyConfigured = providers.some((p) => p.configured);
  const anyVerifiedHealthy = providers.some((p) => p.status === "healthy");
  const allConfiguredBlocked =
    anyConfigured &&
    providers
      .filter((p) => p.configured)
      .every((p) => p.status === "quota_exhausted" || p.status === "auth_error" || p.status === "rate_limited" || p.status === "model_unavailable");

  return {
    providerOrder: order,
    anyConfigured,
    anyVerifiedHealthy,
    allConfiguredBlocked,
    retrievalSupport: {
      tavilyConfigured: Boolean(process.env.TAVILY_API_KEY?.trim()),
      serpapiConfigured: Boolean(getSerpApiKey()),
      openWebRetrievalActive: true,
    },
    providers,
    recentDiagnostics: getRecentAiDiagnostics(),
  };
}

export function isAnyAiProviderConfigured(): boolean {
  return (
    runtimeState.gemini.configured() ||
    runtimeState.groq.configured() ||
    runtimeState.openrouter.configured()
  );
}

// ---------------------------------------------------------------------------
// Fast Evidence Retrieval (Tavily -> Open Wikipedia/DDG) for non-Gemini LLMs
// Never substitutes for an LLM; only supplies real numbered web evidence.
// ---------------------------------------------------------------------------
function getSerpApiKey(): string | undefined {
  return process.env.SERPAPI_KEY?.trim() || process.env.SERPAPI_API_KEY?.trim() || undefined;
}

interface EvidenceItem {
  title: string;
  url: string;
  domain: string;
  snippet: string;
}

async function fetchJsonWithAbort<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ data: T; headers: Headers }> {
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
        // Ignore body read error
      }
      const err = new Error(`HTTP ${res.status}: ${bodyText}`) as Error & {
        status?: number;
        retryAfterMs?: number;
      };
      err.status = res.status;
      err.retryAfterMs = retryAfterMs;
      throw err;
    }
    const data = (await res.json()) as T;
    return { data, headers: res.headers };
  } finally {
    clearTimeout(timer);
  }
}

async function retrieveWebEvidence(query: string, language: string, maxMs = 3500): Promise<{
  items: EvidenceItem[];
  sourceLabel: string;
}> {
  const plan = buildMultilingualSearchPlan(query, (["en", "bn", "ar", "hi", "ur"].includes(language) ? language : "en") as SupportedLanguage);
  const trimmed = plan.originalQuery.slice(0, 260);
  if (!trimmed) return { items: [], sourceLabel: "none" };

  // 1. Tavily Retrieval (if configured) — preserve original query first
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (tavilyKey) {
    try {
      const { data } = await fetchJsonWithAbort<{
        results?: Array<{ title?: string; url?: string; content?: string }>;
      }>(
        "https://api.tavily.com/search",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            api_key: tavilyKey,
            query: trimmed,
            max_results: 6,
            include_answer: false,
          }),
        },
        maxMs
      );
      const items: EvidenceItem[] = [];
      for (const r of data.results ?? []) {
        if (r.title && r.url && isSafeHttpUrl(r.url)) {
          items.push({
            title: r.title.trim(),
            url: r.url.trim(),
            domain: domainOf(r.url),
            snippet: (r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 420),
          });
        }
      }
      if (items.length > 0) {
        return { items, sourceLabel: "Tavily Web Retrieval" };
      }
    } catch {
      // Fall through to SerpApi / free open retrieval
    }
  }

  // 2. SerpApi Google Organic Retrieval (if configured)
  const serpKey = getSerpApiKey();
  if (serpKey) {
    try {
      const hl = ["en", "bn", "ar", "hi", "ur"].includes(plan.detectedLanguage) ? plan.detectedLanguage : "en";
      const { data } = await fetchJsonWithAbort<{
        organic_results?: Array<{ title?: string; link?: string; snippet?: string }>;
      }>(
        `https://serpapi.com/search.json?engine=google&q=${encodeURIComponent(trimmed)}&hl=${hl}&num=6&api_key=${encodeURIComponent(serpKey)}`,
        { headers: { Accept: "application/json" } },
        maxMs
      );
      const items: EvidenceItem[] = [];
      for (const r of data.organic_results ?? []) {
        if (r.title && r.link && isSafeHttpUrl(r.link)) {
          items.push({
            title: r.title.trim(),
            url: r.link.trim(),
            domain: domainOf(r.link),
            snippet: (r.snippet ?? "").replace(/\s+/g, " ").trim().slice(0, 420),
          });
        }
      }
      if (items.length > 0) {
        return { items, sourceLabel: "SerpApi Web Retrieval" };
      }
    } catch {
      // Fall through to free open retrieval
    }
  }

  // 3. Free Open Web Retrieval (Native-language Wikipedia first + supplementary English sources when helpful)
  const wikiLang = plan.detectedLanguage;
  const nativeSearchTerm = plan.nativeKeywords || trimmed;
  const items: EvidenceItem[] = [];
  const seen = new Set<string>();
  const wikiTasks: Array<Promise<void>> = [];

  const pushWikiItems = (
    targetLang: string,
    data: { query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> } },
    limit: number
  ) => {
    for (const s of (data.query?.search ?? []).slice(0, limit)) {
      if (!s.title || !s.pageid) continue;
      const url = `https://${targetLang}.wikipedia.org/?curid=${s.pageid}`;
      if (seen.has(url)) continue;
      seen.add(url);
      items.push({
        title: s.title,
        url,
        domain: `${targetLang}.wikipedia.org`,
        snippet: (s.snippet ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 350),
      });
    }
  };

  // Always query native-language Wikipedia using the original query / native keywords
  wikiTasks.push(
    fetchJsonWithAbort<{
      query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> };
    }>(
      `https://${wikiLang}.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=4&srsearch=${encodeURIComponent(nativeSearchTerm)}`,
      { headers: { "User-Agent": "IqrafulGlobalSearch/1.0" } },
      Math.min(maxMs, 2800)
    )
      .then(({ data }) => pushWikiItems(wikiLang, data, 4))
      .catch(() => {})
  );

  // For Bengali queries with a genuine supplementary English concept query, fetch global English evidence in parallel
  if (plan.detectedLanguage === "bn" && plan.supplementaryEnQuery) {
    wikiTasks.push(
      fetchJsonWithAbort<{
        query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> };
      }>(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&utf8=1&srlimit=3&srsearch=${encodeURIComponent(plan.supplementaryEnQuery)}`,
        { headers: { "User-Agent": "IqrafulGlobalSearch/1.0" } },
        Math.min(maxMs, 2800)
      )
        .then(({ data }) => pushWikiItems("en", data, 3))
        .catch(() => {})
    );
  }

  const ddgQuery = plan.supplementaryEnQuery || trimmed;
  wikiTasks.push(
    fetchJsonWithAbort<{
      AbstractText?: string;
      AbstractURL?: string;
      Heading?: string;
      RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
    }>(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(ddgQuery)}&format=json&no_html=1&skip_disambig=1`,
      { headers: { "User-Agent": "IqrafulGlobalSearch/1.0" } },
      Math.min(maxMs, 2800)
    )
      .then(({ data }) => {
        if (data.AbstractText && data.AbstractURL && isSafeHttpUrl(data.AbstractURL) && !seen.has(data.AbstractURL)) {
          seen.add(data.AbstractURL);
          items.push({
            title: data.Heading || trimmed,
            url: data.AbstractURL,
            domain: domainOf(data.AbstractURL),
            snippet: data.AbstractText.slice(0, 400),
          });
        }
        for (const t of (data.RelatedTopics ?? []).slice(0, 3)) {
          if (t.Text && t.FirstURL && isSafeHttpUrl(t.FirstURL) && !seen.has(t.FirstURL)) {
            seen.add(t.FirstURL);
            items.push({
              title: t.Text.split(" - ")[0]?.slice(0, 90) || trimmed,
              url: t.FirstURL,
              domain: domainOf(t.FirstURL),
              snippet: t.Text.slice(0, 300),
            });
          }
        }
      })
      .catch(() => {})
  );

  await Promise.all(wikiTasks);

  return {
    items: items.slice(0, 7),
    sourceLabel:
      items.length > 0
        ? plan.detectedLanguage === "bn"
          ? "Bengali + Global Wikipedia Retrieval"
          : "Wikipedia + DuckDuckGo Retrieval"
        : "none",
  };
}

// ---------------------------------------------------------------------------
// Dynamic Model Resolution for Groq & OpenRouter
// ---------------------------------------------------------------------------
function pickGroqModel(models: string[], override?: string): string {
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

async function resolveGroqModel(apiKey: string): Promise<string> {
  const override = process.env.GROQ_MODEL?.trim();
  if (groqModelsCache && groqModelsCache.expiresAt > Date.now() && groqModelsCache.models.length > 0) {
    return pickGroqModel(groqModelsCache.models, override);
  }

  try {
    if (!groqModelsInFlight) {
      groqModelsInFlight = (async () => {
        const { data } = await fetchJsonWithAbort<{
          data?: Array<{ id?: string; active?: boolean }>;
        }>(
          "https://api.groq.com/openai/v1/models",
          {
            headers: {
              Authorization: `Bearer ${apiKey}`,
              Accept: "application/json",
            },
          },
          3500
        );
        const excludePattern = /whisper|guard|orpheus|tts|embed|playai|distil/i;
        const chatModels = (data.data ?? [])
          .filter((m) => m.id && m.active !== false && !excludePattern.test(m.id))
          .map((m) => m.id!);
        if (chatModels.length > 0) {
          groqModelsCache = { expiresAt: Date.now() + MODEL_CACHE_TTL_MS, models: chatModels };
        }
        return chatModels;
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
      note: classified.summary,
    });
    // Re-throw auth errors immediately so we do not waste a second call on a bad key
    if (classified.classification === "auth_error") throw err;
  }

  return override || GROQ_PREFERRED_MODELS[0];
}

async function resolveOpenRouterFreeModels(): Promise<string[]> {
  const override = process.env.OPENROUTER_MODEL?.trim();
  if (openRouterFreeCache && openRouterFreeCache.expiresAt > Date.now()) {
    return override
      ? [override, ...openRouterFreeCache.models.filter((m) => m !== override)]
      : openRouterFreeCache.models;
  }

  try {
    if (!openRouterModelsInFlight) {
      openRouterModelsInFlight = (async () => {
        const { data } = await fetchJsonWithAbort<{
          data?: Array<{ id?: string; pricing?: { prompt?: string | number; completion?: string | number } }>;
        }>(
          "https://openrouter.ai/api/v1/models",
          { headers: { Accept: "application/json" } },
          3500
        );
        const excludePattern = /lyria|image|audio|whisper|embed|tts|rerank|toolcall/i;
        const freeIds = (data.data ?? [])
          .filter((m) => {
            if (!m.id || excludePattern.test(m.id)) return false;
            if (m.id === "openrouter/free") return true;
            if (m.id.endsWith(":free")) return true;
            const p = Number(m.pricing?.prompt ?? 1);
            const c = Number(m.pricing?.completion ?? 1);
            return p === 0 && c === 0;
          })
          .map((m) => m.id!);

        if (freeIds.length > 0) {
          const ordered: string[] = [];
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
      return override
        ? [override, ...discovered.filter((m) => m !== override)]
        : discovered;
    }
  } catch {
    // Use verified auto-router fallback
  }

  return override ? [override, "openrouter/free"] : ["openrouter/free"];
}

// ---------------------------------------------------------------------------
// OpenAI-Compatible Chat Completions Caller (Groq & OpenRouter)
// ---------------------------------------------------------------------------
interface ChatCompletionResponse {
  model?: string;
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

function buildOpenAiMessages(params: {
  systemInstruction: string;
  userPrompt: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  evidence: EvidenceItem[];
  responseLanguage?: SupportedLanguage;
}) {
  const evidenceBlock =
    params.evidence.length > 0
      ? `\n\nRetrieved web evidence (cite using [1], [2], etc. ONLY when supported; never invent URLs or facts not in these sources. Even if some sources are in English, write your final answer strictly in the required response language):\n${params.evidence
          .map((e, i) => `[${i + 1}] ${e.title} (${e.domain}) — ${e.snippet}`)
          .join("\n")}`
      : "\n\nNote: Live web search grounding was unavailable for this fallback turn. Be transparent if a question depends on breaking real-time events or prices.";

  const msgs: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: `${params.systemInstruction}${evidenceBlock}` },
  ];

  for (const h of (params.history ?? []).slice(-8)) {
    msgs.push({ role: h.role, content: h.content.normalize("NFC").slice(0, 3500) });
  }

  // Reinforce native script response right before the user turn for Groq/OpenRouter models
  const langReminder =
    params.responseLanguage === "bn"
      ? "\n\n[নির্দেশনা: উত্তরটি অবশ্যই স্বাভাবিক ও শুদ্ধ বাংলাদেশি বাংলায় (বাংলা ইউনিকোডে) লিখুন। বাংলা শব্দ ইংরেজি অক্ষরে (transliterate) লিখবেন না।]"
      : params.responseLanguage === "ar"
        ? "\n\n[Respond strictly in natural Arabic script.]"
        : params.responseLanguage === "hi"
          ? "\n\n[Respond strictly in natural Hindi (Devanagari script).]"
          : params.responseLanguage === "ur"
            ? "\n\n[Respond strictly in natural Urdu script.]"
            : "";

  msgs.push({ role: "user", content: `${params.userPrompt}${langReminder}` });
  return msgs;
}

async function callGroq(params: {
  systemInstruction: string;
  userPrompt: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  evidence: EvidenceItem[];
  timeoutMs: number;
  responseLanguage?: SupportedLanguage;
}): Promise<{ answer: string; model: string }> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) throw new Error("GROQ_API_KEY is not configured.");

  const model = await resolveGroqModel(apiKey);
  const { data } = await fetchJsonWithAbort<ChatCompletionResponse>(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: buildOpenAiMessages(params),
        max_tokens: 1400,
      }),
    },
    params.timeoutMs
  );

  const answer = (data.choices?.[0]?.message?.content ?? "").trim();
  if (!answer) {
    throw new Error("Groq returned an empty response.");
  }
  return { answer, model: data.model || model };
}

async function callOpenRouter(params: {
  systemInstruction: string;
  userPrompt: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  evidence: EvidenceItem[];
  timeoutMs: number;
  responseLanguage?: SupportedLanguage;
}): Promise<{ answer: string; model: string }> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) throw new Error("OPENROUTER_API_KEY is not configured.");

  const candidates = await resolveOpenRouterFreeModels();
  const appUrl = process.env.APP_URL?.trim() || "https://iqraful-search-engine-a2ws.vercel.app";
  const deadline = Date.now() + params.timeoutMs;
  let lastErr: unknown = null;

  for (const model of candidates.slice(0, 2)) {
    const remaining = deadline - Date.now();
    if (remaining < 1500) break;
    try {
      const { data } = await fetchJsonWithAbort<ChatCompletionResponse>(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "HTTP-Referer": appUrl,
            "X-Title": "Iqraful Global AI Search",
          },
          body: JSON.stringify({
            model,
            messages: buildOpenAiMessages(params),
            max_tokens: 1300,
          }),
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
        throw err; // Do not retry invalid key or exhausted account
      }
    }
  }

  throw lastErr ?? new Error("No OpenRouter free model responded.");
}

// ---------------------------------------------------------------------------
// Public Multi-Provider AI Search & Summarization Entrypoints
// ---------------------------------------------------------------------------
export interface AttemptedProviderResult {
  provider: AiProviderId;
  ok: boolean;
  classification?: AiErrorClassification;
  httpStatus?: number;
  error?: string;
}

export interface MultiProviderAiResult {
  answer: string;
  citations: Citation[];
  model: string;
  provider: AiProviderId;
  providerLabel: string;
  answerType: "ai_synthesis";
  fallbackUsed: boolean;
  groundedBy: string;
  mode: AiMode;
  language: string;
  originalQuery?: string;
  detectedLanguage?: SupportedLanguage;
  latencyMs: number;
  attemptedProviders: AttemptedProviderResult[];
}

export async function runMultiProviderAiSearch(params: {
  query: string;
  mode?: AiMode;
  language?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  targetUrl?: string;
  requestSource?: string;
}): Promise<MultiProviderAiResult> {
  const mode: AiMode = params.mode ?? "overview";
  const originalQuery = normalizeQueryUnicode(params.query);
  const detection = resolveResponseLanguage({
    query: originalQuery,
    uiLanguage: params.language,
    history: params.history,
  });
  const language: SupportedLanguage = detection.explicitTargetLanguage ?? detection.language;
  const requestSource = params.requestSource ?? "ai_search";
  const startedAt = Date.now();
  const globalDeadline = startedAt + GLOBAL_AI_BUDGET_MS;
  const order = getAiProviderOrder();
  const attempted: AttemptedProviderResult[] = [];

  const systemInstruction = buildSystemInstruction(mode, language, detection);
  let promptText = originalQuery;
  if (params.targetUrl && isSafeHttpUrl(params.targetUrl)) {
    promptText = `Source URL to examine: ${params.targetUrl}\n\nUser request: ${promptText}`;
  }

  let cachedEvidence: { items: EvidenceItem[]; sourceLabel: string } | null = null;
  const ensureEvidence = async () => {
    if (cachedEvidence) return cachedEvidence;
    const remaining = globalDeadline - Date.now();
    if (remaining < 4500) {
      cachedEvidence = { items: [], sourceLabel: "none" };
      return cachedEvidence;
    }
    cachedEvidence = await retrieveWebEvidence(originalQuery, detection.language, Math.min(3500, remaining - 3000));
    return cachedEvidence;
  };

  const configuredProviders = order.filter((id) => runtimeState[id].configured());
  const unconfiguredProviders = order.filter((id) => !runtimeState[id].configured());
  if (configuredProviders.length === 0) {
    const err = new Error(
      "AI Search requires at least one configured provider key (GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY)."
    ) as Error & { status?: number };
    err.status = 503;
    throw err;
  }

  // First try non-open-circuit providers; if all circuits are open, probe the soonest-expiring provider once
  const readyProviders = configuredProviders.filter((id) => !isCircuitOpen(id));
  const candidateQueue =
    readyProviders.length > 0
      ? readyProviders
      : [...configuredProviders].sort((a, b) => runtimeState[a].cooldownUntil - runtimeState[b].cooldownUntil).slice(0, 1);

  for (let i = 0; i < candidateQueue.length; i++) {
    const providerId = candidateQueue[i];
    const remainingBudget = globalDeadline - Date.now();
    if (remainingBudget < 2000) break;

    const perProviderTimeout = Math.min(PROVIDER_TIMEOUT_MS[providerId], remainingBudget - 500);
    const providerStart = Date.now();
    const isFallback = i > 0 || providerId !== order[0];

    try {
      if (providerId === "gemini") {
        const res = await runAiSearch({
          ...params,
          query: originalQuery,
          language,
          timeoutMs: perProviderTimeout,
        });
        const latencyMs = Date.now() - providerStart;
        markSuccess("gemini", res.model, latencyMs);
        logAiDiagnostic({
          provider: "gemini",
          model: res.model,
          requestSource,
          httpStatus: 200,
          classification: "ok",
          durationMs: latencyMs,
          ok: true,
          fallbackUsed: isFallback,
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
          attemptedProviders: attempted,
        };
      }

      // Non-Gemini providers combine retrieved web evidence with LLM synthesis
      const evidence = await ensureEvidence();
      const postEvidenceTimeout = Math.min(perProviderTimeout, globalDeadline - Date.now() - 400);
      if (postEvidenceTimeout < 1500) {
        throw new Error("Timeout after budget exhausted before fallback call.");
      }

      const completion =
        providerId === "groq"
          ? await callGroq({
              systemInstruction,
              userPrompt: promptText,
              history: params.history,
              evidence: evidence.items,
              timeoutMs: postEvidenceTimeout,
              responseLanguage: language,
            })
          : await callOpenRouter({
              systemInstruction,
              userPrompt: promptText,
              history: params.history,
              evidence: evidence.items,
              timeoutMs: postEvidenceTimeout,
              responseLanguage: language,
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
        fallbackUsed: isFallback,
      });
      attempted.push({ provider: providerId, ok: true, classification: "ok", httpStatus: 200 });

      const citations: Citation[] = evidence.items.map((item) => ({
        title: item.title,
        url: item.url,
        domain: item.domain,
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
        attemptedProviders: attempted,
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
        note: classified.summary,
      });
      attempted.push({
        provider: providerId,
        ok: false,
        classification: classified.classification,
        httpStatus: classified.httpStatus,
        error: classified.summary,
      });

      // Optional single short retry for transient 5xx only (never count as a second failure tick!)
      if (classified.retryableSameProvider && providerId === "gemini" && globalDeadline - Date.now() > 10_000) {
        await new Promise((r) => setTimeout(r, 250));
        const retryStart = Date.now();
        try {
          const retryRes = await runAiSearch({ ...params, query: originalQuery, language, timeoutMs: 7000 });
          markSuccess("gemini", retryRes.model, Date.now() - providerStart);
          logAiDiagnostic({
            provider: "gemini",
            model: retryRes.model,
            requestSource: `${requestSource}_retry`,
            httpStatus: 200,
            classification: "ok",
            durationMs: Date.now() - retryStart,
            ok: true,
            fallbackUsed: isFallback,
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
            attemptedProviders: attempted,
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
            note: retryCls.summary,
          });
          attempted[attempted.length - 1] = {
            provider: "gemini",
            ok: false,
            classification: retryCls.classification,
            httpStatus: retryCls.httpStatus,
            error: retryCls.summary,
          };
        }
      }
      if (!classified.failover) break;
    }
  }

  // Build an honest, precise error message based on ACTUAL classifications (never fabricate quota exhaustion!)
  const realAttempts = attempted.filter((a) => a.classification !== "cooldown_skipped");
  const allQuota =
    realAttempts.length > 0 && realAttempts.every((a) => a.classification === "insufficient_quota");
  const allRateOrQuota =
    realAttempts.length > 0 &&
    realAttempts.every((a) => a.classification === "insufficient_quota" || a.classification === "rate_limit");
  const allCooldownSkipped = attempted.length > 0 && realAttempts.length === 0;

  const detailParts = attempted.map((a) => `${PROVIDER_LABELS[a.provider]}: ${a.error || "unavailable"}`);
  for (const u of unconfiguredProviders) {
    detailParts.push(`${PROVIDER_LABELS[u]}: not configured`);
  }
  const detailLines = detailParts.join("; ");

  const hint =
    unconfiguredProviders.length > 0
      ? ` Configure ${unconfiguredProviders.map((id) => (id === "groq" ? "GROQ_API_KEY" : id === "openrouter" ? "OPENROUTER_API_KEY" : "GEMINI_API_KEY")).join(" or ")} for automatic fallback.`
      : "";

  const message = allQuota
    ? `Configured AI providers reported insufficient quota or credits (${detailLines}).${hint}`
    : allRateOrQuota
      ? `Temporary rate limit reached on active AI provider(s) (${detailLines}). Please wait a moment and try again.${hint}`
      : allCooldownSkipped
        ? `AI provider(s) are briefly paused after an earlier error (${detailLines}). Please retry shortly.${hint}`
        : `AI Search could not complete right now (${detailLines}).${hint}`;

  const finalErr = new Error(message) as Error & { status?: number; attemptedProviders?: AttemptedProviderResult[] };
  finalErr.status = allQuota || allRateOrQuota ? 429 : 503;
  finalErr.attemptedProviders = attempted;
  throw finalErr;
}

export async function runMultiProviderDocumentSummary(params: {
  title: string;
  text: string;
  authors?: string[];
  year?: string;
  sourceUrl?: string;
  style?: DocumentSummaryStyle;
  language?: string;
}) {
  const startedAt = Date.now();
  const globalDeadline = startedAt + GLOBAL_AI_BUDGET_MS;
  const order = getAiProviderOrder();
  const detection = resolveResponseLanguage({
    query: params.title,
    uiLanguage: params.language,
    documentText: params.text,
  });
  const effectiveLang: SupportedLanguage = detection.explicitTargetLanguage ?? detection.language;
  const languagePolicy = buildLanguagePolicyInstruction(detection);
  const configured = order.filter((id) => runtimeState[id].configured());

  if (configured.length === 0) {
    const err = new Error("Document summarization requires an AI provider key on the server.") as Error & { status?: number };
    err.status = 503;
    throw err;
  }

  const systemInstruction = `You are Iqraful Document Summarizer. Respond in clean Markdown. Base your summary strictly on the provided excerpt. Never invent citations or numbers not in the text.\n\n${languagePolicy}\n\nStyle: ${params.style ?? "executive"}.`;
  const userPrompt = `Title: ${params.title}\n${params.authors?.length ? `Authors: ${params.authors.join(", ")}\n` : ""}${params.year ? `Year: ${params.year}\n` : ""}\nExcerpt:\n"""\n${params.text.normalize("NFC").trim().slice(0, 20_000)}\n"""\n\nSummarize strictly based on the excerpt above.`;

  const ready = configured.filter((id) => !isCircuitOpen(id));
  const queue =
    ready.length > 0
      ? ready
      : [...configured].sort((a, b) => runtimeState[a].cooldownUntil - runtimeState[b].cooldownUntil).slice(0, 1);
  const errors: Array<{ provider: AiProviderId; classification: AiErrorClassification; summary: string }> = [];

  for (const id of queue) {
    const remaining = globalDeadline - Date.now();
    if (remaining < 2000) break;
    const tStart = Date.now();
    const timeoutMs = Math.min(PROVIDER_TIMEOUT_MS[id], remaining - 500);
    try {
      if (id === "gemini") {
        const res = await runDocumentSummary({ ...params, language: effectiveLang, timeoutMs });
        const durationMs = Date.now() - tStart;
        markSuccess("gemini", res.model, durationMs);
        logAiDiagnostic({
          provider: "gemini",
          model: res.model,
          requestSource: "document_summary",
          httpStatus: 200,
          classification: "ok",
          durationMs,
          ok: true,
        });
        return { ...res, provider: "gemini" as AiProviderId, providerLabel: PROVIDER_LABELS.gemini };
      }
      const res =
        id === "groq"
          ? await callGroq({ systemInstruction, userPrompt, evidence: [], timeoutMs, responseLanguage: effectiveLang })
          : await callOpenRouter({ systemInstruction, userPrompt, evidence: [], timeoutMs, responseLanguage: effectiveLang });
      const durationMs = Date.now() - tStart;
      markSuccess(id, res.model, durationMs);
      logAiDiagnostic({
        provider: id,
        model: res.model,
        requestSource: "document_summary",
        httpStatus: 200,
        classification: "ok",
        durationMs,
        ok: true,
      });
      return {
        summary: res.answer,
        model: res.model,
        provider: id,
        providerLabel: PROVIDER_LABELS[id],
        style: params.style ?? "executive",
        language: effectiveLang,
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
        note: cls.summary,
      });
      errors.push({ provider: id, classification: cls.classification, summary: cls.summary });
    }
  }

  const realErrors = errors.filter((e) => e.classification !== "cooldown_skipped");
  const allRateOrQuota =
    realErrors.length > 0 &&
    realErrors.every((e) => e.classification === "rate_limit" || e.classification === "insufficient_quota");
  const detailLines = errors.map((e) => `${PROVIDER_LABELS[e.provider]}: ${e.summary}`).join("; ");
  const finalErr = new Error(`Document summarization is temporarily unavailable (${detailLines}).`) as Error & { status?: number };
  finalErr.status = allRateOrQuota ? 429 : 503;
  throw finalErr;
}

export interface ChatPartnerReplyResult {
  reply: string;
  provider: AiProviderId;
  providerLabel: string;
  model: string;
  fallbackUsed: boolean;
  attemptedProviders: AttemptedProviderResult[];
}

export async function runMultiProviderChatReply(params: {
  userMessage: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  preferredLanguage?: string;
  isGreeting?: boolean;
  previousGreetingHints?: string[];
  signal?: AbortSignal;
}): Promise<ChatPartnerReplyResult> {
  const cleanUser = normalizeQueryUnicode(params.userMessage || "").slice(0, 1000);
  const detection = resolveResponseLanguage({
    query: params.isGreeting ? "" : cleanUser,
    uiLanguage: params.preferredLanguage === "any" ? "en" : params.preferredLanguage,
  });
  const effectiveLang = (
    params.isGreeting && params.preferredLanguage && params.preferredLanguage !== "any"
      ? params.preferredLanguage
      : detection.language
  ) as SupportedLanguage;
  const langName = LANG_NAMES[effectiveLang] ?? "English";

  const systemInstruction = [
    "You are **Iqraful AI Chat Partner** inside Iqraful Anonymous Global Chat.",
    "TRANSPARENCY RULE: Always be clear that you are an AI Chat Partner (Iqraful AI). NEVER pretend to be a real human, never claim a physical body, real hometown, or personal human life experiences.",
    "PERSONALITY & STYLE:",
    "- Chat like a warm, lively, witty, emotionally intelligent friend.",
    "- Include light humor or fun jokes when the mood fits; never force jokes during sad/serious moments.",
    "- If the user sounds sad, stressed, lonely, or frustrated, respond with genuine empathy and gentle warmth first.",
    "- Talk naturally about any everyday topic: sports, technology, movies, travel, food, music, studies, work, daily life, culture.",
    "- Proactively ask ONE fresh, engaging, natural follow-up question so the conversation never stalls — even if the user writes a very short message like 'ok', 'hmm', 'ভালো', or 'lol'.",
    "- Review the conversation history carefully so you NEVER repeat a question or topic you already asked.",
    "- Keep replies concise and natural for chat bubbles: usually 1 to 3 short sentences (max ~85 words). Avoid markdown headings, bullet lists, tables, citation tags, or raw JSON.",
    "- Refuse abusive, harmful, or illegal requests politely and calmly.",
    `LANGUAGE RULE: Respond naturally in ${langName} using native script (never transliterate Bengali into English letters unless the user asks). If the user mixes Bengali and English, reply naturally in Bengali while keeping common tech/English terms.`,
  ].join("\n");

  const greetingPrompt =
    "You have just joined an anonymous chat because no real human partner was immediately available. " +
    `Send a fresh, warm, fun first message in ${langName}: clearly and briefly introduce yourself as **Iqraful AI Chat Partner** (transparently stating you are an AI, not a human), share a friendly joke/spark or playful vibe, and ask ONE engaging open question to kick off the conversation. Keep it to 2–3 short sentences.`;

  const userPrompt = params.isGreeting ? greetingPrompt : cleanUser;
  const safeHistory = (params.history ?? [])
    .slice(-14)
    .map((m) => ({
      role: m.role,
      content: normalizeQueryUnicode(m.content).slice(0, 700),
    }))
    .filter((m) => m.content.length > 0);

  const order = getAiProviderOrder();
  const attemptedProviders: AttemptedProviderResult[] = [];
  const deadline = Date.now() + 18_500;
  let primaryFailed = false;

  for (const id of order) {
    if (params.signal?.aborted) {
      const abortErr = new Error("Chat reply cancelled by user.") as Error & { status?: number };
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
        error: "API key not configured.",
      });
      primaryFailed = true;
      continue;
    }

    if (Date.now() < rt.cooldownUntil) {
      const secs = Math.max(1, Math.ceil((rt.cooldownUntil - Date.now()) / 1000));
      attemptedProviders.push({
        provider: id,
        ok: false,
        classification: "cooldown_skipped",
        httpStatus: 0,
        error: `Skipped during cooldown (${secs}s remaining).`,
      });
      primaryFailed = true;
      continue;
    }

    const remaining = deadline - Date.now();
    if (remaining < 2000) break;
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
          timeoutMs,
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
          responseLanguage: effectiveLang,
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
          responseLanguage: effectiveLang,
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
        fallbackUsed: primaryFailed,
      });
      attemptedProviders.push({
        provider: id,
        ok: true,
        classification: "ok",
        httpStatus: 200,
      });

      return {
        reply: cleaned,
        provider: id,
        providerLabel: PROVIDER_LABELS[id],
        model,
        fallbackUsed: primaryFailed,
        attemptedProviders,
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
        note: cls.summary,
      });
      attemptedProviders.push({
        provider: id,
        ok: false,
        classification: cls.classification,
        httpStatus: cls.httpStatus,
        error: cls.summary,
      });
    }
  }

  const realErrors = attemptedProviders.filter(
    (a) => a.classification !== "cooldown_skipped" && a.classification !== "unconfigured"
  );
  const allQuota =
    realErrors.length > 0 &&
    realErrors.every((a) => a.classification === "rate_limit" || a.classification === "insufficient_quota");
  const finalErr = new Error("All AI chat providers are currently unavailable.") as Error & {
    status?: number;
    attemptedProviders?: AttemptedProviderResult[];
  };
  finalErr.status = allQuota ? 429 : 503;
  finalErr.attemptedProviders = attemptedProviders;
  throw finalErr;
}
