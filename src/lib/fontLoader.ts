import type { SupportedLanguage } from "../types/search";

const loadedFonts = new Set<string>();

const FONT_URLS: Record<"bn" | "ar" | "hi" | "ur" | "mono", string> = {
  bn: "https://fonts.googleapis.com/css2?family=Noto+Sans+Bengali:wght@400;600;700&display=swap",
  ar: "https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;600;700&display=swap",
  hi: "https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;600;700&display=swap",
  ur: "https://fonts.googleapis.com/css2?family=Noto+Sans+Arabic:wght@400;600;700&display=swap",
  mono: "https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500&display=swap",
};

function injectStylesheet(key: string, href: string): void {
  if (typeof document === "undefined" || loadedFonts.has(key)) return;
  loadedFonts.add(key);
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.media = "print";
  link.onload = () => {
    link.media = "all";
  };
  document.head.appendChild(link);
}

/**
 * Dynamically loads non-Latin script fonts only when needed so English
 * mobile initial page loads never waste bandwidth on unused webfonts.
 */
export function ensureLanguageFont(lang: SupportedLanguage): void {
  if (lang === "en") return;
  const key = lang === "ur" ? "ar" : lang;
  const href = FONT_URLS[key];
  if (href) injectStylesheet(key, href);
}

/**
 * Detects non-Latin script characters typed or displayed and loads matching font.
 */
export function ensureFontForText(text: string): void {
  if (!text) return;
  if (/[\u0980-\u09FF]/.test(text)) injectStylesheet("bn", FONT_URLS.bn);
  if (/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/.test(text)) {
    injectStylesheet("ar", FONT_URLS.ar);
  }
  if (/[\u0900-\u097F]/.test(text)) injectStylesheet("hi", FONT_URLS.hi);
}

/**
 * Loads JetBrains Mono only when entering non-home views that show code/URLs.
 */
export function ensureMonoFont(): void {
  injectStylesheet("mono", FONT_URLS.mono);
}
