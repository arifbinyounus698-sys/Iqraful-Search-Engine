import {
  classifyAiError,
  logAiDiagnostic,
} from "./aiDiagnostics.ts";
import {
  GEMINI_MODEL,
  isGeminiConfigured,
  isSafeHttpUrl,
  runVisionSearch,
  type Citation,
} from "./gemini.ts";
import {
  buildLanguagePolicyInstruction,
  normalizeQueryUnicode,
  resolveResponseLanguage,
  sanitizeSupportedLanguage,
  type SupportedLanguage,
} from "./language.ts";
import { searchImages } from "./providers.ts";

// Strictly vision-capable models only. Never route image payloads to text-only models.
export const GROQ_VISION_MODEL = "qwen/qwen3.8-27b";
export const OPENROUTER_VISION_MODEL = "openrouter/free";

const MAX_VISION_IMAGE_BYTES = 3_600_000;
const MAX_GROQ_DATA_URL_CHARS = 3_950_000; // Groq enforces ~4 MB base64 data-URL limit
const MAX_SERPAPI_IMAGE_BYTES = 495_000; // SerpAPI /image hard limit is 500 KB
const SERPAPI_UPLOAD_TIMEOUT_MS = 8_500;
const SERPAPI_LENS_TIMEOUT_MS = 9_500;
const GROQ_MODELS_TIMEOUT_MS = 4_000;
const GROQ_VISION_TIMEOUT_MS = 11_000;
const OPENROUTER_VISION_TIMEOUT_MS = 12_000;
const VISION_TOTAL_BUDGET_MS = 23_000;
const IMAGE_FALLBACK_TIMEOUT_MS = 5_500;
const GROQ_MODELS_CACHE_TTL_MS = 15 * 60_000;
const MODEL_UNAVAILABLE_COOLDOWN_MS = 10 * 60_000;
const GEMINI_QUOTA_COOLDOWN_MS = 60_000;

export type VisionProviderId = "gemini" | "groq" | "openrouter";

export type VisionHealthStatus =
  | "healthy"
  | "unconfigured"
  | "quota_exhausted"
  | "rate_limited"
  | "model_unavailable"
  | "auth_error"
  | "timeout"
  | "unavailable"
  | "unknown";

export interface VisionProviderHealthEntry {
  id: VisionProviderId;
  configured: boolean;
  visionModelSupported: boolean;
  activeModel: string;
  generationVerified: boolean;
  status: VisionHealthStatus;
  lastSuccessAt: string | null;
  lastFailureReason: string | null;
  lastLatencyMs: number | null;
  retryAfterSec: number;
}

export interface VisionProvidersHealthSummary {
  lastActiveProvider: VisionProviderId | null;
  lastFallbackUsed: boolean;
  lastCheckedAt: string | null;
  providers: VisionProviderHealthEntry[];
}

interface VisionRuntimeState {
  activeModel: string;
  generationVerified: boolean;
  status: VisionHealthStatus;
  lastSuccessAt: string | null;
  lastFailureReason: string | null;
  lastLatencyMs: number | null;
  cooldownUntil: number;
}

const visionRuntimeState: Record<VisionProviderId, VisionRuntimeState> = {
  gemini: {
    activeModel: GEMINI_MODEL,
    generationVerified: false,
    status: "unknown",
    lastSuccessAt: null,
    lastFailureReason: null,
    lastLatencyMs: null,
    cooldownUntil: 0,
  },
  groq: {
    activeModel: GROQ_VISION_MODEL,
    generationVerified: false,
    status: "unknown",
    lastSuccessAt: null,
    lastFailureReason: null,
    lastLatencyMs: null,
    cooldownUntil: 0,
  },
  openrouter: {
    activeModel: OPENROUTER_VISION_MODEL,
    generationVerified: false,
    status: "unknown",
    lastSuccessAt: null,
    lastFailureReason: null,
    lastLatencyMs: null,
    cooldownUntil: 0,
  },
};

let lastVisionActiveProvider: VisionProviderId | null = null;
let lastVisionFallbackUsed = false;
let lastVisionCheckedAt: string | null = null;

// Dynamic Groq vision model discovery cache & 404 cooldown map
let groqModelsCache: { ids: string[]; fetchedAt: number } | null = null;
const unavailableModelCooldowns = new Map<string, number>();

function getGroqPreferredModel(): string {
  return process.env.GROQ_VISION_MODEL?.trim() || GROQ_VISION_MODEL;
}

function getOpenRouterVisionModel(): string {
  return process.env.OPENROUTER_VISION_MODEL?.trim() || OPENROUTER_VISION_MODEL;
}

function mapClassificationToVisionStatus(classification: string): VisionHealthStatus {
  switch (classification) {
    case "ok":
      return "healthy";
    case "unconfigured":
      return "unconfigured";
    case "insufficient_quota":
      return "quota_exhausted";
    case "rate_limit":
      return "rate_limited";
    case "model_unavailable":
      return "model_unavailable";
    case "auth_error":
      return "auth_error";
    case "timeout":
      return "timeout";
    default:
      return "unavailable";
  }
}

function recordVisionOutcome(params: {
  id: VisionProviderId;
  model: string;
  ok: boolean;
  classification: string;
  durationMs: number;
  cooldownMs?: number;
  failureReason?: string;
}): void {
  const st = visionRuntimeState[params.id];
  st.activeModel = params.model;
  st.lastLatencyMs = Math.max(0, Math.round(params.durationMs));
  lastVisionCheckedAt = new Date().toISOString();

  if (params.ok) {
    st.generationVerified = true;
    st.status = "healthy";
    st.lastSuccessAt = lastVisionCheckedAt;
    st.lastFailureReason = null;
    st.cooldownUntil = 0;
  } else {
    st.status = mapClassificationToVisionStatus(params.classification);
    st.lastFailureReason = params.failureReason || params.classification;
    if (params.cooldownMs && params.cooldownMs > 0) {
      st.cooldownUntil = Math.max(st.cooldownUntil, Date.now() + params.cooldownMs);
    }
  }
}

export function getVisionProvidersHealth(): VisionProvidersHealthSummary {
  const now = Date.now();
  const buildEntry = (id: VisionProviderId, configured: boolean, defaultModel: string): VisionProviderHealthEntry => {
    const st = visionRuntimeState[id];
    const retryAfterSec = st.cooldownUntil > now ? Math.ceil((st.cooldownUntil - now) / 1000) : 0;
    const activeModel = st.activeModel || defaultModel;
    // Never mark a provider "healthy" based on API key presence alone.
    const status: VisionHealthStatus = !configured
      ? "unconfigured"
      : st.generationVerified && st.status === "healthy"
      ? "healthy"
      : st.status;
    return {
      id,
      configured,
      visionModelSupported: st.generationVerified || isVisionModelCapable(id, activeModel),
      activeModel,
      generationVerified: st.generationVerified,
      status,
      lastSuccessAt: st.lastSuccessAt,
      lastFailureReason: configured ? st.lastFailureReason : null,
      lastLatencyMs: st.lastLatencyMs,
      retryAfterSec,
    };
  };

  return {
    lastActiveProvider: lastVisionActiveProvider,
    lastFallbackUsed: lastVisionFallbackUsed,
    lastCheckedAt: lastVisionCheckedAt,
    providers: [
      buildEntry("gemini", isGeminiConfigured(), GEMINI_MODEL),
      buildEntry("groq", Boolean(process.env.GROQ_API_KEY?.trim()), getGroqPreferredModel()),
      buildEntry("openrouter", Boolean(process.env.OPENROUTER_API_KEY?.trim()), getOpenRouterVisionModel()),
    ],
  };
}

function isLikelyGroqVisionModel(modelId: string): boolean {
  const id = modelId.trim().toLowerCase();
  if (!id) return false;
  // Strictly reject known text-only, audio, moderation, embedding, or routing models.
  if (
    /whisper|tts|orpheus|guard|safeguard|embed|rerank|compound|gpt-oss|llama-3|llama3|mixtral|gemma|deepseek|allam|playai|distil|qwen-?qwq|qwen3-32b|qwen-?2\.5-?(coder|32b|72b)/i.test(
      id
    )
  ) {
    return false;
  }
  return /qwen3\.8|qwen.*vl|vl\b|vision|llava|pixtral|internvl|llama-4-scout|llama-4-maverick|multimodal/i.test(
    id
  );
}

function isVisionModelCapable(provider: VisionProviderId, modelId: string): boolean {
  if (provider === "gemini") return /gemini/i.test(modelId);
  if (provider === "openrouter") {
    return modelId === "openrouter/free" || /vision|vl\b|qwen.*(3\.8|vl)|gemini|gpt-4o|claude-3|llama-4|pixtral|gemma-3|internvl/i.test(modelId);
  }
  return isLikelyGroqVisionModel(modelId);
}

function isModelInCooldown(modelId: string): boolean {
  const until = unavailableModelCooldowns.get(modelId) ?? 0;
  return until > Date.now();
}

function markModelUnavailable(modelId: string): void {
  unavailableModelCooldowns.set(modelId, Date.now() + MODEL_UNAVAILABLE_COOLDOWN_MS);
}

async function discoverGroqVisionModels(apiKey: string): Promise<string[]> {
  const now = Date.now();
  let availableIds: string[] | null = null;

  if (groqModelsCache && now - groqModelsCache.fetchedAt < GROQ_MODELS_CACHE_TTL_MS) {
    availableIds = groqModelsCache.ids;
  } else {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), GROQ_MODELS_TIMEOUT_MS);
    try {
      const res = await fetch("https://api.groq.com/openai/v1/models", {
        method: "GET",
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: ac.signal,
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ id?: unknown; active?: unknown }> };
        const ids = (json.data ?? [])
          .filter((item) => item && typeof item.id === "string" && item.active !== false)
          .map((item) => String(item.id).trim())
          .filter(Boolean);
        groqModelsCache = { ids, fetchedAt: now };
        availableIds = ids;
      }
    } catch {
      // Fall back to curated vision model ID below without blocking image analysis.
    } finally {
      clearTimeout(timer);
    }
  }

  const preferred = getGroqPreferredModel();
  const candidates: string[] = [];
  const pushUnique = (id: string) => {
    if (!id || !isLikelyGroqVisionModel(id) || isModelInCooldown(id)) return;
    if (!candidates.includes(id)) candidates.push(id);
  };

  if (availableIds && availableIds.length > 0) {
    const availableSet = new Set(availableIds);
    if (availableSet.has(preferred)) pushUnique(preferred);
    if (availableSet.has(GROQ_VISION_MODEL)) pushUnique(GROQ_VISION_MODEL);
    for (const id of availableIds) {
      pushUnique(id);
    }
    // If Groq explicitly returned a model list and no vision model matched, return empty so we fail honestly.
    return candidates;
  }

  // Only when /models could not be fetched, try the verified primary Groq vision model.
  pushUnique(preferred);
  pushUnique(GROQ_VISION_MODEL);
  return candidates;
}

export type AllowedImageMime = "image/jpeg" | "image/png" | "image/webp";

export interface VisualMatchItem {
  title: string;
  link: string;
  thumbnail: string;
  source: string;
  price?: string;
}

export interface AttemptedVisualProvider {
  provider: string;
  model?: string;
  ok: boolean;
  httpStatus: number;
  classification: string;
  durationMs: number;
}

export interface VisualSearchResponse {
  ok: boolean;
  answer: string;
  citations: Citation[];
  matchType: "reverse_visual" | "ai_keyword_similar" | "analysis_only" | "none";
  visualMatches: VisualMatchItem[];
  relatedImages: VisualMatchItem[];
  suggestedQueries: string[];
  visionProvider: VisionProviderId | null;
  visionModel: string | null;
  lensProvider: "serpapi_google_lens" | null;
  fallbackUsed: boolean;
  attemptedProviders: AttemptedVisualProvider[];
  warningCode?: "lens_unavailable" | "vision_unavailable" | "lens_image_too_large";
  warning?: string;
}

export interface VisualSearchInput {
  imageBase64: string;
  mimeType: AllowedImageMime;
  lensImageBase64?: string;
  lensMimeType?: AllowedImageMime;
  prompt?: string;
  language?: string;
}

export class VisualSearchError extends Error {
  readonly status: number;
  readonly code: string;
  readonly attemptedProviders: AttemptedVisualProvider[];

  constructor(
    status: number,
    code: string,
    message: string,
    attemptedProviders: AttemptedVisualProvider[] = []
  ) {
    super(message);
    this.name = "VisualSearchError";
    this.status = status;
    this.code = code;
    this.attemptedProviders = attemptedProviders;
  }
}

function getSerpApiKey(): string | undefined {
  return process.env.SERPAPI_KEY?.trim() || process.env.SERPAPI_API_KEY?.trim() || undefined;
}

function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || !isSafeHttpUrl(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "169.254.169.254" ||
      host.startsWith("10.") ||
      host.startsWith("192.168.") ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function cleanBase64(raw: string): string {
  const commaIdx = raw.indexOf(",");
  const payload = raw.startsWith("data:") && commaIdx > -1 ? raw.slice(commaIdx + 1) : raw;
  return payload.replace(/\s+/g, "");
}

function detectMimeFromMagicBytes(buf: Buffer): AllowedImageMime | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }
  // WebP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function decodeValidatedImage(
  rawBase64: string,
  declaredMime: AllowedImageMime,
  maxBytes: number
): { buffer: Buffer; mimeType: AllowedImageMime; base64: string } | null {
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

function mimeToExt(mime: AllowedImageMime): string {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "jpg";
}

function getLocalizedMessage(
  lang: SupportedLanguage,
  key:
    | "invalid_image"
    | "unconfigured"
    | "quota_exhausted"
    | "all_failed"
    | "lens_unavailable"
    | "vision_unavailable"
    | "lens_image_too_large"
): string {
  const table: Record<SupportedLanguage, Record<typeof key, string>> = {
    bn: {
      invalid_image: "অনুগ্রহ করে একটি বৈধ JPEG, PNG অথবা WebP ছবি নির্বাচন করুন।",
      unconfigured: "ভিজ্যুয়াল সার্চ সেবাটি এই মুহূর্তে চালু নেই। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
      quota_exhausted: "এই মুহূর্তে AI ছবি বিশ্লেষণের সীমা সাময়িকভাবে পূর্ণ। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
      all_failed: "দুঃখিত, এই মুহূর্তে ছবির মিল বা বিশ্লেষণ খুঁজে পাওয়া যায়নি। অন্য ছবি দিয়ে আবার চেষ্টা করুন।",
      lens_unavailable: "Reverse Visual Search এখন অস্থায়ীভাবে পাওয়া যাচ্ছে না; AI-ভিত্তিক কাছাকাছি ছবি দেখানো হচ্ছে।",
      vision_unavailable: "AI ছবি বিশ্লেষণ এখন সাময়িকভাবে পাওয়া যাচ্ছে না; শুধু দৃশ্যমান মিল থাকা ছবি দেখানো হচ্ছে।",
      lens_image_too_large: "ছবিটির আকার বড় হওয়ায় Reverse Visual Search চালানো যায়নি; ছোট আকারের ছবি দিন।",
    },
    en: {
      invalid_image: "Please select a valid JPEG, PNG, or WebP image.",
      unconfigured: "Visual search is currently unavailable on this server. Please try again later.",
      quota_exhausted: "Image analysis capacity is temporarily full. Please try again shortly.",
      all_failed: "Sorry, we could not find visual matches or analyze this image right now. Please try another photo.",
      lens_unavailable: "Reverse Visual Search is temporarily unavailable; showing AI-based similar images instead.",
      vision_unavailable: "AI image analysis is temporarily unavailable; showing reverse visual matches only.",
      lens_image_too_large: "This image is too large for Reverse Visual Search (max 500 KB after optimization).",
    },
    ar: {
      invalid_image: "يرجى اختيار صورة صالحة بصيغة JPEG أو PNG أو WebP.",
      unconfigured: "خدمة البحث المرئي غير متاحة حاليًا. يرجى المحاولة لاحقًا.",
      quota_exhausted: "تم بلوغ الحد المؤقت لتحليل الصور بالذكاء الاصطناعي. يرجى المحاولة لاحقًا.",
      all_failed: "عذرًا، تعذر العثور على صور مطابقة أو تحليل الصورة حاليًا. حاول بصورة أخرى.",
      lens_unavailable: "البحث العكسي غير متاح مؤقتًا؛ يتم عرض صور مشابهة بالذكاء الاصطناعي.",
      vision_unavailable: "تحليل الذكاء الاصطناعي غير متاح مؤقتًا؛ يتم عرض النتائج المطابقة بصريًا فقط.",
      lens_image_too_large: "حجم الصورة كبير جدًا للبحث العكسي بالصور (الحد الأقصى 500 كيلوبايت).",
    },
    hi: {
      invalid_image: "कृपया एक मान्य JPEG, PNG या WebP छवि चुनें।",
      unconfigured: "विज़ुअल सर्च सेवा अभी उपलब्ध नहीं है। कृपया बाद में प्रयास करें।",
      quota_exhausted: "AI इमेज विश्लेषण की सीमा अभी अस्थायी रूप से पूरी है। कृपया कुछ देर बाद प्रयास करें।",
      all_failed: "क्षमा करें, अभी मिलती-जुलती छवियाँ या विश्लेषण नहीं मिल सका। कृपया दूसरी फ़ोटो आज़माएँ।",
      lens_unavailable: "रिवर्स विज़ुअल सर्च अभी उपलब्ध नहीं है; AI-आधारित मिलती-जुलती छवियाँ दिखाई जा रही हैं।",
      vision_unavailable: "AI छवि विश्लेषण अभी उपलब्ध नहीं है; केवल रिवर्स विज़ुअल परिणाम दिखाए जा रहे हैं।",
      lens_image_too_large: "रिवर्स विज़ुअल सर्च के लिए यह छवि बहुत बड़ी है (अधिकतम 500 KB)।",
    },
    ur: {
      invalid_image: "براہ کرم ایک درست JPEG، PNG یا WebP تصویر منتخب کریں۔",
      unconfigured: "ویژول سرچ سروس فی الحال دستیاب نہیں ہے۔ براہ کرم بعد میں دوبارہ کوشش کریں۔",
      quota_exhausted: "AI تصویری تجزیے کی حد عارضی طور پر مکمل ہے۔ براہ کرم کچھ دیر بعد کوشش کریں۔",
      all_failed: "معذرت، فی الحال ملتی جلتی تصاویر یا تجزیہ دستیاب نہیں ہے۔ دوسری تصویر آزمائیں۔",
      lens_unavailable: "ریورس ویژول سرچ عارضی طور پر دستیاب نہیں؛ AI کی بنیاد پر ملتی جلتی تصاویر دکھائی جا رہی ہیں۔",
      vision_unavailable: "AI تصویری تجزیہ عارضی طور پر دستیاب نہیں؛ صرف بصری مماثل نتائج دکھائے جا رہے ہیں۔",
      lens_image_too_large: "ریورس ویژول سرچ کے لیے یہ تصویر بہت بڑی ہے (زیادہ سے زیادہ 500 KB)۔",
    },
  };
  return table[lang][key];
}

function safeDomainOf(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

async function runSerpApiGoogleLens(
  buffer: Buffer,
  mimeType: AllowedImageMime,
  language: SupportedLanguage
): Promise<{
  ok: boolean;
  matches: VisualMatchItem[];
  status: "ok" | "empty" | "error" | "unconfigured";
  attempt: AttemptedVisualProvider;
}> {
  const apiKey = getSerpApiKey();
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
        durationMs: 0,
      },
    };
  }

  const start = Date.now();
  try {
    // Step 1: Upload image temporarily to SerpAPI Image API (max 500 KB; expires automatically in 10 min)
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
    let uploadRes: Response;
    try {
      uploadRes = await fetch("https://serpapi.com/image", {
        method: "POST",
        body: uploadForm,
        signal: uploadAc.signal,
      });
    } finally {
      clearTimeout(uploadTimer);
    }

    if (!uploadRes.ok) {
      const durationMs = Date.now() - start;
      const classification =
        uploadRes.status === 429
          ? "rate_limit"
          : uploadRes.status === 401 || uploadRes.status === 403
          ? "auth_error"
          : "server_error";
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "image_upload",
        requestSource: "vision_search",
        httpStatus: uploadRes.status,
        classification,
        durationMs,
        ok: false,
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
          durationMs,
        },
      };
    }

    const uploadJson = (await uploadRes.json()) as { image_id?: unknown; error?: unknown };
    const imageId = typeof uploadJson.image_id === "string" ? uploadJson.image_id.trim() : "";
    if (!imageId) {
      const durationMs = Date.now() - start;
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "image_upload",
        requestSource: "vision_search",
        httpStatus: 502,
        classification: "bad_request",
        durationMs,
        ok: false,
        note: "Missing image_id in upload response.",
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
          durationMs,
        },
      };
    }

    // Step 2: Query Google Lens visual_matches using the temporary image_id
    const lensUrl = new URL("https://serpapi.com/search.json");
    lensUrl.searchParams.set("engine", "google_lens");
    lensUrl.searchParams.set("type", "visual_matches");
    lensUrl.searchParams.set("image_id", imageId);
    lensUrl.searchParams.set("hl", language === "bn" ? "bn" : language === "ar" ? "ar" : language === "hi" ? "hi" : language === "ur" ? "ur" : "en");
    lensUrl.searchParams.set("api_key", apiKey);

    const lensAc = new AbortController();
    const lensTimer = setTimeout(() => lensAc.abort(), SERPAPI_LENS_TIMEOUT_MS);
    let lensRes: Response;
    try {
      lensRes = await fetch(lensUrl.toString(), {
        method: "GET",
        signal: lensAc.signal,
      });
    } finally {
      clearTimeout(lensTimer);
    }

    const durationMs = Date.now() - start;
    if (!lensRes.ok) {
      const classification =
        lensRes.status === 429
          ? "rate_limit"
          : lensRes.status === 401 || lensRes.status === 403
          ? "auth_error"
          : "server_error";
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "google_lens",
        requestSource: "vision_search",
        httpStatus: lensRes.status,
        classification,
        durationMs,
        ok: false,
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
          durationMs,
        },
      };
    }

    const lensJson = (await lensRes.json()) as {
      error?: string;
      visual_matches?: Array<{
        title?: string;
        link?: string;
        source?: string;
        thumbnail?: string;
        price?: { value?: string };
      }>;
    };

    if (lensJson.error) {
      logAiDiagnostic({
        provider: "serpapi_google_lens",
        model: "google_lens",
        requestSource: "vision_search",
        httpStatus: 502,
        classification: "server_error",
        durationMs,
        ok: false,
        note: String(lensJson.error).slice(0, 120),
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
          durationMs,
        },
      };
    }

    const seen = new Set<string>();
    const matches: VisualMatchItem[] = [];
    for (const item of lensJson.visual_matches ?? []) {
      if (!isSafeExternalUrl(item.link) || !isSafeExternalUrl(item.thumbnail)) continue;
      if (seen.has(item.link)) continue;
      seen.add(item.link);
      const title = (item.title ?? "").trim().slice(0, 140) || safeDomainOf(item.link) || "Visual match";
      const source = (item.source ?? "").trim().slice(0, 80) || safeDomainOf(item.link);
      const price = item.price?.value ? String(item.price.value).trim().slice(0, 40) : undefined;
      matches.push({
        title,
        link: item.link,
        thumbnail: item.thumbnail,
        source,
        price,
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
      note: `matches=${matches.length}`,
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
        durationMs,
      },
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
      ok: false,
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
        durationMs,
      },
    };
  }
}

function stripThinkingBlocks(raw: string): string {
  // Remove reasoning blocks emitted by thinking-capable multimodal models (e.g., Qwen 3.8).
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const unclosedIdx = cleaned.search(/<think>/i);
  if (unclosedIdx >= 0) {
    cleaned = cleaned.slice(0, unclosedIdx).trim();
  }
  return cleaned;
}

function parseVisionStructuredResponse(rawContent: string): {
  answer: string;
  searchQuery: string;
  suggestedQueries: string[];
} {
  const withoutThinking = stripThinkingBlocks(rawContent);
  if (!withoutThinking) {
    return { answer: "", searchQuery: "", suggestedQueries: [] };
  }

  let candidate = withoutThinking;
  const fenced = withoutThinking.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    candidate = fenced[1].trim();
  }

  let answer = "";
  let searchQuery = "";
  let suggestedQueries: string[] = [];

  try {
    const parsed = JSON.parse(candidate) as {
      answer?: unknown;
      searchQuery?: unknown;
      suggestedQueries?: unknown;
    };
    if (typeof parsed.answer === "string") answer = parsed.answer.trim();
    if (typeof parsed.searchQuery === "string") searchQuery = parsed.searchQuery.trim().slice(0, 120);
    if (Array.isArray(parsed.suggestedQueries)) {
      suggestedQueries = parsed.suggestedQueries
        .filter((q): q is string => typeof q === "string" && q.trim().length > 0)
        .map((q) => q.trim().slice(0, 100))
        .slice(0, 4);
    }
  } catch {
    // If model emitted plain prose (no raw JSON braces), display it cleanly.
    if (!candidate.startsWith("{")) {
      answer = withoutThinking;
    } else {
      const answerMatch = candidate.match(/"answer"\s*:\s*"((?:\\.|[^"\\])*)"/);
      if (answerMatch?.[1]) {
        try {
          answer = JSON.parse(`"${answerMatch[1]}"`).trim();
        } catch {
          answer = "";
        }
      }
    }
  }

  return {
    answer: stripThinkingBlocks(answer),
    searchQuery: searchQuery || suggestedQueries[0] || "",
    suggestedQueries,
  };
}

function buildVisionPrompts(prompt: string | undefined, language: SupportedLanguage): {
  systemPrompt: string;
  userText: string;
} {
  const cleanPrompt = prompt ? normalizeQueryUnicode(prompt) : "";
  const detection = resolveResponseLanguage({
    query: cleanPrompt,
    uiLanguage: language,
  });
  const languagePolicy = buildLanguagePolicyInstruction(detection);

  const systemPrompt = [
    "You are Iqraful Visual Search. Analyze the provided image accurately and truthfully.",
    "Never invent brand names, exact model numbers, prices, or personal identities you cannot confirm from the image.",
    languagePolicy,
    "Respond strictly as a JSON object with keys:",
    '- "answer": clear explanation in the user response language (Markdown allowed, concise and helpful)',
    '- "searchQuery": 3 to 6 concise English keywords describing the main subject for finding similar stock/web images',
    '- "suggestedQueries": array of 3 short search queries in the user response language',
  ].join("\n");

  const userText = cleanPrompt
    ? `${cleanPrompt}\n\nAlso identify the main visual subject, colors, setting, or text visible in this image.`
    : "Identify what is shown in this image (main subject, objects, landmark, species, style, or visible text) and give concise search keywords for similar images.";

  return { systemPrompt, userText };
}

function isTransientRetryableFailure(classification: string, httpStatus: number): boolean {
  if (
    httpStatus === 400 ||
    httpStatus === 401 ||
    httpStatus === 403 ||
    httpStatus === 404 ||
    httpStatus === 429 ||
    classification === "insufficient_quota" ||
    classification === "rate_limit" ||
    classification === "auth_error" ||
    classification === "model_unavailable" ||
    classification === "bad_request"
  ) {
    return false;
  }
  return classification === "network_error" || httpStatus === 502 || httpStatus === 503;
}

async function callOpenAiCompatibleVision(params: {
  provider: "groq" | "openrouter";
  endpoint: string;
  apiKey: string;
  model: string;
  imageBase64: string;
  mimeType: AllowedImageMime;
  prompt?: string;
  language: SupportedLanguage;
  timeoutMs: number;
  fallbackUsed: boolean;
  extraHeaders?: Record<string, string>;
}): Promise<{
  answer: string;
  searchQuery: string;
  suggestedQueries: string[];
  model: string;
  durationMs: number;
}> {
  const { systemPrompt, userText } = buildVisionPrompts(params.prompt, params.language);
  const dataUrl = `data:${params.mimeType};base64,${params.imageBase64}`;
  const start = Date.now();

  const sendOnce = async (useJsonFormat: boolean): Promise<{ ok: boolean; status: number; bodyText: string }> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${params.timeoutMs}ms`)), params.timeoutMs);
    try {
      const payload: Record<string, unknown> = {
        model: params.model,
        temperature: 0.2,
        max_tokens: 900,
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: [
              { type: "text", text: userText },
              {
                type: "image_url",
                image_url: { url: dataUrl },
              },
            ],
          },
        ],
      };
      if (useJsonFormat) {
        payload.response_format = { type: "json_object" };
      }

      const res = await fetch(params.endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
          "Content-Type": "application/json",
          ...(params.extraHeaders ?? {}),
        },
        body: JSON.stringify(payload),
        signal: ac.signal,
      });
      const bodyText = await res.text().catch(() => "");
      return { ok: res.ok, status: res.status, bodyText };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let response: { ok: boolean; status: number; bodyText: string };
    let usedTransientRetry = false;
    try {
      response = await sendOnce(true);
    } catch (firstErr) {
      const firstClass = classifyAiError(firstErr);
      if (isTransientRetryableFailure(firstClass.classification, firstClass.httpStatus)) {
        usedTransientRetry = true;
        response = await sendOnce(true);
      } else {
        throw firstErr;
      }
    }

    // Some multimodal models reject response_format: json_object when image_url is attached; retry once without it.
    if (!response.ok && response.status === 400 && /response_format|json_object|json mode/i.test(response.bodyText)) {
      response = await sendOnce(false);
    } else if (!response.ok && !usedTransientRetry && (response.status === 502 || response.status === 503)) {
      response = await sendOnce(true);
    }

    if (!response.ok) {
      const err = new Error(
        `${params.provider} HTTP ${response.status}: ${response.bodyText.slice(0, 180)}`
      ) as Error & { status?: number };
      err.status = response.status;
      throw err;
    }

    const data = JSON.parse(response.bodyText) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
      model?: string;
    };
    const rawMsgContent = data.choices?.[0]?.message?.content;
    const rawContent = Array.isArray(rawMsgContent)
      ? rawMsgContent.map((part) => (typeof part?.text === "string" ? part.text : "")).join("\n").trim()
      : typeof rawMsgContent === "string"
      ? rawMsgContent.trim()
      : "";

    if (!rawContent) {
      throw new Error(`Empty response from ${params.provider} Vision.`);
    }

    const parsed = parseVisionStructuredResponse(rawContent);
    if (!parsed.answer) {
      throw new Error(`${params.provider} Vision returned no readable analysis.`);
    }

    const durationMs = Date.now() - start;
    const resolvedModel = typeof data.model === "string" && data.model.trim() ? data.model.trim() : params.model;
    logAiDiagnostic({
      provider: params.provider,
      model: resolvedModel,
      requestSource: "vision_search",
      httpStatus: 200,
      classification: "ok",
      durationMs,
      ok: true,
      fallbackUsed: params.fallbackUsed,
    });
    recordVisionOutcome({
      id: params.provider,
      model: resolvedModel,
      ok: true,
      classification: "ok",
      durationMs,
    });

    return {
      answer: parsed.answer,
      searchQuery: parsed.searchQuery,
      suggestedQueries: parsed.suggestedQueries,
      model: resolvedModel,
      durationMs,
    };
  } catch (err) {
    const durationMs = Date.now() - start;
    const classified = classifyAiError(err);
    if (classified.classification === "model_unavailable" || classified.httpStatus === 404) {
      markModelUnavailable(params.model);
    }
    logAiDiagnostic({
      provider: params.provider,
      model: params.model,
      requestSource: "vision_search",
      httpStatus: classified.httpStatus,
      classification: classified.classification,
      durationMs,
      ok: false,
      fallbackUsed: params.fallbackUsed,
      note: classified.summary,
    });
    recordVisionOutcome({
      id: params.provider,
      model: params.model,
      ok: false,
      classification: classified.classification,
      durationMs,
      failureReason: classified.classification,
    });
    throw err;
  }
}

function extractFallbackQueryFromAnalysis(text: string): string {
  // Prefer bolded subject terms or the first concise sentence without markdown noise
  const boldMatch = text.match(/\*\*([^*]{3,60})\*\*/);
  if (boldMatch?.[1]) {
    return boldMatch[1].replace(/[।.,:;!?()[\]]+/g, " ").trim().slice(0, 80);
  }
  const firstLine = text
    .split(/\n+/)
    .map((l) => l.replace(/^[#*\-\s]+/, "").trim())
    .find((l) => l.length >= 6 && l.length <= 160);
  if (!firstLine) return "";
  return firstLine
    .replace(/\[[^\]]*\]|\([^)]*\)|【[^】]*】/g, " ")
    .replace(/[।.,:;!?]+/g, " ")
    .split(/\s+/)
    .slice(0, 6)
    .join(" ")
    .trim();
}

async function runVisionAiWithFallback(params: {
  imageBase64: string;
  mimeType: AllowedImageMime;
  prompt?: string;
  language: SupportedLanguage;
}): Promise<{
  ok: boolean;
  answer: string;
  citations: Citation[];
  searchQuery: string;
  suggestedQueries: string[];
  provider: VisionProviderId | null;
  model: string | null;
  fallbackUsed: boolean;
  attempts: AttemptedVisualProvider[];
}> {
  const attempts: AttemptedVisualProvider[] = [];
  const budgetStart = Date.now();
  const remainingBudgetMs = () => Math.max(0, VISION_TOTAL_BUDGET_MS - (Date.now() - budgetStart));

  // 1. Primary: Gemini Vision (with local quota cooldown so dead quota doesn't add latency)
  if (isGeminiConfigured()) {
    if (visionRuntimeState.gemini.cooldownUntil > Date.now()) {
      attempts.push({
        provider: "gemini",
        model: GEMINI_MODEL,
        ok: false,
        httpStatus: 429,
        classification: "cooldown_skipped",
        durationMs: 0,
      });
    } else {
      const start = Date.now();
      try {
        const gemRes = await runVisionSearch({
          imageBase64: params.imageBase64,
          mimeType: params.mimeType,
          prompt: params.prompt,
          language: params.language,
        });
        const durationMs = Date.now() - start;
        logAiDiagnostic({
          provider: "gemini",
          model: GEMINI_MODEL,
          requestSource: "vision_search",
          httpStatus: 200,
          classification: "ok",
          durationMs,
          ok: true,
        });
        recordVisionOutcome({
          id: "gemini",
          model: GEMINI_MODEL,
          ok: true,
          classification: "ok",
          durationMs,
        });
        attempts.push({
          provider: "gemini",
          model: GEMINI_MODEL,
          ok: true,
          httpStatus: 200,
          classification: "ok",
          durationMs,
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
          attempts,
        };
      } catch (err) {
        const durationMs = Date.now() - start;
        const classified = classifyAiError(err);
        const cooldownMs =
          classified.classification === "insufficient_quota" ? GEMINI_QUOTA_COOLDOWN_MS : 0;
        logAiDiagnostic({
          provider: "gemini",
          model: GEMINI_MODEL,
          requestSource: "vision_search",
          httpStatus: classified.httpStatus,
          classification: classified.classification,
          durationMs,
          ok: false,
          note: classified.summary,
        });
        recordVisionOutcome({
          id: "gemini",
          model: GEMINI_MODEL,
          ok: false,
          classification: classified.classification,
          durationMs,
          cooldownMs,
          failureReason: classified.classification,
        });
        attempts.push({
          provider: "gemini",
          model: GEMINI_MODEL,
          ok: false,
          httpStatus: classified.httpStatus,
          classification: classified.classification,
          durationMs,
        });
      }
    }
  } else {
    attempts.push({
      provider: "gemini",
      model: GEMINI_MODEL,
      ok: false,
      httpStatus: 503,
      classification: "unconfigured",
      durationMs: 0,
    });
  }

  // 2. Fallback: Groq Vision (strictly active vision-capable models via /models discovery + qwen/qwen3.8-27b)
  const groqKey = process.env.GROQ_API_KEY?.trim();
  const dataUrlLength = `data:${params.mimeType};base64,${params.imageBase64}`.length;
  if (groqKey && remainingBudgetMs() > 2_500) {
    if (dataUrlLength > MAX_GROQ_DATA_URL_CHARS) {
      recordVisionOutcome({
        id: "groq",
        model: getGroqPreferredModel(),
        ok: false,
        classification: "bad_request",
        durationMs: 0,
        failureReason: "image_too_large_for_groq",
      });
      attempts.push({
        provider: "groq",
        model: getGroqPreferredModel(),
        ok: false,
        httpStatus: 413,
        classification: "image_too_large",
        durationMs: 0,
      });
    } else {
      const candidateModels = await discoverGroqVisionModels(groqKey);
      if (candidateModels.length === 0) {
        recordVisionOutcome({
          id: "groq",
          model: getGroqPreferredModel(),
          ok: false,
          classification: "model_unavailable",
          durationMs: 0,
          failureReason: "no_active_vision_model",
        });
        attempts.push({
          provider: "groq",
          model: getGroqPreferredModel(),
          ok: false,
          httpStatus: 404,
          classification: "model_unavailable",
          durationMs: 0,
        });
      } else {
        for (const model of candidateModels.slice(0, 2)) {
          const timeoutMs = Math.min(GROQ_VISION_TIMEOUT_MS, remainingBudgetMs());
          if (timeoutMs < 2_500) break;
          const start = Date.now();
          try {
            const groqRes = await callOpenAiCompatibleVision({
              provider: "groq",
              endpoint: "https://api.groq.com/openai/v1/chat/completions",
              apiKey: groqKey,
              model,
              imageBase64: params.imageBase64,
              mimeType: params.mimeType,
              prompt: params.prompt,
              language: params.language,
              timeoutMs,
              fallbackUsed: true,
            });
            attempts.push({
              provider: "groq",
              model: groqRes.model,
              ok: true,
              httpStatus: 200,
              classification: "ok",
              durationMs: groqRes.durationMs,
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
              attempts,
            };
          } catch (err) {
            const classified = classifyAiError(err);
            attempts.push({
              provider: "groq",
              model,
              ok: false,
              httpStatus: classified.httpStatus,
              classification: classified.classification,
              durationMs: Date.now() - start,
            });
            // Only try a second Groq model if the first returned 404/model_unavailable.
            if (classified.classification !== "model_unavailable" && classified.httpStatus !== 404) {
              break;
            }
          }
        }
      }
    }
  } else if (!groqKey) {
    attempts.push({
      provider: "groq",
      model: getGroqPreferredModel(),
      ok: false,
      httpStatus: 503,
      classification: "unconfigured",
      durationMs: 0,
    });
  }

  // 3. Third-tier Fallback: OpenRouter Vision (openrouter/free routes automatically to free vision models)
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  const openRouterModel = getOpenRouterVisionModel();
  if (openRouterKey && remainingBudgetMs() > 2_500) {
    const start = Date.now();
    try {
      const orRes = await callOpenAiCompatibleVision({
        provider: "openrouter",
        endpoint: "https://openrouter.ai/api/v1/chat/completions",
        apiKey: openRouterKey,
        model: openRouterModel,
        imageBase64: params.imageBase64,
        mimeType: params.mimeType,
        prompt: params.prompt,
        language: params.language,
        timeoutMs: Math.min(OPENROUTER_VISION_TIMEOUT_MS, remainingBudgetMs()),
        fallbackUsed: true,
        extraHeaders: {
          "HTTP-Referer": process.env.APP_URL?.trim() || "https://iqraful-search-engine-a2ws.vercel.app",
          "X-Title": "Iqraful Global AI Search Engine",
        },
      });
      attempts.push({
        provider: "openrouter",
        model: orRes.model,
        ok: true,
        httpStatus: 200,
        classification: "ok",
        durationMs: orRes.durationMs,
      });
      return {
        ok: true,
        answer: orRes.answer,
        citations: [],
        searchQuery: orRes.searchQuery,
        suggestedQueries: orRes.suggestedQueries,
        provider: "openrouter",
        model: orRes.model,
        fallbackUsed: true,
        attempts,
      };
    } catch (err) {
      const classified = classifyAiError(err);
      attempts.push({
        provider: "openrouter",
        model: openRouterModel,
        ok: false,
        httpStatus: classified.httpStatus,
        classification: classified.classification,
        durationMs: Date.now() - start,
      });
    }
  } else if (!openRouterKey) {
    attempts.push({
      provider: "openrouter",
      model: openRouterModel,
      ok: false,
      httpStatus: 503,
      classification: "unconfigured",
      durationMs: 0,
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
    attempts,
  };
}

export async function runMultiProviderVisualSearch(
  input: VisualSearchInput
): Promise<VisualSearchResponse> {
  const language = sanitizeSupportedLanguage(input.language ?? "en");

  // Validate main image bytes strictly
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

  // Validate optional resized copy for SerpAPI Google Lens (<= 495 KB), or reuse main if small enough
  let lensCandidate: { buffer: Buffer; mimeType: AllowedImageMime } | null = null;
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

  const serpApiConfigured = Boolean(getSerpApiKey());
  const geminiConfigured = isGeminiConfigured();
  const groqConfigured = Boolean(process.env.GROQ_API_KEY?.trim());
  const openRouterConfigured = Boolean(process.env.OPENROUTER_API_KEY?.trim());
  if (!serpApiConfigured && !geminiConfigured && !groqConfigured && !openRouterConfigured) {
    throw new VisualSearchError(
      503,
      "unconfigured",
      getLocalizedMessage(language, "unconfigured")
    );
  }

  // Run True Reverse Visual Search (SerpAPI Google Lens) and AI Vision (Gemini -> Groq) in parallel
  const lensPromise = lensCandidate
    ? runSerpApiGoogleLens(lensCandidate.buffer, lensCandidate.mimeType, language)
    : Promise.resolve({
        ok: false,
        matches: [] as VisualMatchItem[],
        status: (serpApiConfigured ? "error" : "unconfigured") as "error" | "unconfigured",
        attempt: {
          provider: "serpapi_google_lens",
          ok: false,
          httpStatus: serpApiConfigured ? 413 : 503,
          classification: serpApiConfigured ? "image_too_large" : "unconfigured",
          durationMs: 0,
        },
      });

  const visionPromise = runVisionAiWithFallback({
    imageBase64: validatedMain.base64,
    mimeType: validatedMain.mimeType,
    prompt: input.prompt,
    language,
  });

  const [lensRes, visionRes] = await Promise.all([lensPromise, visionPromise]);
  const attemptedProviders: AttemptedVisualProvider[] = [
    lensRes.attempt,
    ...visionRes.attempts,
  ];

  // Alternative AI-keyword image search ONLY when Google Lens returned no reverse matches
  let relatedImages: VisualMatchItem[] = [];
  if (lensRes.matches.length === 0 && visionRes.ok && visionRes.searchQuery) {
    try {
      const searchRes = await Promise.race([
        searchImages(visionRes.searchQuery, 1, "en"),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), IMAGE_FALLBACK_TIMEOUT_MS)),
      ]);
      if (searchRes && Array.isArray(searchRes.results)) {
        const seen = new Set<string>();
        for (const img of searchRes.results) {
          if (!isSafeExternalUrl(img.sourceUrl) || !isSafeExternalUrl(img.thumbUrl)) continue;
          if (seen.has(img.sourceUrl)) continue;
          seen.add(img.sourceUrl);
          relatedImages.push({
            title: (img.title || visionRes.searchQuery).trim().slice(0, 140),
            link: img.sourceUrl,
            thumbnail: img.thumbUrl,
            source: img.provider || safeDomainOf(img.sourceUrl),
          });
          if (relatedImages.length >= 12) break;
        }
      }
    } catch {
      // Do not fail valid vision analysis if secondary image search errors
      relatedImages = [];
    }
  }

  // Honest classification: never present keyword image results as Reverse Visual Search
  const matchType: VisualSearchResponse["matchType"] =
    lensRes.matches.length > 0
      ? "reverse_visual"
      : relatedImages.length > 0
      ? "ai_keyword_similar"
      : visionRes.ok
      ? "analysis_only"
      : "none";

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

  let warningCode: VisualSearchResponse["warningCode"];
  let warning: string | undefined;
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

  lastVisionActiveProvider = visionRes.provider;
  lastVisionFallbackUsed = visionRes.fallbackUsed;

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
    fallbackUsed: visionRes.fallbackUsed || (lensRes.matches.length === 0 && relatedImages.length > 0),
    attemptedProviders,
    warningCode,
    warning,
  };
}
