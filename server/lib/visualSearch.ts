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

// Strictly vision-capable Groq model only. Never route image payloads to text-only models.
export const GROQ_VISION_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct";

const MAX_VISION_IMAGE_BYTES = 3_600_000;
const MAX_SERPAPI_IMAGE_BYTES = 495_000; // SerpAPI /image hard limit is 500 KB
const SERPAPI_UPLOAD_TIMEOUT_MS = 8_500;
const SERPAPI_LENS_TIMEOUT_MS = 9_500;
const GROQ_VISION_TIMEOUT_MS = 11_000;
const IMAGE_FALLBACK_TIMEOUT_MS = 5_500;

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
  visionProvider: "gemini" | "groq" | null;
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

async function runGroqVisionAnalysis(params: {
  imageBase64: string;
  mimeType: AllowedImageMime;
  prompt?: string;
  language: SupportedLanguage;
  fallbackUsed: boolean;
}): Promise<{
  answer: string;
  searchQuery: string;
  suggestedQueries: string[];
  model: string;
  durationMs: number;
}> {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey) {
    throw Object.assign(new Error("Groq API key is not configured."), { status: 503 });
  }

  // Explicitly lock to the verified vision-capable model — never text-only models.
  const model = GROQ_VISION_MODEL;
  const cleanPrompt = params.prompt ? normalizeQueryUnicode(params.prompt) : "";
  const detection = resolveResponseLanguage({
    query: cleanPrompt,
    uiLanguage: params.language,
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

  const start = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${GROQ_VISION_TIMEOUT_MS}ms`)), GROQ_VISION_TIMEOUT_MS);

  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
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
                  url: `data:${params.mimeType};base64,${params.imageBase64}`,
                },
              },
            ],
          },
        ],
      }),
      signal: ac.signal,
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      const err = new Error(`Groq HTTP ${res.status}: ${errBody.slice(0, 180)}`) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = (data.choices?.[0]?.message?.content ?? "").trim();
    if (!rawContent) {
      throw new Error("Empty response from Groq Vision.");
    }

    let answer = "";
    let searchQuery = "";
    let suggestedQueries: string[] = [];

    try {
      const parsed = JSON.parse(rawContent) as {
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
      // If model did not emit valid JSON, never dump raw braces to the user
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
      fallbackUsed: params.fallbackUsed,
    });

    return {
      answer,
      searchQuery: searchQuery || suggestedQueries[0] || "",
      suggestedQueries,
      model,
      durationMs,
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
      note: classified.summary,
    });
    throw err;
  } finally {
    clearTimeout(timer);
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
  provider: "gemini" | "groq" | null;
  model: string | null;
  fallbackUsed: boolean;
  attempts: AttemptedVisualProvider[];
}> {
  const attempts: AttemptedVisualProvider[] = [];

  // 1. Primary: Gemini Vision
  if (isGeminiConfigured()) {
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
      attempts.push({
        provider: "gemini",
        model: GEMINI_MODEL,
        ok: false,
        httpStatus: classified.httpStatus,
        classification: classified.classification,
        durationMs,
      });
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

  // 2. Fallback: Groq Vision (strictly meta-llama/llama-4-scout-17b-16e-instruct)
  if (process.env.GROQ_API_KEY?.trim()) {
    const start = Date.now();
    try {
      const groqRes = await runGroqVisionAnalysis({
        imageBase64: params.imageBase64,
        mimeType: params.mimeType,
        prompt: params.prompt,
        language: params.language,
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
        model: GROQ_VISION_MODEL,
        ok: false,
        httpStatus: classified.httpStatus,
        classification: classified.classification,
        durationMs: Date.now() - start,
      });
    }
  } else {
    attempts.push({
      provider: "groq",
      model: GROQ_VISION_MODEL,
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
  if (!serpApiConfigured && !geminiConfigured && !groqConfigured) {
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
