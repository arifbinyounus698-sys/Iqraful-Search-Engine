import type { SearchCategory, SupportedLanguage } from "../types/search";

export const LANGUAGES: Array<{ code: SupportedLanguage; label: string; native: string; dir: "ltr" | "rtl"; speechCode: string }> = [
  { code: "en", label: "English", native: "English", dir: "ltr", speechCode: "en-US" },
  { code: "bn", label: "Bengali", native: "বাংলা", dir: "ltr", speechCode: "bn-BD" },
  { code: "ar", label: "Arabic", native: "العربية", dir: "rtl", speechCode: "ar-SA" },
  { code: "hi", label: "Hindi", native: "हिन्दी", dir: "ltr", speechCode: "hi-IN" },
  { code: "ur", label: "Urdu", native: "اردو", dir: "rtl", speechCode: "ur-PK" },
];

export interface TranslationPack {
  tagline: string;
  secondaryTagline: string;
  searchPlaceholder: string;
  searchBtn: string;
  aiSearchBtn: string;
  voiceSearch: string;
  visualSearch: string;
  nav: {
    home: string;
    allTools: string;
    aiSearch: string;
    images: string;
    videos: string;
    news: string;
    maps: string;
    more: string;
    signIn: string;
    createAccount: string;
    dashboard: string;
    admin: string;
    signOut: string;
  };
  categories: Record<SearchCategory, string>;
  sections: {
    assistantTitle: string;
    assistantSub: string;
    trendingNow: string;
    popularSearches: string;
    latestNews: string;
    featuresTitle: string;
    globalCategoriesTitle: string;
    aboutTitle: string;
    developedBy: string;
  };
}

export const EN_TRANSLATIONS: TranslationPack = {
  tagline: "Search Beyond Boundaries.",
  secondaryTagline: "Explore the World with the Power of AI.",
  searchPlaceholder: "Search the web, research papers, images, news, or ask Iqraful AI...",
  searchBtn: "Search",
  aiSearchBtn: "AI Search",
  voiceSearch: "Voice Search",
  visualSearch: "Image & Camera Search",
  nav: {
    home: "Home",
    allTools: "All Tools",
    aiSearch: "AI Search",
    images: "Images",
    videos: "Videos",
    news: "News",
    maps: "Maps",
    more: "More",
    signIn: "Sign In",
    createAccount: "Create Account",
    dashboard: "Dashboard",
    admin: "Admin Center",
    signOut: "Sign Out",
  },
  categories: {
    web: "Web",
    ai: "AI Search",
    images: "Images",
    videos: "Videos",
    news: "News",
    maps: "Maps",
    academic: "Academic",
    books: "Books",
    pdf: "PDF",
    shopping: "Shopping",
  },
  sections: {
    assistantTitle: "Iqraful AI Assistant",
    assistantSub: "Live grounded synthesis, citations, fact-checking, summarization, and multilingual deep research.",
    trendingNow: "Trending Now",
    popularSearches: "Popular Searches",
    latestNews: "Latest News",
    featuresTitle: "Built for Global Discovery",
    globalCategoriesTitle: "Global Search Categories",
    aboutTitle: "About Iqraful",
    developedBy: "Developed by Arif Bin Younus",
  },
};

const packCache: Partial<Record<SupportedLanguage, TranslationPack>> = {
  en: EN_TRANSLATIONS,
};

export async function loadTranslationPack(lang: SupportedLanguage): Promise<TranslationPack> {
  if (packCache[lang]) return packCache[lang]!;
  const mod = await import("./i18n-packs");
  for (const [k, v] of Object.entries(mod.EXTRA_TRANSLATIONS)) {
    packCache[k as SupportedLanguage] = v;
  }
  return packCache[lang] ?? EN_TRANSLATIONS;
}

export function getDirection(lang: SupportedLanguage): "ltr" | "rtl" {
  return LANGUAGES.find((l) => l.code === lang)?.dir ?? "ltr";
}

export function getSpeechLang(lang: SupportedLanguage): string {
  return LANGUAGES.find((l) => l.code === lang)?.speechCode ?? "en-US";
}
