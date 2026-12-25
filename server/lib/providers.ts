import {
  handleGeminiError,
  isGeminiConfigured,
  isGeminiInQuotaCooldown,
  isSafeHttpUrl,
  runGroundedShoppingSearch,
  runGroundedWebSearch,
} from "./gemini.ts";
import {
  buildMultilingualSearchPlan,
  hasBengaliScript,
  normalizeQueryUnicode,
  sanitizeSupportedLanguage,
} from "./language.ts";

const DEFAULT_UA = "IqrafulGlobalSearch/1.0 (+https://iqraful.search; Arif Bin Younus)";
let gdeltCooldownUntil = 0;

const newsCache = new Map<string, { expiresAt: number; data: { query: string; topic: string; providers: string[]; results: NewsResult[] } }>();
type TrendingPayload = {
  trends: Array<{ title: string; subtitle: string; category: "web" | "news"; url?: string }>;
  latestNews: NewsResult[];
};
let trendingCache: { expiresAt: number; data: TrendingPayload } | null = null;
let trendingInFlight: Promise<TrendingPayload> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function fetchJsonWithTimeout<T>(url: string, init: RequestInit = {}, timeoutMs = 8000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        "User-Agent": DEFAULT_UA,
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      throw new Error(`Upstream HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchTextWithTimeout(url: string, timeoutMs = 8000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { "User-Agent": DEFAULT_UA, Accept: "application/xml,text/xml,application/rss+xml,*/*" },
    });
    if (!res.ok) throw new Error(`Upstream HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function stripTags(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

function domainOf(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// Provider Configuration Status (never exposes secret values)
// ---------------------------------------------------------------------------
function getSerpApiKey(): string | undefined {
  return process.env.SERPAPI_KEY?.trim() || process.env.SERPAPI_API_KEY?.trim() || undefined;
}

export function getProvidersStatus() {
  return {
    gemini: { configured: isGeminiConfigured(), envVar: "GEMINI_API_KEY", role: "Primary AI Search, Grounding, Vision & Live Voice" },
    groq: { configured: Boolean(process.env.GROQ_API_KEY?.trim()), envVar: "GROQ_API_KEY", role: "Fallback AI Synthesis (Dynamic Model)" },
    openrouter: { configured: Boolean(process.env.OPENROUTER_API_KEY?.trim()), envVar: "OPENROUTER_API_KEY", role: "Fallback AI Synthesis (Free Router)" },
    brave: { configured: Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim()), envVar: "BRAVE_SEARCH_API_KEY", role: "Web Search Upgrade" },
    tavily: { configured: Boolean(process.env.TAVILY_API_KEY?.trim()), envVar: "TAVILY_API_KEY", role: "Web Evidence Retrieval Upgrade" },
    unsplash: { configured: Boolean(process.env.UNSPLASH_ACCESS_KEY?.trim()), envVar: "UNSPLASH_ACCESS_KEY", role: "Image Search Upgrade" },
    pixabay: { configured: Boolean(process.env.PIXABAY_API_KEY?.trim()), envVar: "PIXABAY_API_KEY", role: "Image Search Upgrade" },
    youtube: { configured: Boolean(process.env.YOUTUBE_API_KEY?.trim()), envVar: "YOUTUBE_API_KEY", role: "YouTube Data API v3" },
    serpapi: { configured: Boolean(getSerpApiKey()), envVar: "SERPAPI_KEY", role: "Shopping Merchant Feed & Web Evidence Fallback" },
    openApisActive: [
      "DuckDuckGo Instant Answer",
      "Wikipedia OpenSearch",
      "Wikimedia Commons",
      "Internet Archive Video & Texts",
      "GDELT DOC 2.0",
      "World RSS Feeds",
      "OpenAlex & Crossref",
      "Open Library & arXiv",
      "OpenStreetMap Nominatim",
    ],
  };
}

// ---------------------------------------------------------------------------
// Autocomplete Suggestions
// ---------------------------------------------------------------------------
export async function searchSuggestions(query: string, language = "en"): Promise<string[]> {
  const q = normalizeQueryUnicode(query);
  if (q.length < 2) return [];
  const plan = buildMultilingualSearchPlan(q, sanitizeSupportedLanguage(language));
  const wikiLang = plan.detectedLanguage;
  try {
    const data = await fetchJsonWithTimeout<[string, string[]]>(
      `https://${wikiLang}.wikipedia.org/w/api.php?action=opensearch&limit=8&namespace=0&format=json&utf8=1&search=${encodeURIComponent(q)}`,
      {},
      4000
    );
    if (Array.isArray(data?.[1]) && data[1].length > 0) {
      return data[1].slice(0, 7);
    }
  } catch {
    // Fallback to DuckDuckGo autocomplete
  }
  try {
    const ddg = await fetchJsonWithTimeout<Array<{ phrase?: string }>>(
      `https://duckduckgo.com/ac/?q=${encodeURIComponent(q)}&type=list`,
      {},
      4000
    );
    if (Array.isArray(ddg)) {
      return ddg.map((i) => i.phrase ?? "").filter(Boolean).slice(0, 7);
    }
  } catch {
    // Silent empty suggestions
  }
  return [];
}

// ---------------------------------------------------------------------------
// Web Search (Brave -> Tavily -> Gemini Grounding + DuckDuckGo + Wikipedia)
// ---------------------------------------------------------------------------
export interface WebResult {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  publishedAt?: string;
  source: string;
}

export async function searchWeb(params: {
  query: string;
  language?: string;
  page?: number;
  domainFilter?: string;
  dateFilter?: string;
  includeAi?: boolean;
}) {
  const rawQuery = normalizeQueryUnicode(params.query);
  const plan = buildMultilingualSearchPlan(rawQuery, sanitizeSupportedLanguage(params.language));
  const effectiveQuery = params.domainFilter?.trim()
    ? `${rawQuery} site:${params.domainFilter.trim().replace(/^https?:\/\//, "").split("/")[0]}`
    : rawQuery;
  const lang = plan.detectedLanguage;
  const nativeWikiQuery = plan.nativeKeywords || rawQuery;
  const page = Math.max(1, Math.min(5, params.page ?? 1));
  const results: WebResult[] = [];
  const providersUsed: string[] = [];
  const seenUrls = new Set<string>();
  let aiOverview: string | undefined;

  const pushUnique = (item: WebResult) => {
    if (!isSafeHttpUrl(item.url)) return;
    const key = item.url.replace(/\/$/, "");
    if (seenUrls.has(key)) return;
    seenUrls.add(key);
    results.push(item);
  };

  // 1. Brave Search API (if key configured)
  const braveKey = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (braveKey) {
    try {
      const freshness =
        params.dateFilter === "day" ? "&freshness=pd" : params.dateFilter === "week" ? "&freshness=pw" : params.dateFilter === "month" ? "&freshness=pm" : "";
      const data = await fetchJsonWithTimeout<{
        web?: { results?: Array<{ title?: string; url?: string; description?: string; age?: string }> };
      }>(
        `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(effectiveQuery)}&count=12&offset=${(page - 1) * 10}${freshness}`,
        { headers: { "X-Subscription-Token": braveKey } }
      );
      for (const r of data.web?.results ?? []) {
        if (r.title && r.url) {
          pushUnique({
            title: stripTags(r.title),
            url: r.url,
            domain: domainOf(r.url),
            snippet: stripTags(r.description ?? ""),
            publishedAt: r.age,
            source: "Brave Search",
          });
        }
      }
      if ((data.web?.results ?? []).length > 0) providersUsed.push("Brave Search");
    } catch {
      // Fallback to next provider
    }
  }

  // 2. Tavily Search API (if key configured)
  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (tavilyKey && results.length < 6) {
    try {
      const data = await fetchJsonWithTimeout<{
        answer?: string;
        results?: Array<{ title?: string; url?: string; content?: string; published_date?: string }>;
      }>("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: tavilyKey,
          query: effectiveQuery,
          max_results: 10,
          include_answer: true,
        }),
      });
      if (data.answer && !aiOverview) aiOverview = data.answer;
      for (const r of data.results ?? []) {
        if (r.title && r.url) {
          pushUnique({
            title: stripTags(r.title),
            url: r.url,
            domain: domainOf(r.url),
            snippet: stripTags(r.content ?? ""),
            publishedAt: r.published_date,
            source: "Tavily",
          });
        }
      }
      if ((data.results ?? []).length > 0) providersUsed.push("Tavily");
    } catch {
      // Fallback
    }
  }

  // 3. Run parallel open web sources (Wikipedia + DuckDuckGo Instant Answer + optional fast Gemini Grounding)
  const parallelTasks: Array<Promise<void>> = [];

  // Only call Gemini grounded overview when explicitly requested (never silently on regular web search)
  if (params.includeAi && isGeminiConfigured() && !isGeminiInQuotaCooldown() && page === 1 && !aiOverview) {
    parallelTasks.push(
      withTimeout(runGroundedWebSearch(effectiveQuery, lang), 4000)
        .then((grounded) => {
          if (grounded.overview && !aiOverview) aiOverview = grounded.overview;
          for (const c of grounded.citations) {
            pushUnique({
              title: c.title,
              url: c.url,
              domain: c.domain,
              snippet: `Verified web source retrieved for "${rawQuery}".`,
              source: "Google Search Grounding",
            });
          }
          if (grounded.citations.length > 0) providersUsed.push("Gemini Google Search Grounding");
        })
        .catch((err) => {
          handleGeminiError(err, "web_search_grounding");
        })
    );
  }

  // Native-language Wikipedia (uses original query / native keywords, never replaced with English)
  parallelTasks.push(
    fetchJsonWithTimeout<{
      query?: { search?: Array<{ title: string; snippet: string; timestamp?: string; pageid: number }> };
    }>(
      `https://${lang}.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(nativeWikiQuery)}&srlimit=8&sroffset=${(page - 1) * 8}&format=json&utf8=1`
    )
      .then((wiki) => {
        const items = wiki.query?.search ?? [];
        for (const item of items) {
          const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`;
          pushUnique({
            title: `${item.title} — Wikipedia`,
            url,
            domain: `${lang}.wikipedia.org`,
            snippet: stripTags(item.snippet),
            publishedAt: item.timestamp ? item.timestamp.slice(0, 10) : undefined,
            source: lang === "bn" ? "বাংলা Wikipedia" : "Wikipedia",
          });
        }
        if (items.length > 0) providersUsed.push(lang === "bn" ? "বাংলা Wikipedia" : "Wikipedia");
      })
      .catch(() => {})
  );

  // Supplementary English global Wikipedia search (ONLY internally alongside Bengali results)
  if (lang === "bn" && plan.supplementaryEnQuery && page === 1) {
    parallelTasks.push(
      fetchJsonWithTimeout<{
        query?: { search?: Array<{ title: string; snippet: string; timestamp?: string; pageid: number }> };
      }>(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(plan.supplementaryEnQuery)}&srlimit=4&format=json&utf8=1`
      )
        .then((wiki) => {
          const items = wiki.query?.search ?? [];
          for (const item of items) {
            const url = `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/ /g, "_"))}`;
            pushUnique({
              title: `${item.title} — Wikipedia`,
              url,
              domain: "en.wikipedia.org",
              snippet: stripTags(item.snippet),
              publishedAt: item.timestamp ? item.timestamp.slice(0, 10) : undefined,
              source: "English Wikipedia",
            });
          }
          if (items.length > 0) providersUsed.push("English Wikipedia");
        })
        .catch(() => {})
    );
  }

  if (page === 1) {
    const ddgQuery = plan.supplementaryEnQuery || rawQuery;
    parallelTasks.push(
      fetchJsonWithTimeout<{
        AbstractText?: string;
        AbstractURL?: string;
        Heading?: string;
        RelatedTopics?: Array<{ Text?: string; FirstURL?: string; Topics?: Array<{ Text?: string; FirstURL?: string }> }>;
      }>(
        `https://api.duckduckgo.com/?q=${encodeURIComponent(ddgQuery)}&format=json&no_redirect=1&no_html=1`
      )
        .then((ddg) => {
          let added = 0;
          if (ddg.AbstractText && ddg.AbstractURL) {
            pushUnique({
              title: ddg.Heading || rawQuery,
              url: ddg.AbstractURL,
              domain: domainOf(ddg.AbstractURL),
              snippet: stripTags(ddg.AbstractText),
              source: "DuckDuckGo Instant Answer",
            });
            added++;
          }
          for (const topic of ddg.RelatedTopics ?? []) {
            if (topic.FirstURL && topic.Text) {
              pushUnique({
                title: stripTags(topic.Text).split(" - ")[0].slice(0, 100),
                url: topic.FirstURL,
                domain: domainOf(topic.FirstURL),
                snippet: stripTags(topic.Text),
                source: "DuckDuckGo",
              });
              added++;
            }
          }
          if (added > 0) providersUsed.push("DuckDuckGo");
        })
        .catch(() => {})
    );
  }

  await Promise.all(parallelTasks);

  const filteredResults = params.domainFilter?.trim()
    ? results.filter((r) => r.domain.toLowerCase().includes(params.domainFilter!.trim().toLowerCase()))
    : results;

  // For Bengali queries, rank Bengali-script sources ahead of supplementary English references
  if (lang === "bn") {
    filteredResults.sort((a, b) => {
      const aBn = hasBengaliScript(a.title) || hasBengaliScript(a.snippet) || a.domain.startsWith("bn.") ? 1 : 0;
      const bBn = hasBengaliScript(b.title) || hasBengaliScript(b.snippet) || b.domain.startsWith("bn.") ? 1 : 0;
      return bBn - aBn;
    });
  }

  const related = await searchSuggestions(rawQuery, lang);

  return {
    query: rawQuery,
    detectedLanguage: lang,
    page,
    providers: Array.from(new Set(providersUsed)),
    aiOverview,
    results: filteredResults,
    relatedSearches: related.filter((s) => s.toLowerCase() !== rawQuery.toLowerCase()).slice(0, 6),
  };
}

// ---------------------------------------------------------------------------
// Image Search (Unsplash -> Pixabay -> Wikimedia Commons)
// ---------------------------------------------------------------------------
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

export async function searchImages(query: string, page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const mediaQuery =
    plan.detectedLanguage === "bn" && plan.supplementaryEnQuery
      ? plan.supplementaryEnQuery
      : originalQuery;
  const results: ImageResult[] = [];
  const providers: string[] = [];

  const unsplashKey = process.env.UNSPLASH_ACCESS_KEY?.trim();
  if (unsplashKey) {
    try {
      const data = await fetchJsonWithTimeout<{
        results?: Array<{
          alt_description?: string;
          description?: string;
          width?: number;
          height?: number;
          urls?: { regular?: string; small?: string };
          links?: { html?: string };
          user?: { name?: string };
        }>;
      }>(
        `https://api.unsplash.com/search/photos?query=${encodeURIComponent(mediaQuery)}&page=${page}&per_page=18`,
        { headers: { Authorization: `Client-ID ${unsplashKey}` } }
      );
      for (const item of data.results ?? []) {
        if (item.urls?.regular && item.links?.html && isSafeHttpUrl(item.urls.regular) && isSafeHttpUrl(item.links.html)) {
          results.push({
            title: item.alt_description || item.description || originalQuery,
            imageUrl: item.urls.regular,
            thumbUrl: item.urls.small && isSafeHttpUrl(item.urls.small) ? item.urls.small : item.urls.regular,
            sourceUrl: item.links.html,
            width: item.width,
            height: item.height,
            license: "Unsplash License",
            author: item.user?.name,
            provider: "Unsplash",
          });
        }
      }
      if ((data.results ?? []).length > 0) providers.push("Unsplash");
    } catch {
      // Fallback
    }
  }

  const pixabayKey = process.env.PIXABAY_API_KEY?.trim();
  if (pixabayKey && results.length < 12) {
    try {
      const data = await fetchJsonWithTimeout<{
        hits?: Array<{
          tags?: string;
          webformatURL?: string;
          largeImageURL?: string;
          pageURL?: string;
          imageWidth?: number;
          imageHeight?: number;
          user?: string;
        }>;
      }>(
        `https://pixabay.com/api/?key=${encodeURIComponent(pixabayKey)}&q=${encodeURIComponent(mediaQuery)}&image_type=photo&page=${page}&per_page=18&safesearch=true`
      );
      for (const h of data.hits ?? []) {
        if (h.webformatURL && h.pageURL && isSafeHttpUrl(h.webformatURL) && isSafeHttpUrl(h.pageURL)) {
          results.push({
            title: h.tags || originalQuery,
            imageUrl: h.largeImageURL && isSafeHttpUrl(h.largeImageURL) ? h.largeImageURL : h.webformatURL,
            thumbUrl: h.webformatURL,
            sourceUrl: h.pageURL,
            width: h.imageWidth,
            height: h.imageHeight,
            license: "Pixabay Content License",
            author: h.user,
            provider: "Pixabay",
          });
        }
      }
      if ((data.hits ?? []).length > 0) providers.push("Pixabay");
    } catch {
      // Fallback
    }
  }

  // Always include Wikimedia Commons open-license images (try native query first, then supplement if needed)
  const seenSourceUrls = new Set<string>();
  const runCommonsSearch = async (term: string, limit: number) => {
    try {
      const offset = (page - 1) * 18;
      const wiki = await fetchJsonWithTimeout<{
        query?: {
          pages?: Record<
            string,
            {
              title: string;
              imageinfo?: Array<{
                url?: string;
                thumburl?: string;
                descriptionurl?: string;
                width?: number;
                height?: number;
                extmetadata?: {
                  LicenseShortName?: { value?: string };
                  Artist?: { value?: string };
                };
              }>;
            }
          >;
        };
      }>(
        `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(term + " filetype:bitmap")}&gsrlimit=${limit}&gsroffset=${offset}&prop=imageinfo&iiprop=url|size|extmetadata|mime&iiurlwidth=640&format=json`
      );

      const pages = Object.values(wiki.query?.pages ?? {});
      let count = 0;
      for (const p of pages) {
        const info = p.imageinfo?.[0];
        if (!info?.thumburl || !info.descriptionurl || !isSafeHttpUrl(info.thumburl) || !isSafeHttpUrl(info.descriptionurl)) continue;
        if (info.width && info.width < 200) continue;
        if (seenSourceUrls.has(info.descriptionurl)) continue;
        seenSourceUrls.add(info.descriptionurl);
        results.push({
          title: p.title.replace(/^File:/, "").replace(/\.[a-zA-Z0-9]+$/, "").replace(/_/g, " "),
          imageUrl: info.url && isSafeHttpUrl(info.url) ? info.url : info.thumburl,
          thumbUrl: info.thumburl,
          sourceUrl: info.descriptionurl,
          width: info.width,
          height: info.height,
          license: stripTags(info.extmetadata?.LicenseShortName?.value ?? "Wikimedia Commons"),
          author: stripTags(info.extmetadata?.Artist?.value ?? ""),
          provider: "Wikimedia Commons",
        });
        count++;
      }
      if (count > 0 && !providers.includes("Wikimedia Commons")) providers.push("Wikimedia Commons");
    } catch {
      // Return whatever succeeded
    }
  };

  await runCommonsSearch(plan.nativeKeywords || originalQuery, 14);
  if (results.length < 10 && plan.detectedLanguage === "bn" && plan.supplementaryEnQuery) {
    await runCommonsSearch(plan.supplementaryEnQuery, 14);
  }

  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, page, providers, results };
}

// ---------------------------------------------------------------------------
// Video Search (YouTube Data API -> Internet Archive Video)
// ---------------------------------------------------------------------------
export interface VideoResult {
  title: string;
  url: string;
  thumbUrl: string;
  channel: string;
  description: string;
  publishedAt?: string;
  provider: string;
}

export async function searchVideos(query: string, page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const results: VideoResult[] = [];
  const providers: string[] = [];
  const seenUrls = new Set<string>();

  const ytKey = process.env.YOUTUBE_API_KEY?.trim();
  if (ytKey) {
    try {
      const ytLangParam = plan.detectedLanguage === "bn" ? "&relevanceLanguage=bn" : "";
      const data = await fetchJsonWithTimeout<{
        items?: Array<{
          id?: { videoId?: string };
          snippet?: {
            title?: string;
            description?: string;
            channelTitle?: string;
            publishedAt?: string;
            thumbnails?: { high?: { url?: string }; medium?: { url?: string } };
          };
        }>;
      }>(
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=12&q=${encodeURIComponent(originalQuery)}${ytLangParam}&key=${encodeURIComponent(ytKey)}`
      );
      for (const item of data.items ?? []) {
        const videoId = item.id?.videoId;
        if (!videoId || !item.snippet?.title) continue;
        const url = `https://www.youtube.com/watch?v=${videoId}`;
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        results.push({
          title: stripTags(item.snippet.title),
          url,
          thumbUrl: item.snippet.thumbnails?.high?.url || item.snippet.thumbnails?.medium?.url || "",
          channel: item.snippet.channelTitle || "YouTube",
          description: stripTags(item.snippet.description ?? ""),
          publishedAt: item.snippet.publishedAt?.slice(0, 10),
          provider: "YouTube Data API",
        });
      }
      if ((data.items ?? []).length > 0) providers.push("YouTube Data API");
    } catch {
      // Fallback
    }
  }

  // Always augment/fallback with Internet Archive open-access videos
  const runArchiveVideoSearch = async (term: string) => {
    try {
      const ia = await fetchJsonWithTimeout<{
        response?: {
          docs?: Array<{
            identifier: string;
            title?: string;
            description?: string | string[];
            creator?: string | string[];
            publicdate?: string;
          }>;
        };
      }>(
        `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(${term}) AND mediatype:movies`)}&fl[]=identifier,title,description,creator,publicdate&rows=12&page=${page}&output=json`
      );
      const docs = ia.response?.docs ?? [];
      for (const d of docs) {
        if (!d.identifier || !d.title) continue;
        const url = `https://archive.org/details/${encodeURIComponent(d.identifier)}`;
        if (seenUrls.has(url)) continue;
        seenUrls.add(url);
        const desc = Array.isArray(d.description) ? d.description.join(" ") : d.description ?? "";
        const creator = Array.isArray(d.creator) ? d.creator[0] : d.creator ?? "Internet Archive";
        results.push({
          title: stripTags(d.title),
          url,
          thumbUrl: `https://archive.org/services/img/${encodeURIComponent(d.identifier)}`,
          channel: stripTags(creator || "Internet Archive"),
          description: stripTags(desc).slice(0, 220),
          publishedAt: d.publicdate ? d.publicdate.slice(0, 10) : undefined,
          provider: "Internet Archive",
        });
      }
      if (docs.length > 0 && !providers.includes("Internet Archive")) providers.push("Internet Archive");
    } catch {
      // Silent fallback
    }
  };

  await runArchiveVideoSearch(plan.nativeKeywords || originalQuery);
  if (results.length < 6 && plan.detectedLanguage === "bn" && plan.supplementaryEnQuery) {
    await runArchiveVideoSearch(plan.supplementaryEnQuery);
  }

  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, page, providers, results };
}

// ---------------------------------------------------------------------------
// News Search (GDELT DOC 2.0 + Real World RSS Feeds)
// ---------------------------------------------------------------------------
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

const TOPIC_RSS_FEEDS: Record<string, Array<{ name: string; url: string }>> = {
  world: [
    { name: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
    { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml" },
  ],
  technology: [
    { name: "BBC Technology", url: "https://feeds.bbci.co.uk/news/technology/rss.xml" },
    { name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index" },
  ],
  science: [
    { name: "BBC Science", url: "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml" },
    { name: "ScienceDaily", url: "https://www.sciencedaily.com/rss/top/science.xml" },
  ],
  business: [
    { name: "BBC Business", url: "https://feeds.bbci.co.uk/news/business/rss.xml" },
  ],
  education: [
    { name: "BBC Education", url: "https://feeds.bbci.co.uk/news/education/rss.xml" },
  ],
  politics: [
    { name: "BBC Politics", url: "https://feeds.bbci.co.uk/news/politics/rss.xml" },
  ],
};

function parseRssItems(xml: string, publisher: string, topic: string): NewsResult[] {
  const items: NewsResult[] = [];
  const itemRegex = /<item\b[\s\S]*?<\/item>/gi;
  const matches = xml.match(itemRegex) ?? [];
  for (const raw of matches.slice(0, 12)) {
    const title = raw.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "";
    const link = raw.match(/<link\b[^>]*>([\s\S]*?)<\/link>/i)?.[1] ?? "";
    const desc = raw.match(/<description\b[^>]*>([\s\S]*?)<\/description>/i)?.[1] ?? "";
    const pubDate = raw.match(/<pubDate\b[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1] ?? "";
    const imgMatch =
      raw.match(/<media:thumbnail[^>]+url=["']([^"']+)["']/i)?.[1] ||
      raw.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]+type=["']image/i)?.[1];
    const cleanUrl = stripTags(link);
    if (title && isSafeHttpUrl(cleanUrl)) {
      items.push({
        title: stripTags(title),
        url: cleanUrl,
        publisher,
        publishedAt: pubDate ? new Date(stripTags(pubDate)).toISOString().slice(0, 10) : "",
        snippet: stripTags(desc).slice(0, 220),
        imageUrl: imgMatch && isSafeHttpUrl(imgMatch) ? imgMatch : undefined,
        topic,
        provider: "World RSS",
      });
    }
  }
  return items;
}

export async function searchNews(params: { query?: string; topic?: string; country?: string; language?: string }) {
  const topic = (params.topic || "world").toLowerCase();
  const query = normalizeQueryUnicode(params.query ?? "");
  const plan = buildMultilingualSearchPlan(query, sanitizeSupportedLanguage(params.language));
  const isBangla = plan.detectedLanguage === "bn" || params.language === "bn";
  const cacheKey = `${topic}|${isBangla ? "bn" : "global"}|${query.toLowerCase()}|${(params.country ?? "").toLowerCase()}`;
  const cached = newsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const results: NewsResult[] = [];
  const providers: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: NewsResult) => {
    if (!isSafeHttpUrl(item.url) || seen.has(item.url)) return;
    seen.add(item.url);
    results.push(item);
  };

  const tasks: Array<Promise<void>> = [];

  // For Bengali queries or Bengali UI, always include live Bengali news feeds (BBC Bangla + Google News BD)
  if (isBangla) {
    const bnFeeds: Array<{ name: string; url: string; prefiltered?: boolean }> = query
      ? [
          {
            name: "Google News বাংলা",
            url: `https://news.google.com/rss/search?q=${encodeURIComponent(plan.nativeKeywords || query)}&hl=bn&gl=BD&ceid=BD:bn`,
            prefiltered: true,
          },
          { name: "BBC বাংলা", url: "https://feeds.bbci.co.uk/bengali/rss.xml" },
        ]
      : [
          { name: "BBC বাংলা", url: "https://feeds.bbci.co.uk/bengali/rss.xml" },
          { name: "Google News বাংলা", url: "https://news.google.com/rss?hl=bn&gl=BD&ceid=BD:bn" },
        ];

    for (const feed of bnFeeds) {
      tasks.push(
        fetchTextWithTimeout(feed.url, 4500)
          .then((xml) => {
            const parsed = parseRssItems(xml, feed.name, topic);
            const terms = (plan.nativeKeywords || query)
              .split(/\s+/)
              .map((t) => t.trim())
              .filter((t) => t.length >= 2);
            const filtered =
              !query || feed.prefiltered
                ? parsed
                : parsed.filter((i) =>
                    terms.some(
                      (term) =>
                        i.title.includes(term) ||
                        i.snippet.includes(term)
                    )
                  );
            for (const item of filtered) pushUnique(item);
            if (filtered.length > 0) providers.push(feed.name);
          })
          .catch(() => {})
      );
    }
  }

  // GDELT DOC 2.0 real-time global news search (use supplementary English query if Bengali query has one)
  const gdeltBaseQuery =
    plan.detectedLanguage === "bn" && plan.supplementaryEnQuery
      ? plan.supplementaryEnQuery
      : query;
  const gdeltQuery = gdeltBaseQuery
    ? `${gdeltBaseQuery}${params.country ? ` sourcecountry:${params.country}` : ""}`
    : topic === "world"
      ? "international OR global"
      : topic;

  if (Date.now() >= gdeltCooldownUntil) {
    tasks.push(
      fetchJsonWithTimeout<{
        articles?: Array<{
          url?: string;
          title?: string;
          seendate?: string;
          domain?: string;
          socialimage?: string;
        }>;
      }>(
        `https://api.gdeltproject.org/api/v2/doc/doc?query=${encodeURIComponent(gdeltQuery)}&mode=ArtList&maxrecords=18&sort=DateDesc&format=json`,
        {},
        2500
      )
        .then((gdelt) => {
          let count = 0;
          for (const a of gdelt.articles ?? []) {
            if (!a.title || !a.url) continue;
            let date = "";
            if (a.seendate && a.seendate.length >= 8) {
              date = `${a.seendate.slice(0, 4)}-${a.seendate.slice(4, 6)}-${a.seendate.slice(6, 8)}`;
            }
            pushUnique({
              title: stripTags(a.title),
              url: a.url,
              publisher: a.domain || domainOf(a.url),
              publishedAt: date,
              snippet: `Published by ${a.domain || domainOf(a.url)}. Click to read the original article.`,
              imageUrl: a.socialimage && isSafeHttpUrl(a.socialimage) ? a.socialimage : undefined,
              topic,
              provider: "GDELT Global News",
            });
            count++;
          }
          if (count > 0) providers.push("GDELT DOC 2.0");
        })
        .catch(() => {
          gdeltCooldownUntil = Date.now() + 3 * 60_000;
        })
    );
  }

  const feeds = TOPIC_RSS_FEEDS[topic] ?? TOPIC_RSS_FEEDS.world;
  const globalFilterTerm =
    plan.detectedLanguage === "bn" && plan.supplementaryEnQuery
      ? plan.supplementaryEnQuery.split(/\s+/)[0] || ""
      : query;
  for (const feed of feeds) {
    tasks.push(
      fetchTextWithTimeout(feed.url, 4500)
        .then((xml) => {
          const parsed = parseRssItems(xml, feed.name, topic);
          const filtered = query
            ? globalFilterTerm
              ? parsed.filter(
                  (i) =>
                    i.title.toLowerCase().includes(globalFilterTerm.toLowerCase()) ||
                    i.snippet.toLowerCase().includes(globalFilterTerm.toLowerCase())
                )
              : []
            : isBangla
              ? []
              : parsed;
          for (const item of filtered) pushUnique(item);
          if (filtered.length > 0) providers.push(feed.name);
        })
        .catch(() => {})
    );
  }

  await Promise.all(tasks);

  // Rank Bengali-script articles first when the user searched in Bengali
  if (isBangla) {
    results.sort((a, b) => {
      const aBn = hasBengaliScript(a.title) || a.provider.includes("বাংলা") ? 1 : 0;
      const bBn = hasBengaliScript(b.title) || b.provider.includes("বাংলা") ? 1 : 0;
      return bBn - aBn;
    });
  }

  const payload = { query, topic, providers: Array.from(new Set(providers)), results: results.slice(0, 24) };
  if (payload.results.length > 0) {
    newsCache.set(cacheKey, { expiresAt: Date.now() + 2 * 60_000, data: payload });
  }
  return payload;
}

// ---------------------------------------------------------------------------
// Academic Search (OpenAlex + Crossref)
// ---------------------------------------------------------------------------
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

function reconstructAbstract(inverted?: Record<string, number[]>): string {
  if (!inverted) return "";
  const words: string[] = [];
  for (const [word, positions] of Object.entries(inverted)) {
    for (const pos of positions) {
      if (pos < 80) words[pos] = word;
    }
  }
  return words.filter(Boolean).join(" ").trim();
}

export async function searchAcademic(query: string, page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const academicQuery =
    plan.detectedLanguage === "bn" && plan.supplementaryEnQuery
      ? plan.supplementaryEnQuery
      : originalQuery;
  const results: AcademicResult[] = [];
  const providers: string[] = [];
  let openAlexOk = false;

  await Promise.all([
    fetchJsonWithTimeout<{
      results?: Array<{
        title?: string;
        doi?: string;
        publication_year?: number;
        cited_by_count?: number;
        primary_location?: {
          landing_page_url?: string;
          pdf_url?: string;
          source?: { display_name?: string };
        };
        authorships?: Array<{ author?: { display_name?: string } }>;
        abstract_inverted_index?: Record<string, number[]>;
      }>;
    }>(
      `https://api.openalex.org/works?search=${encodeURIComponent(academicQuery)}&page=${page}&per-page=12&mailto=contact@iqraful.search`,
      {},
      4500
    )
      .then((data) => {
        for (const w of data.results ?? []) {
          const url = w.primary_location?.landing_page_url || w.doi || "";
          if (!w.title || !isSafeHttpUrl(url)) continue;
          results.push({
            title: stripTags(w.title),
            url,
            pdfUrl: w.primary_location?.pdf_url && isSafeHttpUrl(w.primary_location.pdf_url) ? w.primary_location.pdf_url : undefined,
            authors: (w.authorships ?? []).map((a) => a.author?.display_name ?? "").filter(Boolean).slice(0, 5),
            year: w.publication_year,
            venue: w.primary_location?.source?.display_name,
            citations: w.cited_by_count,
            abstract: reconstructAbstract(w.abstract_inverted_index),
            doi: w.doi,
            provider: "OpenAlex",
          });
        }
        if ((data.results ?? []).length > 0) {
          openAlexOk = true;
          providers.push("OpenAlex");
        }
      })
      .catch(() => {}),

    fetchJsonWithTimeout<{
      message?: {
        items?: Array<{
          title?: string[];
          URL?: string;
          DOI?: string;
          author?: Array<{ given?: string; family?: string }>;
          issued?: { "date-parts"?: number[][] };
          "container-title"?: string[];
          "is-referenced-by-count"?: number;
          abstract?: string;
        }>;
      };
    }>(
      `https://api.crossref.org/works?query=${encodeURIComponent(academicQuery)}&rows=8&offset=${(page - 1) * 8}&mailto=contact@iqraful.search`,
      {},
      4500
    )
      .then((data) => {
        for (const item of data.message?.items ?? []) {
          const title = item.title?.[0];
          const url = item.URL || (item.DOI ? `https://doi.org/${item.DOI}` : "");
          if (!title || !isSafeHttpUrl(url)) continue;
          results.push({
            title: stripTags(title),
            url,
            authors: (item.author ?? []).map((a) => [a.given, a.family].filter(Boolean).join(" ")).slice(0, 5),
            year: item.issued?.["date-parts"]?.[0]?.[0],
            venue: item["container-title"]?.[0],
            citations: item["is-referenced-by-count"],
            abstract: stripTags(item.abstract ?? "").slice(0, 280),
            doi: item.DOI,
            provider: "Crossref",
          });
        }
        if ((data.message?.items ?? []).length > 0) providers.push("Crossref");
      })
      .catch(() => {}),
  ]);

  // Augment with open-access arXiv papers if OpenAlex is rate-limited (429) or returned no records
  if (!openAlexOk) {
    try {
      const xml = await fetchTextWithTimeout(
        `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(academicQuery)}&start=${(page - 1) * 8}&max_results=8`,
        6000
      );
      const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
      for (const entry of entries) {
        const title = stripTags(entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "");
        const summary = stripTags(entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] ?? "");
        const idUrl = stripTags(entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1] ?? "");
        const published = Number(stripTags(entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1] ?? "").slice(0, 4)) || undefined;
        const authors = Array.from(entry.matchAll(/<name>([\s\S]*?)<\/name>/gi))
          .map((m) => stripTags(m[1]))
          .slice(0, 5);
        const pdfUrl = idUrl.replace("/abs/", "/pdf/");
        if (title && isSafeHttpUrl(idUrl)) {
          results.push({
            title,
            url: idUrl,
            pdfUrl: isSafeHttpUrl(pdfUrl) ? pdfUrl : undefined,
            authors,
            year: published,
            venue: "arXiv Preprint",
            abstract: summary.slice(0, 280),
            provider: "arXiv",
          });
        }
      }
      if (entries.length > 0) providers.push("arXiv");
    } catch {
      // Keep Crossref results
    }
  }

  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, page, providers, results };
}

// ---------------------------------------------------------------------------
// Books & PDF Search (Open Library + Internet Archive Texts + arXiv)
// ---------------------------------------------------------------------------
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

export async function searchBooksAndPdf(query: string, mode: "books" | "pdf", page = 1, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const nativeTerm = plan.nativeKeywords || originalQuery;
  const globalTerm =
    plan.detectedLanguage === "bn" && plan.supplementaryEnQuery
      ? plan.supplementaryEnQuery
      : originalQuery;
  const results: BookPdfResult[] = [];
  const providers: string[] = [];
  const seenUrls = new Set<string>();

  const pushBook = (item: BookPdfResult) => {
    if (seenUrls.has(item.url)) return;
    seenUrls.add(item.url);
    results.push(item);
  };

  const queryOpenLibrary = async (term: string, extraParam = "") => {
    try {
      const ol = await fetchJsonWithTimeout<{
        docs?: Array<{
          title?: string;
          key?: string;
          author_name?: string[];
          first_publish_year?: number;
          isbn?: string[];
          cover_i?: number;
          subject?: string[];
        }>;
      }>(`https://openlibrary.org/search.json?q=${encodeURIComponent(term)}${extraParam}&page=${page}&limit=12`, {}, 4500);

      for (const d of ol.docs ?? []) {
        if (!d.title || !d.key) continue;
        pushBook({
          title: d.title,
          url: `https://openlibrary.org${d.key}`,
          authors: (d.author_name ?? []).slice(0, 4),
          year: d.first_publish_year ? String(d.first_publish_year) : undefined,
          isbn: d.isbn?.[0],
          coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined,
          format: "book",
          description: d.subject?.slice(0, 4).join(" · ") || "Cataloged in Open Library.",
          provider: "Open Library",
        });
      }
      if ((ol.docs ?? []).length > 0 && !providers.includes("Open Library")) providers.push("Open Library");
    } catch {
      // Fallback
    }
  };

  const runArxivSearch = async () => {
    try {
      const xml = await fetchTextWithTimeout(
        `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(globalTerm)}&start=${(page - 1) * 10}&max_results=10`,
        4500
      );
      const entries = xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
      for (const entry of entries) {
        const title = stripTags(entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] ?? "");
        const summary = stripTags(entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] ?? "");
        const idUrl = stripTags(entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1] ?? "");
        const published = stripTags(entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1] ?? "").slice(0, 4);
        const authors = Array.from(entry.matchAll(/<name>([\s\S]*?)<\/name>/gi))
          .map((m) => stripTags(m[1]))
          .slice(0, 4);
        const pdfUrl = idUrl.replace("/abs/", "/pdf/");
        if (title && isSafeHttpUrl(pdfUrl)) {
          pushBook({
            title,
            url: pdfUrl,
            authors,
            year: published,
            format: "pdf",
            description: summary.slice(0, 240),
            provider: "arXiv PDF",
          });
        }
      }
      if (entries.length > 0 && !providers.includes("arXiv")) providers.push("arXiv");
    } catch {
      // Silent
    }
  };

  // Internet Archive Texts/PDFs (include native Bengali search first when applicable)
  const runArchiveTextSearch = async (term: string) => {
    try {
      const ia = await fetchJsonWithTimeout<{
        response?: {
          docs?: Array<{
            identifier: string;
            title?: string;
            creator?: string | string[];
            year?: string | number;
            description?: string | string[];
          }>;
        };
      }>(
        `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(${term}) AND mediatype:texts AND format:PDF`)}&fl[]=identifier,title,creator,year,description&rows=10&page=${page}&output=json`,
        {},
        4500
      );
      const docs = ia.response?.docs ?? [];
      for (const d of docs) {
        if (!d.identifier || !d.title) continue;
        const authors = Array.isArray(d.creator) ? d.creator.slice(0, 3) : d.creator ? [d.creator] : [];
        const desc = Array.isArray(d.description) ? d.description.join(" ") : d.description ?? "";
        pushBook({
          title: stripTags(d.title),
          url: `https://archive.org/details/${encodeURIComponent(d.identifier)}`,
          authors: authors.map(stripTags),
          year: d.year ? String(d.year) : undefined,
          format: "pdf",
          description: stripTags(desc).slice(0, 220) || "Public document available on Internet Archive.",
          provider: "Internet Archive",
        });
      }
      if (docs.length > 0 && !providers.includes("Internet Archive")) providers.push("Internet Archive");
    } catch {
      // Silent
    }
  };

  const parallelTasks: Array<Promise<void>> = [];

  if (mode === "books") {
    if (plan.detectedLanguage === "bn") {
      const olBnTerm = nativeTerm === "বই" ? "bengali" : nativeTerm;
      parallelTasks.push(queryOpenLibrary(olBnTerm, nativeTerm === "বই" ? "&language=ben" : ""));
      parallelTasks.push(
        plan.supplementaryEnQuery && plan.supplementaryEnQuery !== "books"
          ? queryOpenLibrary(plan.supplementaryEnQuery)
          : queryOpenLibrary("language:ben")
      );
    } else {
      parallelTasks.push(queryOpenLibrary(originalQuery));
    }
  }

  // Run arXiv and Internet Archive concurrently so a slow Open Library response never stalls results
  parallelTasks.push(runArxivSearch());
  if (plan.detectedLanguage === "bn") {
    parallelTasks.push(runArchiveTextSearch(nativeTerm === "বই" ? "language:ben" : nativeTerm));
    if (plan.supplementaryEnQuery && plan.supplementaryEnQuery !== "books") {
      parallelTasks.push(runArchiveTextSearch(plan.supplementaryEnQuery));
    }
  } else {
    parallelTasks.push(runArchiveTextSearch(originalQuery));
  }

  await Promise.all(parallelTasks);

  return { query: originalQuery, detectedLanguage: plan.detectedLanguage, mode, page, providers, results };
}

// ---------------------------------------------------------------------------
// Maps & Places (OpenStreetMap Nominatim)
// ---------------------------------------------------------------------------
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

export async function searchMaps(query: string, language = "en") {
  const originalQuery = normalizeQueryUnicode(query);
  const plan = buildMultilingualSearchPlan(originalQuery, sanitizeSupportedLanguage(language));
  const acceptLang = plan.detectedLanguage === "bn" ? "bn,en" : plan.detectedLanguage;
  const data = await fetchJsonWithTimeout<
    Array<{
      place_id: number;
      display_name: string;
      name?: string;
      lat: string;
      lon: string;
      type?: string;
      class?: string;
      osm_type?: string;
      osm_id?: number;
    }>
  >(
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(originalQuery)}&format=jsonv2&limit=12&addressdetails=1&accept-language=${encodeURIComponent(acceptLang)}`
  );

  const results: MapPlaceResult[] = (data ?? []).map((p) => ({
    placeId: String(p.place_id),
    name: p.name || p.display_name.split(",")[0],
    displayName: p.display_name,
    lat: Number(p.lat),
    lon: Number(p.lon),
    type: p.type || "place",
    category: p.class || "location",
    osmUrl: `https://www.openstreetmap.org/?mlat=${encodeURIComponent(p.lat)}&mlon=${encodeURIComponent(p.lon)}#map=14/${encodeURIComponent(p.lat)}/${encodeURIComponent(p.lon)}`,
  }));

  return {
    query: originalQuery,
    detectedLanguage: plan.detectedLanguage,
    providers: ["OpenStreetMap Nominatim"],
    results,
  };
}

// ---------------------------------------------------------------------------
// Shopping Search (SerpAPI if configured, else Gemini Grounded Product Discovery)
// ---------------------------------------------------------------------------
export interface ShoppingProduct {
  title: string;
  url: string;
  merchant: string;
  price?: string;
  imageUrl?: string;
  description: string;
  provider: string;
}

export async function searchShopping(query: string, language = "en", includeAi = false) {
  const products: ShoppingProduct[] = [];
  const providers: string[] = [];
  let summary = "";

  const serpKey = getSerpApiKey();
  if (serpKey) {
    try {
      const data = await fetchJsonWithTimeout<{
        shopping_results?: Array<{
          title?: string;
          link?: string;
          product_link?: string;
          source?: string;
          price?: string;
          thumbnail?: string;
        }>;
      }>(
        `https://serpapi.com/search.json?engine=google_shopping&q=${encodeURIComponent(query)}&api_key=${encodeURIComponent(serpKey)}`
      );
      for (const item of (data.shopping_results ?? []).slice(0, 16)) {
        const url = item.link || item.product_link || "";
        if (!item.title || !isSafeHttpUrl(url)) continue;
        products.push({
          title: item.title,
          url,
          merchant: item.source || domainOf(url),
          price: item.price,
          imageUrl: item.thumbnail && isSafeHttpUrl(item.thumbnail) ? item.thumbnail : undefined,
          description: `Sold by ${item.source || domainOf(url)}.`,
          provider: "SerpAPI Shopping",
        });
      }
      if (products.length > 0) providers.push("SerpAPI Shopping");
    } catch {
      // Fallback
    }
  }

  // Do not silently invoke Gemini generation on Shopping searches when SerpAPI returns empty;
  // only invoke if the user explicitly opts in via AI Search.
  if (products.length === 0 && !serpKey && isGeminiConfigured() && !isGeminiInQuotaCooldown() && includeAi) {
    try {
      const grounded = await withTimeout(runGroundedShoppingSearch(query, language), 6000);
      summary = grounded.summary;
      for (const c of grounded.citations) {
        products.push({
          title: c.title,
          url: c.url,
          merchant: c.domain,
          description: "Verified retailer or product page discovered via live grounded search. Visit the merchant link for current pricing and stock.",
          provider: "Gemini Grounded Shopping",
        });
      }
      if (grounded.citations.length > 0 || summary) providers.push("Gemini Google Search Grounding");
    } catch (err) {
      handleGeminiError(err, "shopping_grounding");
    }
  }

  return {
    query,
    providers,
    summary,
    products,
    requiresMerchantKey: !serpKey,
  };
}

// ---------------------------------------------------------------------------
// Live Trending Topics (Wikipedia Featured / Most Read + GDELT World News)
// ---------------------------------------------------------------------------
async function refreshTrendingTopics(): Promise<TrendingPayload> {
  if (trendingInFlight) return trendingInFlight;

  trendingInFlight = (async () => {
    const trends: Array<{ title: string; subtitle: string; category: "web" | "news"; url?: string }> = [];
    const newsPreview: NewsResult[] = [];

    const today = new Date();
    const yesterday = new Date(today.getTime() - 86400000);
    const yyyy = yesterday.getUTCFullYear();
    const mm = String(yesterday.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(yesterday.getUTCDate()).padStart(2, "0");

    await Promise.all([
      fetchJsonWithTimeout<{
        mostread?: {
          articles?: Array<{
            title?: string;
            normalizedtitle?: string;
            description?: string;
            content_urls?: { desktop?: { page?: string } };
          }>;
        };
      }>(`https://en.wikipedia.org/api/rest_v1/feed/featured/${yyyy}/${mm}/${dd}`, {}, 4000)
        .then((data) => {
          const list = data.mostread?.articles ?? [];
          for (const a of list.slice(0, 12)) {
            const title = a.normalizedtitle || a.title?.replace(/_/g, " ") || "";
            if (!title || title.startsWith("Main Page") || title.startsWith("Special:")) continue;
            const url = a.content_urls?.desktop?.page;
            trends.push({
              title,
              subtitle: a.description || "Most read on Wikipedia",
              category: "web",
              url: url && isSafeHttpUrl(url) ? url : undefined,
            });
            if (trends.length >= 8) break;
          }
        })
        .catch(() => {}),

      searchNews({ topic: "technology" })
        .then((n) => {
          newsPreview.push(...n.results.slice(0, 6));
        })
        .catch(() => {}),
    ]);

    const payload: TrendingPayload = { trends, latestNews: newsPreview };
    if (trends.length > 0 || newsPreview.length > 0) {
      trendingCache = { expiresAt: Date.now() + 5 * 60_000, data: payload };
    }
    return payload;
  })();

  try {
    return await trendingInFlight;
  } finally {
    trendingInFlight = null;
  }
}

export async function getTrendingTopics(): Promise<TrendingPayload> {
  if (trendingCache) {
    if (trendingCache.expiresAt > Date.now()) {
      return trendingCache.data;
    }
    // Serve stale immediately while refreshing once in the background
    void refreshTrendingTopics().catch(() => {});
    return trendingCache.data;
  }
  return refreshTrendingTopics();
}
