import type { AppView, SearchCategory } from "../types/search";

export const SITE_ORIGIN = "https://iqraful-search-engine-a2ws.vercel.app";

interface ViewSeoConfig {
  path: string;
  title: string;
  description: string;
  robots: string;
}

const VIEW_SEO: Record<AppView, ViewSeoConfig> = {
  home: {
    path: "/",
    title: "Iqraful — Global AI Search Engine | Search Beyond Boundaries",
    description:
      "Search beyond boundaries with Iqraful AI Search Engine. Explore live web, AI answers, images, videos, news, academic papers, books, PDFs, and maps.",
    robots: "index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1",
  },
  tools: {
    path: "/tools",
    title: "AI & Search Tools — Iqraful Global AI Search Engine",
    description:
      "Explore Iqraful AI tools including AI Overview, Deep Research, Fact Check, Summarizer, Translator, Compare, Visual Search, Academic Papers, and Books.",
    robots: "index, follow, max-image-preview:large, max-snippet:-1",
  },
  results: {
    path: "/search",
    title: "Search Results — Iqraful AI Search Engine",
    description:
      "Live search results across web, AI answers, news, images, videos, academic papers, books, PDFs, and maps on Iqraful.",
    robots: "noindex, follow",
  },
  dashboard: {
    path: "/dashboard",
    title: "Dashboard — Iqraful",
    description: "Private user dashboard for saved searches, bookmarks, history, and preferences.",
    robots: "noindex, nofollow",
  },
  admin: {
    path: "/admin",
    title: "Admin — Iqraful",
    description: "Protected administrative control center.",
    robots: "noindex, nofollow",
  },
  chat: {
    path: "/chat",
    title: "Anonymous Global Chat — Iqraful",
    description: "Private real-time anonymous chat sessions.",
    robots: "noindex, nofollow",
  },
};

function upsertMeta(selector: string, attrName: "name" | "property", attrValue: string, content: string) {
  let el = document.head.querySelector<HTMLMetaElement>(selector);
  if (!el) {
    el = document.createElement("meta");
    el.setAttribute(attrName, attrValue);
    document.head.appendChild(el);
  }
  el.setAttribute("content", content);
}

function upsertCanonical(href: string) {
  let el = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!el) {
    el = document.createElement("link");
    el.setAttribute("rel", "canonical");
    document.head.appendChild(el);
  }
  el.setAttribute("href", href);
}

export function applyViewSeo(view: AppView, query?: string) {
  const cfg = VIEW_SEO[view];
  const origin =
    typeof window !== "undefined" && window.location.hostname.endsWith("vercel.app")
      ? window.location.origin
      : SITE_ORIGIN;
  const canonicalUrl = `${origin}${cfg.path}`;
  const cleanQuery = (query ?? "").trim();
  const title =
    view === "results" && cleanQuery
      ? `${cleanQuery.slice(0, 48)} — Iqraful Search`
      : cfg.title;

  document.title = title;
  upsertCanonical(canonicalUrl);
  upsertMeta('meta[name="description"]', "name", "description", cfg.description);
  upsertMeta('meta[name="robots"]', "name", "robots", cfg.robots);
  upsertMeta('meta[property="og:title"]', "property", "og:title", title);
  upsertMeta('meta[property="og:description"]', "property", "og:description", cfg.description);
  upsertMeta('meta[property="og:url"]', "property", "og:url", canonicalUrl);
  upsertMeta('meta[name="twitter:title"]', "name", "twitter:title", title);
  upsertMeta('meta[name="twitter:description"]', "name", "twitter:description", cfg.description);
}

const VALID_CATEGORIES = new Set<SearchCategory>([
  "web",
  "ai",
  "images",
  "videos",
  "news",
  "academic",
  "books",
  "pdf",
  "maps",
  "shopping",
]);

export function parseInitialRoute(): {
  view: AppView;
  query: string;
  category: SearchCategory;
} {
  if (typeof window === "undefined") {
    return { view: "home", query: "", category: "web" };
  }
  const pathname = window.location.pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(window.location.search);
  const q = (params.get("q") ?? "").trim().slice(0, 300);
  const rawCat = params.get("category") ?? "";
  const category: SearchCategory = VALID_CATEGORIES.has(rawCat as SearchCategory)
    ? (rawCat as SearchCategory)
    : "web";

  if (pathname === "/tools") return { view: "tools", query: q, category };
  if (pathname === "/dashboard") return { view: "dashboard", query: "", category: "web" };
  if (pathname === "/admin") return { view: "admin", query: "", category: "web" };
  if (pathname === "/chat") return { view: "chat", query: "", category: "web" };
  if (pathname === "/search" || q.length > 0) {
    return { view: "results", query: q, category };
  }
  return { view: "home", query: "", category: "web" };
}

export function syncBrowserUrl(view: AppView, query?: string, category?: SearchCategory) {
  if (typeof window === "undefined" || !window.history?.pushState) return;
  const basePath = VIEW_SEO[view].path;
  let nextUrl = basePath;
  if (view === "results") {
    const params = new URLSearchParams();
    if (query?.trim()) params.set("q", query.trim().slice(0, 300));
    if (category && category !== "web") params.set("category", category);
    const qs = params.toString();
    nextUrl = qs ? `${basePath}?${qs}` : basePath;
  }
  const current = `${window.location.pathname}${window.location.search}`;
  if (current !== nextUrl) {
    window.history.pushState({ view }, "", nextUrl);
  }
}
