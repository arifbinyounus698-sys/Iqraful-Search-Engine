import { GoogleGenAI } from "@google/genai";

export const GEMINI_MODEL = "gemini-helium";

let cachedClient: GoogleGenAI | null = null;
let quotaCooldownUntil = 0;
let lastGeminiError: string | null = null;

export function isGeminiConfigured(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim().length > 0 && key !== "MY_GEMINI_API_KEY");
}

export function isGeminiInQuotaCooldown(): boolean {
  return Date.now() < quotaCooldownUntil;
}

export function getGeminiHealthStatus(): {
  configured: boolean;
  status: "online" | "quota_limited" | "unconfigured";
  message?: string;
} {
  if (!isGeminiConfigured()) {
    return { configured: false, status: "unconfigured", message: "GEMINI_API_KEY is not configured." };
  }
  if (isGeminiInQuotaCooldown()) {
    return {
      configured: true,
      status: "quota_limited",
      message: "Gemini API quota is currently exhausted. Check billing or tier limits in Settings > Secrets.",
    };
  }
  return { configured: true, status: "online" };
}

export function handleGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err ?? "AI request failed.");
  const lower = raw.toLowerCase();
  if (raw.includes("429") || lower.includes("quota") || lower.includes("resource_exhausted") || lower.includes("rate limit")) {
    quotaCooldownUntil = Date.now() + 5 * 60_000;
    lastGeminiError = "quota_exhausted";
    return {
      status: 429,
      message:
        "AI Search is temporarily paused because the configured Gemini API key has reached its quota limit. Please check your Gemini API plan/billing or update GEMINI_API_KEY in Settings > Secrets.",
    };
  }
  if (raw.includes("401") || raw.includes("403") || lower.includes("api key not valid") || lower.includes("permission")) {
    lastGeminiError = "auth_error";
    return {
      status: 502,
      message: "The configured GEMINI_API_KEY was rejected by the upstream service. Please verify it in Settings > Secrets.",
    };
  }
  if (lower.includes("timeout") || lower.includes("aborted")) {
    return { status: 504, message: "AI Search timed out while contacting the model. Please try again." };
  }
  return { status: 502, message: "AI Search is temporarily unavailable. Please try again shortly." };
}

export function getLastGeminiError(): string | null {
  return lastGeminiError;
}

export function getGeminiClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  if (!cachedClient) {
    cachedClient = new GoogleGenAI({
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

export function buildSystemInstruction(mode: AiMode, language: string): string {
  const langName = LANG_NAMES[language] ?? "English";
  const base = [
    `You are Iqraful AI, the research and synthesis engine of Iqraful Global AI Search.`,
    `Always respond in ${langName} unless the user explicitly asks for translation into another language.`,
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

  return `${base.join(" ")}\n\nMode: ${modeInstructions[mode]}`;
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
    throw new Error("429 RESOURCE_EXHAUSTED: Gemini API quota cooldown active.");
  }
  const ai = getGeminiClient();
  const mode: AiMode = params.mode ?? "overview";
  const language = params.language ?? "en";
  const systemInstruction = buildSystemInstruction(mode, language);

  const tools: Array<{ type: "google_search" } | { type: "url_context" }> = [
    { type: "google_search" },
  ];
  if (params.targetUrl && isSafeHttpUrl(params.targetUrl)) {
    tools.push({ type: "url_context" });
  }

  let promptText = params.query.trim();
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
  quotaCooldownUntil = 0;
  lastGeminiError = null;

  const answer = (interaction.output_text ?? "").trim();
  const citations = extractCitations(interaction);

  return {
    answer,
    citations,
    model: GEMINI_MODEL,
    mode,
    language,
  };
}

export async function runVisionSearch(params: {
  imageBase64: string;
  mimeType: string;
  prompt?: string;
  language?: string;
}) {
  if (isGeminiInQuotaCooldown()) {
    throw new Error("429 RESOURCE_EXHAUSTED: Gemini API quota cooldown active.");
  }
  const ai = getGeminiClient();
  const langName = LANG_NAMES[params.language ?? "en"] ?? "English";
  const userPrompt = params.prompt?.trim()
    ? `${params.prompt.trim()}\n\nAlso identify key objects, landmarks, text, or concepts in this image and search the web for verified information about them.`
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
        system_instruction: `You are Iqraful Visual Search. Respond in ${langName}. Be truthful about what you can and cannot identify visually. Never invent brands, prices, or identities.`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "low" },
        store: false,
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  quotaCooldownUntil = 0;
  lastGeminiError = null;

  return {
    answer: (interaction.output_text ?? "").trim(),
    citations: extractCitations(interaction),
    model: GEMINI_MODEL,
  };
}

export async function runGroundedWebSearch(query: string, language = "en") {
  if (isGeminiInQuotaCooldown()) {
    throw new Error("429 RESOURCE_EXHAUSTED: Gemini API quota cooldown active.");
  }
  const ai = getGeminiClient();
  const langName = LANG_NAMES[language] ?? "English";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 6000ms")), 6_000);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `Search the web for: "${query}". Provide a concise 2-sentence factual overview in ${langName} based strictly on grounded web results.`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "minimal" },
        store: false,
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  quotaCooldownUntil = 0;
  lastGeminiError = null;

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
    throw new Error("429 RESOURCE_EXHAUSTED: Gemini API quota cooldown active.");
  }
  const ai = getGeminiClient();
  const langName = LANG_NAMES[params.language ?? "en"] ?? "English";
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

  const trimmedText = params.text.trim().slice(0, 28_000);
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
        system_instruction: `You are Iqraful Document Summarizer. Respond in ${langName} in clean Markdown. Base your summary strictly on the provided document text. Never fabricate citations, figures, or conclusions not present in the excerpt. If the excerpt is partial (e.g., first pages only), transparently mention that the summary covers the provided portion.\n\nStyle: ${styleInstructions[style]}`,
        generation_config: { thinking_level: "low" },
        store: false,
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  quotaCooldownUntil = 0;
  lastGeminiError = null;

  return {
    summary: (interaction.output_text ?? "").trim(),
    model: GEMINI_MODEL,
    style,
    language: params.language ?? "en",
  };
}

export async function runGroundedShoppingSearch(query: string, language = "en") {
  if (isGeminiInQuotaCooldown()) {
    throw new Error("429 RESOURCE_EXHAUSTED: Gemini API quota cooldown active.");
  }
  const ai = getGeminiClient();
  const langName = LANG_NAMES[language] ?? "English";
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("Timeout after 6000ms")), 6_000);
  let interaction;
  try {
    interaction = await ai.interactions.create(
      {
        model: GEMINI_MODEL,
        input: `Search the live web for real products matching: "${query}". Respond in ${langName}. List real, currently available product names, official or major retailers, and verified guidance without inventing prices, ratings, or stock counts. If an exact live price is not verified in search results, omit it.`,
        tools: [{ type: "google_search" }],
        generation_config: { thinking_level: "low" },
        store: false,
      },
      { signal: ac.signal, maxRetries: 0 }
    );
  } finally {
    clearTimeout(timer);
  }
  quotaCooldownUntil = 0;
  lastGeminiError = null;

  return {
    summary: (interaction.output_text ?? "").trim(),
    citations: extractCitations(interaction),
    model: GEMINI_MODEL,
  };
}
