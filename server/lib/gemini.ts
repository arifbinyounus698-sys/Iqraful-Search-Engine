import type { GoogleGenAI } from "@google/genai";
import {
  CooldownSkipError,
  classifyAiError,
  logAiDiagnostic,
  type AiErrorClassification,
} from "./aiDiagnostics.ts";

import {
  buildLanguagePolicyInstruction,
  normalizeQueryUnicode,
  resolveResponseLanguage,
  type LanguageDetectionResult,
  type SupportedLanguage,
} from "./language.ts";

export const GEMINI_MODEL = "gemini-helium";

let cachedClient: GoogleGenAI | null = null;
let cooldownUntil = 0;
let lastGeminiClassification: AiErrorClassification | null = null;
let lastGeminiErrorMessage: string | null = null;

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim().length > 0 && key !== "MY_GEMINI_API_KEY");
}

export function getGeminiCooldownRemainingMs(): number {
  return Math.max(0, cooldownUntil - Date.now());
}

export function isGeminiInQuotaCooldown(): boolean {
  return getGeminiCooldownRemainingMs() > 0;
}

export function clearGeminiCooldownState() {
  cooldownUntil = 0;
  lastGeminiClassification = "ok";
  lastGeminiErrorMessage = null;
}

export function getGeminiHealthStatus(): {
  configured: boolean;
  status:
    | "online"
    | "unknown"
    | "rate_limited"
    | "quota_exhausted"
    | "auth_error"
    | "model_unavailable"
    | "unavailable"
    | "unconfigured";
  retryAfterSec: number;
  message?: string;
} {
  if (!isGeminiConfigured()) {
    return {
      configured: false,
      status: "unconfigured",
      retryAfterSec: 0,
      message: "GEMINI_API_KEY is not configured.",
    };
  }

  const remainingMs = getGeminiCooldownRemainingMs();
  if (remainingMs > 0) {
    const retryAfterSec = Math.max(1, Math.ceil(remainingMs / 1000));
    const status =
      lastGeminiClassification === "insufficient_quota"
        ? "quota_exhausted"
        : lastGeminiClassification === "rate_limit"
          ? "rate_limited"
          : lastGeminiClassification === "auth_error"
            ? "auth_error"
            : lastGeminiClassification === "model_unavailable"
              ? "model_unavailable"
              : "unavailable";
    return {
      configured: true,
      status,
      retryAfterSec,
      message: lastGeminiErrorMessage || `Gemini is temporarily paused (${retryAfterSec}s remaining).`,
    };
  }

  if (lastGeminiClassification === "ok") {
    return { configured: true, status: "online", retryAfterSec: 0 };
  }

  return { configured: true, status: "unknown", retryAfterSec: 0 };
}

export function handleGeminiError(
  err: unknown,
  requestSource = "gemini_call",
  durationMs = 0
): { status: number; message: string; classification: AiErrorClassification } {
  const classified = classifyAiError(err);

  // Never extend cooldown or overwrite the underlying error when merely skipping locally
  if (classified.isCooldownSkip) {
    logAiDiagnostic({
      provider: "gemini",
      model: GEMINI_MODEL,
      requestSource,
      httpStatus: 0,
      classification: "cooldown_skipped",
      durationMs,
      ok: false,
      note: classified.summary,
    });
    const secs = Math.max(1, Math.ceil(getGeminiCooldownRemainingMs() / 1000));
    return {
      status: lastGeminiClassification === "insufficient_quota" || lastGeminiClassification === "rate_limit" ? 429 : 503,
      message:
        lastGeminiErrorMessage ||
        `Gemini is temporarily paused for ${secs}s to avoid unnecessary retries.`,
      classification: "cooldown_skipped",
    };
  }

  lastGeminiClassification = classified.classification;
  lastGeminiErrorMessage = classified.summary;

  if (classified.classification === "insufficient_quota") {
    cooldownUntil = Date.now() + (classified.retryAfterMs ?? 2 * 60_000);
  } else if (classified.classification === "rate_limit") {
    cooldownUntil = Date.now() + (classified.retryAfterMs ?? 30_000);
  } else if (classified.classification === "auth_error") {
    cooldownUntil = Date.now() + 90_000;
  } else if (classified.classification === "model_unavailable") {
    cooldownUntil = Date.now() + 60_000;
  } else if (classified.classification === "timeout") {
    cooldownUntil = Date.now() + 15_000;
  }

  logAiDiagnostic({
    provider: "gemini",
    model: GEMINI_MODEL,
    requestSource,
    httpStatus: classified.httpStatus,
    classification: classified.classification,
    durationMs,
    ok: false,
    note: classified.summary,
  });

  if (classified.classification === "insufficient_quota") {
    return {
      status: classified.httpStatus === 402 ? 402 : 429,
      message:
        "Gemini reported insufficient quota or credits. Verify your Gemini API billing/tier or configure Groq/OpenRouter fallback.",
      classification: classified.classification,
    };
  }
  if (classified.classification === "rate_limit") {
    return {
      status: 429,
      message: "Gemini temporarily hit a rate limit (HTTP 429). Please wait a moment and try again.",
      classification: classified.classification,
    };
  }
  if (classified.classification === "auth_error") {
    return {
      status: 502,
      message: "The configured GEMINI_API_KEY was rejected (HTTP 401/403). Please verify it in Settings > Secrets.",
      classification: classified.classification,
    };
  }
  if (classified.classification === "model_unavailable") {
    return {
      status: 503,
      message: `The configured Gemini model (${GEMINI_MODEL}) is currently unavailable (HTTP 404).`,
      classification: classified.classification,
    };
  }
  if (classified.classification === "timeout") {
    return {
      status: 504,
      message: "AI Search timed out while contacting Gemini. Please try again.",
      classification: classified.classification,
    };
  }
  if (classified.classification === "network_error") {
    return {
      status: 503,
      message: "Network error while contacting Gemini. Please try again shortly.",
      classification: classified.classification,
    };
  }
  return {
    status: classified.httpStatus >= 500 ? classified.httpStatus : 502,
    message: "Gemini is temporarily unavailable. Please try again shortly.",
    classification: classified.classification,
  };
}

export function getLastGeminiError(): string | null {
  return lastGeminiErrorMessage;
}

export async function getGeminiClient(): Promise<GoogleGenAI> {
  if (!isGeminiConfigured()) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  if (!cachedClient) {
    const { GoogleGenAI: GoogleGenAICtor } = await import("@google/genai");
    cachedClient = new GoogleGenAICtor({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } },
    });
  }
  return cachedClient;
}

export interface Citation {
  title: string;
  url: string;
  domain: string;
}

function safeDomain(urlStr: string): string {
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    return parsed.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function isSafeHttpUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function extractCitations(interaction: unknown): Citation[] {
  const seen = new Set<string>();
  const citations: Citation[] = [];
  const obj = interaction as {
    steps?: Array<{
      type?: string;
      content?: Array<{
        type?: string;
        annotations?: Array<{ type?: string; url?: string; title?: string }>;
      }>;
    }>;
  };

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
                  domain: safeDomain(normalized),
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

const LANG_NAMES: Record<string, string> = {
  en: "English",
  bn: "Bengali (বাংলা)",
  ar: "Arabic (العربية)",
  hi: "Hindi (हिन्दी)",
  ur: "Urdu (اردو)",
};

export type AiMode =
  | "overview"
  | "deep"
  | "summarize"
  | "factcheck"
  | "translate"
  | "compare"
  | "writing";

export function buildSystemInstruction(
  mode: AiMode,
  language: string,
  detection?: LanguageDetectionResult
): string {
  const resolved =
    detection ?? resolveResponseLanguage({ uiLanguage: language });
  const languagePolicy = buildLanguagePolicyInstruction(resolved);
  const base = [
    `You are Iqraful AI, the research and synthesis engine of Iqraful Global AI Search.`,
    `Use live search grounding to verify facts. Never invent facts, statistics, quotes, URLs, or citations.`,
    `If reliable information is unavailable or uncertain, state that uncertainty transparently.`,
    `Format responses cleanly in Markdown with concise headings, bullet points, or tables where helpful.`,
  ];

  const modeInstructions: Record<AiMode, string> = {
    overview:
      "Provide a clear, structured AI Search Overview: start with a direct answer, then key takeaways with concise supporting points, and end with 2–3 helpful follow-up questions.",
    deep:
      "Conduct a thorough Deep Research Report: include Executive Summary, Key Findings with nuance and trade-offs, Different Perspectives, Knowledge Gaps/Uncertainties, and Suggested Next Questions.",
    summarize:
      "Produce a sharp, scannable summary of the topic or provided URL/article: include a 2-sentence TL;DR, 5 key bullet points, and important context.",
    factcheck:
      "Act as a careful fact-checker. Clearly separate verified facts, disputed or nuanced claims, and unsupported claims. Explain what credible sources confirm or contradict the statement.",
    translate:
      "Provide an accurate, natural translation preserving tone and nuance. If relevant, include brief cultural or terminology notes.",
    compare:
      "Compare the requested options, products, technologies, or viewpoints objectively using a clean Markdown comparison table plus clear strengths, limitations, and best-fit scenarios.",
    writing:
      "Assist the user with clear, publication-ready writing tailored to their request, grounded in accurate facts when applicable.",
  };

  return `${base.join(" ")}\n\n${languagePolicy}\n\nMode: ${modeInstructions[mode]}`;
}

export async function runAiSearch(params: {
  query: string;
  mode?: AiMode;
  language?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  targetUrl?: string;
  timeoutMs?: number;
}) {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const mode: AiMode = params.mode ?? "overview";
  const originalQuery = normalizeQueryUnicode(params.query);
  const detection = resolveResponseLanguage({
    query: originalQuery,
    uiLanguage: params.language,
    history: params.history,
  });
  const language: SupportedLanguage = detection.explicitTargetLanguage ?? detection.language;
  const systemInstruction = buildSystemInstruction(mode, language, detection);

  const tools: Array<{ type: "google_search" } | { type: "url_context" }> = [
    { type: "google_search" },
  ];
  if (params.targetUrl && isSafeHttpUrl(params.targetUrl)) {
    tools.push({ type: "url_context" });
  }

  let promptText = originalQuery;
  if (params.targetUrl && isSafeHttpUrl(params.targetUrl)) {
    promptText = `Source URL to examine: ${params.targetUrl}\n\nUser request: ${promptText}`;
  }

  const input =
    params.history && params.history.length > 0
      ? [
          ...params.history.slice(-8).map((msg) => ({
            type: msg.role === "user" ? ("user_input" as const) : ("model_output" as const),
            content: [{ type: "text" as const, text: msg.content }],
          })),
          { type: "user_input" as const, content: [{ type: "text" as const, text: promptText }] },
        ]
      : promptText;

  const ac = new AbortController();
  const timeoutMs = params.timeoutMs ?? 12_000;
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
        store: false,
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
    detectedLanguage: detection.language,
  };
}

export async function runVisionSearch(params: {
  imageBase64: string;
  mimeType: string;
  prompt?: string;
  language?: string;
}) {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const cleanPrompt = params.prompt ? normalizeQueryUnicode(params.prompt) : "";
  const detection = resolveResponseLanguage({
    query: cleanPrompt,
    uiLanguage: params.language,
  });
  const languagePolicy = buildLanguagePolicyInstruction(detection);
  const userPrompt = cleanPrompt
    ? `${cleanPrompt}\n\nAlso identify key objects, landmarks, text, or concepts in this image and search the web for verified information about them.`
    : "Identify what is shown in this image (objects, landmarks, text, species, or products), provide a clear explanation, list 3 suggested web search queries, and include verified web references where available.";

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 14000ms")), 14_000);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: [
          {
            type: "image",
            mime_type: params.mimeType,
            data: params.imageBase64,
          },
          {
            type: "text",
            text: userPrompt,
          },
        ],
        system_instruction: `You are Iqraful Visual Search. Be truthful about what you can and cannot identify visually. Never invent brands, prices, or identities.\n\n${languagePolicy}`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "low" },
        store: false,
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
    model: GEMINI_MODEL,
  };
}

export async function runGroundedWebSearch(query: string, language = "en") {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const originalQuery = normalizeQueryUnicode(query);
  const detection = resolveResponseLanguage({ query: originalQuery, uiLanguage: language });
  const langName = LANG_NAMES[detection.explicitTargetLanguage ?? detection.language] ?? "English";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 6000ms")), 6_000);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `Search the web for: "${originalQuery}". Provide a concise 2-sentence factual overview in natural ${langName} (using native Unicode script, never transliterating Bengali into English) based strictly on grounded web results.`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "minimal" },
        store: false,
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  clearGeminiCooldownState();

  return {
    overview: (interaction.output_text ?? "").trim(),
    citations: extractCitations(interaction),
  };
}

export type DocumentSummaryStyle =
  | "executive"
  | "takeaways"
  | "methods"
  | "bullets"
  | "simple";

export async function runDocumentSummary(params: {
  title: string;
  text: string;
  authors?: string[];
  year?: string;
  sourceUrl?: string;
  style?: DocumentSummaryStyle;
  language?: string;
  timeoutMs?: number;
}) {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const detection = resolveResponseLanguage({
    query: params.title,
    uiLanguage: params.language,
    documentText: params.text,
  });
  const effectiveLang = detection.explicitTargetLanguage ?? detection.language;
  const languagePolicy = buildLanguagePolicyInstruction(detection);
  const style: DocumentSummaryStyle = params.style ?? "executive";
  const styleInstructions: Record<DocumentSummaryStyle, string> = {
    executive:
      "Write a crisp Executive Summary with sections: Overview (2–3 sentences), Core Arguments/Findings (bullet points), Practical Implications, and Limitations or Open Questions.",
    takeaways:
      "Extract the 7–10 most important Key Takeaways as clear, scannable bullet points backed directly by the supplied excerpt.",
    methods:
      "Analyze the Methodology, Data/Evidence, and Results presented in the excerpt. Clearly note if methodological details are truncated or absent from the provided pages.",
    bullets:
      "Produce a tight, rapid-read Bullet Brief: 1-line thesis, 5–6 concise bullets, and 3 terms/concepts worth knowing.",
    simple:
      "Explain this document in plain, accessible language suitable for a curious student without losing factual accuracy. Include brief definitions for technical terms.",
  };

  const trimmedText = params.text.normalize("NFC").trim().slice(0, 28_000);
  const metaLines = [
    `Title: ${params.title}`,
    params.authors?.length ? `Authors: ${params.authors.join(", ")}` : "",
    params.year ? `Year: ${params.year}` : "",
    params.sourceUrl && isSafeHttpUrl(params.sourceUrl) ? `Source: ${params.sourceUrl}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const ac = new AbortController();
  const timeoutMs = params.timeoutMs ?? 12_000;
  const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `${metaLines}\n\nExtracted Document Text:\n"""\n${trimmedText}\n"""\n\nPlease summarize strictly based on the extracted text above.`,
        system_instruction: `You are Iqraful Document Summarizer. Respond in clean Markdown. Base your summary strictly on the provided document text. Never fabricate citations, figures, or conclusions not present in the excerpt. If the excerpt is partial (e.g., first pages only), transparently mention that the summary covers the provided portion.\n\n${languagePolicy}\n\nStyle: ${styleInstructions[style]}`,
        generation_config: { thinking_level: "low" },
        store: false,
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
    language: effectiveLang,
  };
}

export async function runGroundedShoppingSearch(query: string, language = "en") {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const originalQuery = normalizeQueryUnicode(query);
  const detection = resolveResponseLanguage({ query: originalQuery, uiLanguage: language });
  const langName = LANG_NAMES[detection.explicitTargetLanguage ?? detection.language] ?? "English";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 6000ms")), 6_000);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `Search the live web for real products matching: "${originalQuery}". Respond in natural ${langName} (using native Unicode script, never transliterating Bengali into English). List real, currently available product names, official or major retailers, and verified guidance without inventing prices, ratings, or stock counts. If an exact live price is not verified in search results, omit it.`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "low" },
        store: false,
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
    model: GEMINI_MODEL,
  };
}

export async function runGeminiChatReply(params: {
  systemInstruction: string;
  userPrompt: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  timeoutMs?: number;
}): Promise<{ answer: string; model: string }> {
  if (isGeminiInQuotaCooldown()) {
    throw new CooldownSkipError("Gemini", getGeminiCooldownRemainingMs());
  }
  const ai = await getGeminiClient();
  const transcript = (params.history ?? [])
    .slice(-14)
    .map((m) => `${m.role === "user" ? "User" : "Iqraful AI Chat Partner"}: ${m.content}`)
    .join("\n");
  const fullInput = transcript
    ? `Conversation so far:\n${transcript}\n\nLatest user message:\n${params.userPrompt}`
    : params.userPrompt;

  const ac = new AbortController();
  const timeoutMs = Math.max(2500, Math.min(params.timeoutMs ?? 9000, 12000));
  const timer = setTimeout(() => ac.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: fullInput,
        system_instruction: params.systemInstruction,
        generation_config: { thinking_level: "low" },
        store: false,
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
