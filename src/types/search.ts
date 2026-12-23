export type SearchCategory =
  | "web"
  | "ai"
  | "images"
  | "videos"
  | "news"
  | "maps"
  | "academic"
  | "books"
  | "pdf"
  | "shopping";

export type AppView = "home" | "results" | "tools" | "dashboard" | "admin" | "chat";

export type SupportedLanguage = "en" | "bn" | "ar" | "hi" | "ur";

export type AiMode =
  | "overview"
  | "deep"
  | "summarize"
  | "factcheck"
  | "translate"
  | "compare"
  | "writing";

export interface Citation {
  title: string;
  url: string;
  domain: string;
}

export interface WebResult {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  publishedAt?: string;
  source: string;
}

export interface ImageResult {
  title: string;
  imageUrl: string;
  thumbUrl: string;
  sourceUrl: string;
  width?: number;
  height?: number;
  license?: string;
  author?: string;
  provider: string;
}

export interface VideoResult {
  title: string;
  url: string;
  thumbUrl: string;
  channel: string;
  description: string;
  publishedAt?: string;
  provider: string;
}

export interface NewsResult {
  title: string;
  url: string;
  publisher: string;
  publishedAt: string;
  snippet: string;
  imageUrl?: string;
  topic?: string;
  provider: string;
}

export interface AcademicResult {
  title: string;
  url: string;
  pdfUrl?: string;
  authors: string[];
  year?: number;
  venue?: string;
  citations?: number;
  abstract: string;
  doi?: string;
  provider: string;
}

export interface BookPdfResult {
  title: string;
  url: string;
  authors: string[];
  year?: string;
  isbn?: string;
  coverUrl?: string;
  format: "book" | "pdf";
  description: string;
  provider: string;
}

export interface MapPlaceResult {
  placeId: string;
  name: string;
  displayName: string;
  lat: number;
  lon: number;
  type: string;
  category: string;
  osmUrl: string;
}

export interface ShoppingProduct {
  title: string;
  url: string;
  merchant: string;
  price?: string;
  imageUrl?: string;
  description: string;
  provider: string;
}

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  role: "user" | "admin";
  preferredLanguage: string;
  createdAt: string;
}

export interface SearchHistoryItem {
  id: string;
  query: string;
  category: SearchCategory;
  language: string;
  provider?: string;
  createdAt: string;
}

export interface SavedSearchItem {
  id: string;
  label: string;
  query: string;
  category: SearchCategory;
  createdAt: string;
}

export interface BookmarkItem {
  id: string;
  title: string;
  url: string;
  snippet: string;
  category: string;
  sourceName: string;
  createdAt: string;
}

export interface AiConversationItem {
  id: string;
  title: string;
  mode: string;
  language: string;
  createdAt: string;
  updatedAt: string;
  messages: Array<{
    id: string;
    role: "user" | "assistant";
    content: string;
    citations: Citation[];
    modelName?: string;
    createdAt: string;
  }>;
}

export interface UserPreferences {
  theme: "dark" | "light";
  language: SupportedLanguage;
  safeSearch: boolean;
  resultsPerPage: number;
  defaultAiMode: AiMode;
}

export interface TrendingResponse {
  trends: Array<{ title: string; subtitle: string; category: "web" | "news"; url?: string }>;
  latestNews: NewsResult[];
}
