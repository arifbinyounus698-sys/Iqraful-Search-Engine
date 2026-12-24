export type SupportedLanguage = "en" | "bn" | "ar" | "hi" | "ur";

export const SUPPORTED_LANGUAGES: SupportedLanguage[] = ["en", "bn", "ar", "hi", "ur"];

export const LANG_NAMES: Record<SupportedLanguage, string> = {
  en: "English",
  bn: "Bengali (বাংলা)",
  ar: "Arabic (العربية)",
  hi: "Hindi (हिन्दी)",
  ur: "Urdu (اردو)",
};

export interface LanguageDetectionResult {
  language: SupportedLanguage;
  confidence: "high" | "medium" | "low";
  isMixedScript: boolean;
  hasBengaliScript: boolean;
  hasLatinScript: boolean;
  bengaliCharCount: number;
  latinCharCount: number;
  explicitTargetLanguage?: SupportedLanguage;
  detectedFrom: "script" | "history" | "document" | "ui_fallback";
}

export interface MultilingualSearchPlan {
  originalQuery: string;
  detectedLanguage: SupportedLanguage;
  isMixedScript: boolean;
  /** Cleaned query keeping original script words (for better Wikipedia/search hit rate). */
  nativeKeywords: string;
  /** Internal supplementary English query ONLY for English-indexed global APIs; never replaces originalQuery. */
  supplementaryEnQuery?: string;
}

const BENGALI_CHAR_RE = /[\u0980-\u09FF]/g;
const DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/g;
const ARABIC_CHAR_RE = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g;
const URDU_SPECIFIC_RE = /[\u0679\u0688\u0691\u06BA\u06D2\u06C1\u06C2\u067E\u0686\u0698\u06AF\u06A9]/g;
const LATIN_CHAR_RE = /[A-Za-z]/g;

export function normalizeQueryUnicode(text: string): string {
  return text.normalize("NFC").replace(/\s+/g, " ").trim();
}

export function sanitizeSupportedLanguage(raw?: string | null): SupportedLanguage {
  if (raw && (SUPPORTED_LANGUAGES as string[]).includes(raw)) {
    return raw as SupportedLanguage;
  }
  return "en";
}

export function hasBengaliScript(text: string): boolean {
  return /[\u0980-\u09FF]/.test(text);
}

/**
 * Detects explicit translation requests ONLY when clearly stated by the user.
 * Never triggers on ordinary Bengali/multilingual questions.
 */
function detectExplicitTargetLanguage(text: string): SupportedLanguage | undefined {
  const lower = text.toLowerCase();

  // Bengali explicit translation directives
  if (
    /ইংরেজিতে\s*(অনুবাদ|লিখুন|লেখো|লেখ|বলুন|বলো|দাও|করুন|করো)|english[- ]?এ\s*অনুবাদ|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+english|in\s+english\s+please/i.test(
      text
    )
  ) {
    return "en";
  }
  if (
    /বাংলায়\s*(অনুবাদ|লিখুন|লেখো|লেখ|বলুন|বলো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+(?:bengali|bangla)/i.test(
      text
    )
  ) {
    return "bn";
  }
  if (
    /আরবিতে\s*(অনুবাদ|লিখুন|লেখো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+arabic/i.test(
      text
    )
  ) {
    return "ar";
  }
  if (
    /হিন্দিতে\s*(অনুবাদ|লিখুন|লেখো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+hindi/i.test(
      text
    )
  ) {
    return "hi";
  }
  if (
    /উর্দুতে\s*(অনুবাদ|লিখুন|লেখো|দাও|করুন|করো)|translate\s+(?:this\s+|it\s+)?(?:to|into)\s+urdu/i.test(
      text
    )
  ) {
    return "ur";
  }
  if (/\btransliterate\b|রোমান\s*হরফে|ইংরেজি\s*উচ্চারণে/i.test(lower)) {
    return undefined;
  }

  return undefined;
}

/**
 * Accurate Unicode-script language detector with mixed Bengali-English support.
 * Never transliterates or mutates the user's text.
 */
export function detectTextLanguage(
  rawText: string,
  fallbackLang: SupportedLanguage = "en"
): LanguageDetectionResult {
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
    explicitTargetLanguage,
  };

  if (totalAlpha === 0) {
    return {
      ...base,
      language: fallbackLang,
      confidence: "low",
      isMixedScript: false,
      detectedFrom: "ui_fallback",
    };
  }

  const bnRatio = bengaliCharCount / totalAlpha;
  const hiRatio = devanagariCharCount / totalAlpha;
  const arRatio = arabicCharCount / totalAlpha;

  // Mixed Bengali-English queries (e.g. "বাংলাদেশে React developer salary কত?")
  // Treat as Bengali whenever Bengali script is meaningfully present (≥2 chars and ≥15% of letters, or ≥4 chars).
  if (bengaliCharCount >= 4 || (bengaliCharCount >= 2 && bnRatio >= 0.15)) {
    const isMixedScript = latinCharCount >= 2;
    return {
      ...base,
      language: "bn",
      confidence: bnRatio >= 0.45 ? "high" : "medium",
      isMixedScript,
      detectedFrom: "script",
    };
  }

  if (devanagariCharCount >= 3 || (devanagariCharCount >= 2 && hiRatio >= 0.2)) {
    return {
      ...base,
      language: "hi",
      confidence: hiRatio >= 0.45 ? "high" : "medium",
      isMixedScript: latinCharCount >= 2,
      detectedFrom: "script",
    };
  }

  if (arabicCharCount >= 3 || (arabicCharCount >= 2 && arRatio >= 0.2)) {
    const isUrdu = urduSpecificCount >= 1 || fallbackLang === "ur";
    return {
      ...base,
      language: isUrdu ? "ur" : "ar",
      confidence: arRatio >= 0.45 ? "high" : "medium",
      isMixedScript: latinCharCount >= 2,
      detectedFrom: "script",
    };
  }

  if (latinCharCount >= 3) {
    return {
      ...base,
      language: "en",
      confidence: latinCharCount >= 8 ? "high" : "medium",
      isMixedScript: false,
      detectedFrom: "script",
    };
  }

  return {
    ...base,
    language: fallbackLang,
    confidence: "low",
    isMixedScript: bengaliCharCount > 0 && latinCharCount > 0,
    detectedFrom: "ui_fallback",
  };
}

/**
 * Resolves the authoritative response language across ALL AI providers (Gemini, Groq, OpenRouter, Live).
 * Priority:
 *   1. User query Unicode script (with mixed Bengali-English support)
 *   2. Extracted document script (when summarizing a PDF/article and prompt is generic)
 *   3. Most recent user message language in conversation history (for short follow-ups)
 *   4. Selected UI language fallback
 */
export function resolveResponseLanguage(params: {
  query?: string;
  uiLanguage?: string;
  history?: Array<{ role: "user" | "assistant"; content: string }>;
  documentText?: string;
}): LanguageDetectionResult {
  const uiLang = sanitizeSupportedLanguage(params.uiLanguage);
  const query = normalizeQueryUnicode(params.query ?? "");

  if (query.length > 0) {
    const qDet = detectTextLanguage(query, uiLang);
    // Non-English scripts always win immediately, even when UI dropdown is "en"
    if (qDet.detectedFrom === "script" && qDet.language !== "en") {
      return qDet;
    }
    // If summarizing a document, check document script BEFORE treating a generic English title/filename as English
    if (params.documentText && params.documentText.trim().length > 0) {
      const sample = params.documentText.slice(0, 2500);
      const docDet = detectTextLanguage(sample, uiLang);
      if (docDet.detectedFrom === "script" && docDet.language !== "en") {
        return {
          ...docDet,
          explicitTargetLanguage: qDet.explicitTargetLanguage,
          detectedFrom: "document",
        };
      }
    }
    // If query is English/Latin, still check if it's a very short follow-up in a non-English conversation
    if (qDet.detectedFrom === "script" && qDet.language === "en") {
      if (query.split(/\s+/).length <= 3 && params.history?.length) {
        const lastUser = [...params.history].reverse().find((m) => m.role === "user");
        if (lastUser) {
          const histDet = detectTextLanguage(lastUser.content, uiLang);
          if (histDet.detectedFrom === "script" && histDet.language !== "en") {
            return {
              ...histDet,
              explicitTargetLanguage: qDet.explicitTargetLanguage,
              detectedFrom: "history",
            };
          }
        }
      }
      return qDet;
    }
  }

  // Document script detection (PDF / article summarization)
  if (params.documentText && params.documentText.trim().length > 0) {
    const sample = params.documentText.slice(0, 2500);
    const docDet = detectTextLanguage(sample, uiLang);
    if (docDet.detectedFrom === "script") {
      return {
        ...docDet,
        detectedFrom: "document",
      };
    }
  }

  // History fallback for empty/very short follow-up turns
  if (params.history?.length) {
    const lastUser = [...params.history].reverse().find((m) => m.role === "user");
    if (lastUser) {
      const histDet = detectTextLanguage(lastUser.content, uiLang);
      if (histDet.detectedFrom === "script") {
        return {
          ...histDet,
          detectedFrom: "history",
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
    detectedFrom: "ui_fallback",
  };
}

/**
 * Central language policy enforced identically across Gemini, Groq, OpenRouter,
 * document summarizer, vision search, and Live Voice.
 */
export function buildLanguagePolicyInstruction(detection: LanguageDetectionResult): string {
  const effectiveLang = detection.explicitTargetLanguage ?? detection.language;
  const langName = LANG_NAMES[effectiveLang];

  if (effectiveLang === "bn") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Bengali (বাংলা, code: bn).",
      "- Respond in natural, fluent, grammatically correct Bangladeshi Bengali (প্রমিত বাংলাদেশের বাংলা) using Bengali Unicode script.",
      "- NEVER transliterate Bengali words into English/Latin letters (e.g., never output Banglish like 'Bangladesher itihas') unless the user explicitly requests transliteration.",
      "- NEVER switch to English just because retrieved web snippets or sources are in English — synthesize and explain them clearly in natural Bengali.",
      "- Preserve the user's original Bengali query intent, spelling variations (such as কি/কী, ভাল/ভালো, এখনও/এখনো), and colloquial Bangladeshi expressions.",
      "- Understand mixed Bengali-English queries accurately; avoid unnecessary English words, keeping technical terms in English (e.g., AI, API, PDF, CPU) only when natural or helpful.",
      "- Preserve this Bengali language context across all follow-up turns and fallback AI providers.",
      detection.isMixedScript
        ? "- The user wrote a mixed Bengali-English query: understand both parts seamlessly and write the main answer in natural Bengali."
        : "",
    ]
      .filter(Boolean)
      .join("\n");
  }

  if (detection.explicitTargetLanguage && detection.explicitTargetLanguage !== detection.language) {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      `- The user asked in ${LANG_NAMES[detection.language]} and explicitly requested output in ${langName}.`,
      `- Provide the requested content accurately in ${langName} using native script, without garbled transliteration.`,
    ].join("\n");
  }

  if (effectiveLang === "ar") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Arabic (العربية, code: ar).",
      "- Respond naturally in clear Modern Standard Arabic using Arabic Unicode script. Never transliterate into Latin letters or switch to English unnecessarily.",
    ].join("\n");
  }

  if (effectiveLang === "hi") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Hindi (हिन्दी, code: hi).",
      "- Respond naturally in clear, grammatically correct Hindi using Devanagari script. Never transliterate into Latin letters or switch to English unnecessarily.",
    ].join("\n");
  }

  if (effectiveLang === "ur") {
    return [
      "LANGUAGE POLICY (MANDATORY):",
      "- The user's query language is Urdu (اردو, code: ur).",
      "- Respond naturally in clear, fluent Urdu using Urdu Nastaliq/Arabic Unicode script. Never transliterate into Latin letters or switch to English unnecessarily.",
    ].join("\n");
  }

  return [
    "LANGUAGE POLICY (MANDATORY):",
    "- Respond in clear, natural English matching the user's query language.",
    "- Never translate or alter the user's quoted non-English terms or proper nouns into garbled transliterations.",
  ].join("\n");
}

/**
 * Spoken-language policy for Gemini Live real-time voice sessions.
 */
export function buildLiveVoiceLanguagePolicy(language: SupportedLanguage): string {
  if (language === "bn") {
    return [
      "Speak in natural, warm, fluent Bangladeshi Bengali (প্রমিত বাংলাদেশের বাংলা).",
      "Recognize spoken Bengali accurately and keep transcripts in original Bengali Unicode script — never transliterate Bengali into English letters.",
      "If the user speaks in English, Arabic, Hindi, or Urdu, naturally switch to match the language the user actually spoke.",
    ].join(" ");
  }
  return [
    `Default to natural spoken ${LANG_NAMES[language]}, and always match the language the user actually speaks.`,
    "Preserve original native Unicode script in transcripts (especially for Bengali, Arabic, Hindi, and Urdu) without transliterating into English letters.",
  ].join(" ");
}

// ---------------------------------------------------------------------------
// Bengali Search Keyword Extraction & Internal Supplementary English Queries
// Never replaces or overwrites originalQuery — strictly for parallel recall
// across English-indexed global APIs (OpenAlex, arXiv, Open Library, Commons, etc.)
// ---------------------------------------------------------------------------
const BN_STOP_WORDS = new Set([
  "কী",
  "কি",
  "কে",
  "কাকে",
  "কার",
  "কোথায়",
  "কোথায়",
  "কখন",
  "কেন",
  "কীভাবে",
  "কিভাবে",
  "কেমন",
  "কত",
  "কোন",
  "কোনটি",
  "এবং",
  "ও",
  "বা",
  "আর",
  "কিন্তু",
  "তবে",
  "যদি",
  "এই",
  "ওই",
  "সেই",
  "এটা",
  "সেটা",
  "এটি",
  "সেটি",
  "তার",
  "তাদের",
  "আমার",
  "আমাদের",
  "তোমার",
  "আপনার",
  "জন্য",
  "সম্পর্কে",
  "বিষয়ে",
  "বিষয়ে",
  "বিস্তারিত",
  "বলো",
  "বলুন",
  "দাও",
  "দিন",
  "খুঁজে",
  "দেখাও",
  "দেখান",
  "করো",
  "করুন",
  "করে",
  "হয়",
  "হয়",
  "হবে",
  "হচ্ছে",
  "আছে",
  "ছিল",
  "ভালো",
  "ভাল",
  "কিছু",
  "একটা",
  "একটি",
  "সব",
  "খুব",
  "সহজ",
  "ভাষায়",
  "ভাষায়",
  "বুঝিয়ে",
  "বুঝিয়ে",
  "লিখে",
  "জানাও",
  "জানান",
  "প্লিজ",
  "দয়া",
  "দয়া",
]);

// Curated phrase-first bilingual concept mappings (NOT naive word-by-word transliteration!)
const BN_TO_EN_PHRASES: Array<[RegExp, string]> = [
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
  [/কাজ\s*করে|কাজ/g, "how it works"],
];

function stripBnPunctuation(token: string): string {
  return token.replace(/[।,;:!?'"()\[\]{}«»“”‘’]/g, "").trim();
}

export function extractBengaliKeywords(originalQuery: string): string {
  const normalized = normalizeQueryUnicode(originalQuery);
  const tokens = normalized
    .split(/\s+/)
    .map(stripBnPunctuation)
    .filter((t) => t.length > 0 && !BN_STOP_WORDS.has(t));

  // If everything was filtered out (very short conversational query), return the cleaned original
  if (tokens.length === 0) {
    return normalized.replace(/[।!?]/g, "").trim();
  }
  return tokens.join(" ");
}

/**
 * Produces an internal supplementary English concept query ONLY when genuine
 * high-confidence bilingual terms exist in a Bengali query. Never transliterates.
 */
function buildSupplementaryEnglishQuery(originalQuery: string): string | undefined {
  const normalized = normalizeQueryUnicode(originalQuery);
  const hits: string[] = [];
  const seen = new Set<string>();

  // Preserve any meaningful embedded English/Latin technical terms (mixed Bengali-English)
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
    return undefined;
  }

  // Avoid noisy generic single-word supplements like only "how it works" or "current"
  const meaningful = hits.filter((h) => h !== "how it works" && h !== "current" && h !== "today");
  if (meaningful.length === 0) {
    return undefined;
  }

  return hits.slice(0, 5).join(" ").trim();
}

export function buildMultilingualSearchPlan(
  rawQuery: string,
  fallbackLang: SupportedLanguage = "en"
): MultilingualSearchPlan {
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
      supplementaryEnQuery,
    };
  }

  return {
    originalQuery,
    detectedLanguage: det.language,
    isMixedScript: det.isMixedScript,
    nativeKeywords: originalQuery,
    supplementaryEnQuery: undefined,
  };
}
