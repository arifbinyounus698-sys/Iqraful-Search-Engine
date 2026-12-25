import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Bookmark,
  BookOpen,
  ExternalLink,
  FileText,
  Globe,
  GraduationCap,
  Image as ImageIcon,
  Loader2,
  MapPin,
  Newspaper,
  ShoppingBag,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Video,
  X,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import type { TranslationPack } from "../lib/i18n";
import type {
  AcademicResult,
  AiMode,
  BookPdfResult,
  ImageResult,
  MapPlaceResult,
  NewsResult,
  SearchCategory,
  ShoppingProduct,
  SupportedLanguage,
  UserProfile,
  VideoResult,
  WebResult,
} from "../types/search";
import type { PdfViewerDocument } from "./PdfViewerModal";
import { SearchBar } from "./SearchBar";

const AiSearchPanel = lazy(() =>
  import("./AiSearchPanel").then((m) => ({ default: m.AiSearchPanel }))
);
const MapResults = lazy(() =>
  import("./MapResults").then((m) => ({ default: m.MapResults }))
);
const PdfViewerModal = lazy(() =>
  import("./PdfViewerModal").then((m) => ({ default: m.PdfViewerModal }))
);
const MarkdownContent = lazy(() =>
  import("./MarkdownContent").then((m) => ({ default: m.MarkdownContent }))
);

interface ResultsViewProps {
  query: string;
  category: SearchCategory;
  aiMode?: AiMode;
  language: SupportedLanguage;
  t: TranslationPack;
  user: UserProfile | null;
  onQueryChange: (q: string) => void;
  onSearch: (q: string, category?: SearchCategory) => void;
  onCategoryChange: (cat: SearchCategory) => void;
  onRequireAuth: () => void;
  onBookmark: (item: { title: string; url: string; snippet?: string; category?: string; sourceName?: string }) => void;
  onSaveSearch: (label: string, query: string, category: SearchCategory) => void;
  onOpenLiveVoice?: () => void;
}

const TABS: Array<{ id: SearchCategory; icon: typeof Globe; color: string }> = [
  { id: "web", icon: Globe, color: "text-blue-600 dark:text-cyan-300" },
  { id: "ai", icon: Sparkles, color: "text-violet-600 dark:text-violet-300" },
  { id: "images", icon: ImageIcon, color: "text-indigo-600 dark:text-indigo-300" },
  { id: "videos", icon: Video, color: "text-rose-600 dark:text-rose-300" },
  { id: "news", icon: Newspaper, color: "text-sky-600 dark:text-sky-300" },
  { id: "maps", icon: MapPin, color: "text-red-500 dark:text-rose-300" },
  { id: "academic", icon: GraduationCap, color: "text-purple-600 dark:text-purple-300" },
  { id: "books", icon: BookOpen, color: "text-blue-700 dark:text-blue-300" },
  { id: "pdf", icon: FileText, color: "text-rose-600 dark:text-rose-300" },
  { id: "shopping", icon: ShoppingBag, color: "text-amber-600 dark:text-amber-300" },
];

const NEWS_TOPICS = ["world", "technology", "science", "education", "business", "politics"];

export function ResultsView({
  query,
  category,
  aiMode = "overview",
  language,
  t,
  user,
  onQueryChange,
  onSearch,
  onCategoryChange,
  onRequireAuth,
  onBookmark,
  onSaveSearch,
  onOpenLiveVoice,
}: ResultsViewProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [providers, setProviders] = useState<string[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(true);

  const [domainFilter, setDomainFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [newsTopic, setNewsTopic] = useState("world");

  const [webResults, setWebResults] = useState<WebResult[]>([]);
  const [webOverview, setWebOverview] = useState<string | undefined>(undefined);
  const [relatedSearches, setRelatedSearches] = useState<string[]>([]);
  const [imageResults, setImageResults] = useState<ImageResult[]>([]);
  const [previewImage, setPreviewImage] = useState<ImageResult | null>(null);
  const [videoResults, setVideoResults] = useState<VideoResult[]>([]);
  const [newsResults, setNewsResults] = useState<NewsResult[]>([]);
  const [academicResults, setAcademicResults] = useState<AcademicResult[]>([]);
  const [bookPdfResults, setBookPdfResults] = useState<BookPdfResult[]>([]);
  const [mapResults, setMapResults] = useState<MapPlaceResult[]>([]);
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [shoppingResults, setShoppingResults] = useState<ShoppingProduct[]>([]);
  const [shoppingSummary, setShoppingSummary] = useState("");
  const [shoppingNeedsKey, setShoppingNeedsKey] = useState(false);

  const [newsSummaryModal, setNewsSummaryModal] = useState<{ title: string; text: string; loading: boolean } | null>(null);
  const [activePdf, setActivePdf] = useState<PdfViewerDocument | null>(null);
  const [feedbackSent, setFeedbackSent] = useState(false);
  const activeAbortRef = useRef<AbortController | null>(null);

  const loadResults = async (targetPage = 1, append = false) => {
    if (category === "ai") return;
    if (category !== "news" && !query.trim()) {
      activeAbortRef.current?.abort();
      setProviders([]);
      setError(null);
      return;
    }

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const { signal } = controller;

    setLoading(true);
    setError(null);
    if (!append) setFeedbackSent(false);

    try {
      const q = encodeURIComponent(query.trim());
      if (category === "web") {
        const res = await apiFetch<{
          results: WebResult[];
          providers: string[];
          aiOverview?: string;
          relatedSearches?: string[];
        }>(
          `/api/search/web?q=${q}&lang=${language}&page=${targetPage}&domain=${encodeURIComponent(domainFilter)}&date=${encodeURIComponent(dateFilter)}`,
          { signal }
        );
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        setWebOverview(res.aiOverview);
        setRelatedSearches(res.relatedSearches ?? []);
        setWebResults((prev) => (append ? [...prev, ...(res.results ?? [])] : res.results ?? []));
        setHasMore((res.results?.length ?? 0) >= 6 && targetPage < 5);
      } else if (category === "images") {
        const res = await apiFetch<{ results: ImageResult[]; providers: string[] }>(
          `/api/search/images?q=${q}&page=${targetPage}&lang=${language}`,
          { signal }
        );
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        setImageResults((prev) => (append ? [...prev, ...(res.results ?? [])] : res.results ?? []));
        setHasMore((res.results?.length ?? 0) >= 6 && targetPage < 5);
      } else if (category === "videos") {
        const res = await apiFetch<{ results: VideoResult[]; providers: string[] }>(
          `/api/search/videos?q=${q}&page=${targetPage}&lang=${language}`,
          { signal }
        );
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        setVideoResults((prev) => (append ? [...prev, ...(res.results ?? [])] : res.results ?? []));
        setHasMore((res.results?.length ?? 0) >= 6 && targetPage < 5);
      } else if (category === "news") {
        const res = await apiFetch<{ results: NewsResult[]; providers: string[] }>(
          `/api/search/news?q=${q}&topic=${encodeURIComponent(newsTopic)}&lang=${language}`,
          { signal }
        );
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        setNewsResults(res.results ?? []);
        setHasMore(false);
      } else if (category === "academic") {
        const res = await apiFetch<{ results: AcademicResult[]; providers: string[] }>(
          `/api/search/academic?q=${q}&page=${targetPage}&lang=${language}`,
          { signal }
        );
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        setAcademicResults((prev) => (append ? [...prev, ...(res.results ?? [])] : res.results ?? []));
        setHasMore((res.results?.length ?? 0) >= 6 && targetPage < 5);
      } else if (category === "books" || category === "pdf") {
        const res = await apiFetch<{ results: BookPdfResult[]; providers: string[] }>(
          `/api/search/${category}?q=${q}&page=${targetPage}&lang=${language}`,
          { signal }
        );
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        setBookPdfResults((prev) => (append ? [...prev, ...(res.results ?? [])] : res.results ?? []));
        setHasMore((res.results?.length ?? 0) >= 6 && targetPage < 5);
      } else if (category === "maps") {
        const res = await apiFetch<{ results: MapPlaceResult[]; providers: string[] }>(
          `/api/search/maps?q=${q}&lang=${language}`,
          { signal }
        );
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        const places = res.results ?? [];
        setMapResults(places);
        setSelectedPlaceId(places[0]?.placeId ?? null);
      } else if (category === "shopping") {
        const res = await apiFetch<{
          products: ShoppingProduct[];
          summary: string;
          providers: string[];
          requiresMerchantKey: boolean;
        }>(`/api/search/shopping?q=${q}&lang=${language}`, { signal });
        if (signal.aborted) return;
        setProviders(res.providers ?? []);
        setShoppingResults(res.products ?? []);
        setShoppingSummary(res.summary ?? "");
        setShoppingNeedsKey(Boolean(res.requiresMerchantKey));
      }
    } catch (err) {
      if ((err as Error).name === "AbortError" || signal.aborted) return;
      setError((err as Error).message || "Search failed. Please try again.");
    } finally {
      if (activeAbortRef.current === controller) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    setPage(1);
    void loadResults(1, false);
    return () => {
      activeAbortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, category, language, newsTopic, dateFilter]);

  const summarizeNewsArticle = async (article: NewsResult) => {
    setNewsSummaryModal({ title: article.title, text: "", loading: true });
    const isBnArticle = /[\u0980-\u09FF]/.test(article.title) || /[\u0980-\u09FF]/.test(query);
    const effectiveLang = isBnArticle ? "bn" : language;
    try {
      const res = await apiFetch<{ answer: string }>("/api/ai/search", {
        method: "POST",
        body: JSON.stringify({
          query: isBnArticle
            ? `এই সংবাদটি শুধুমাত্র যাচাইকৃত তথ্যের ভিত্তিতে সংক্ষেপে বাংলায় সারসংক্ষেপ করুন: "${article.title}" (${article.publisher}).`
            : `Summarize this news article concisely using only verified information available: "${article.title}" (${article.publisher}).`,
          mode: "summarize",
          language: effectiveLang,
          targetUrl: article.url,
        }),
      });
      setNewsSummaryModal({ title: article.title, text: res.answer, loading: false });
    } catch (err) {
      setNewsSummaryModal({ title: article.title, text: (err as Error).message, loading: false });
    }
  };

  const sendResultFeedback = async (rating: "helpful" | "not_helpful") => {
    try {
      await apiFetch("/api/feedback", {
        method: "POST",
        body: JSON.stringify({ query: query || newsTopic, category, rating }),
      });
      setFeedbackSent(true);
    } catch {
      // Ignore
    }
  };

  const canLoadMore =
    !loading &&
    hasMore &&
    ["web", "images", "videos", "academic", "books", "pdf"].includes(category) &&
    ((category === "web" && webResults.length > 0) ||
      (category === "images" && imageResults.length > 0) ||
      (category === "videos" && videoResults.length > 0) ||
      (category === "academic" && academicResults.length > 0) ||
      ((category === "books" || category === "pdf") && bookPdfResults.length > 0));

  return (
    <div className="mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-8 py-5 space-y-5">
      {/* Compact Pill Search Bar */}
      <div className="max-w-4xl">
        <SearchBar
          query={query}
          onQueryChange={onQueryChange}
          onSearch={onSearch}
          language={language}
          t={t}
          compact
          defaultCategory={category}
        />
      </div>

      {/* Frosted Glass Category Bar */}
      <div className="iq-card rounded-2xl p-1.5 flex items-center gap-1 overflow-x-auto">
        {TABS.map(({ id, icon: Icon, color }) => (
          <button
            key={id}
            type="button"
            onClick={() => onCategoryChange(id)}
            className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs sm:text-[13px] font-bold whitespace-nowrap shrink-0 transition-all ${
              category === id
                ? "iq-ai-btn text-white shadow-md"
                : "text-[#0c1d52] hover:bg-blue-50 dark:text-slate-200 dark:hover:bg-white/10"
            }`}
          >
            <Icon className={`h-4 w-4 ${category === id ? "text-white" : color}`} />
            <span>{t.categories[id]}</span>
          </button>
        ))}
      </div>

      {/* Provider Attribution + Save Search Bar */}
      {category !== "ai" && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-medium text-[#1b2f6e] dark:text-slate-300">
          <div className="flex flex-wrap items-center gap-2">
            <span>{t.categories[category]}</span>
            {providers.length > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span>Sources: {providers.join(", ")}</span>
              </>
            )}
          </div>
          {query.trim() && (
            <button
              type="button"
              onClick={() => (user ? onSaveSearch(query.trim(), query.trim(), category) : onRequireAuth())}
              className="iq-card flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold text-[#0e329f] dark:text-cyan-200 hover:brightness-105 whitespace-nowrap"
            >
              <Bookmark className="h-3.5 w-3.5 text-blue-600 dark:text-cyan-400" />
              <span>Save Search</span>
            </button>
          )}
        </div>
      )}

      {/* Web Filters */}
      {category === "web" && query.trim() && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            placeholder="Filter domain (e.g. wikipedia.org)"
            className="h-9 rounded-full border border-white/80 dark:border-white/20 bg-white/90 dark:bg-[#0d1638] px-4 text-xs font-medium text-[#0c1d52] dark:text-white shadow-sm focus:outline-none focus:border-blue-500"
          />
          <select
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="h-9 rounded-full border border-white/80 dark:border-white/20 bg-white/90 dark:bg-[#0d1638] px-4 text-xs font-medium text-[#0c1d52] dark:text-white shadow-sm"
            aria-label="Date filter"
          >
            <option value="">Any time</option>
            <option value="day">Past 24 hours</option>
            <option value="week">Past week</option>
            <option value="month">Past month</option>
          </select>
          <button
            type="button"
            onClick={() => void loadResults(1, false)}
            className="iq-signin-btn h-9 rounded-full px-4 text-xs font-bold text-white"
          >
            Apply
          </button>
        </div>
      )}

      {/* News Topic Selector */}
      {category === "news" && (
        <div className="flex flex-wrap items-center gap-1.5">
          {NEWS_TOPICS.map((topic) => (
            <button
              key={topic}
              type="button"
              onClick={() => setNewsTopic(topic)}
              className={`rounded-full px-4 py-1.5 text-xs font-bold capitalize transition-all ${
                newsTopic === topic
                  ? "iq-ai-btn text-white"
                  : "iq-card text-[#0c2b8f] dark:text-slate-200 hover:bg-white"
              }`}
            >
              {topic}
            </button>
          ))}
        </div>
      )}

      {/* AI Search Mode */}
      {category === "ai" && (
        <Suspense
          fallback={
            <div className="iq-card flex items-center gap-3 rounded-2xl p-6 text-sm font-medium text-[#0c2b8f] dark:text-slate-200">
              <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-cyan-400" />
              <span>Loading AI Search...</span>
            </div>
          }
        >
          <AiSearchPanel
            initialQuery={query}
            initialMode={aiMode}
            language={language}
            user={user}
            onRequireAuth={onRequireAuth}
            onBookmark={onBookmark}
            onOpenLiveVoice={onOpenLiveVoice}
          />
        </Suspense>
      )}

      {/* Loading & Error */}
      {category !== "ai" && loading && page === 1 && (
        <div className="iq-card iq-fade-in flex items-center gap-3 rounded-2xl p-6 text-sm font-medium text-[#0c2b8f] dark:text-slate-200">
          <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-cyan-400" />
          <span>Searching live global sources...</span>
        </div>
      )}

      {category !== "ai" && error && (
        <div className="iq-fade-in rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50/95 dark:bg-rose-950/50 p-5 text-sm font-medium text-rose-700 dark:text-rose-200">
          {error}
        </div>
      )}

      {category !== "ai" && category !== "news" && !query.trim() && !loading && (
        <div key={`empty-${category}`} className="iq-card iq-fade-in rounded-2xl p-10 text-center space-y-2">
          <h3 className="font-display text-xl font-extrabold text-[#0c2b8f] dark:text-white">
            Search {t.categories[category]}
          </h3>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Enter a keyword above to retrieve real, live results from connected open and configured providers.
          </p>
        </div>
      )}

      {/* WEB RESULTS */}
      {category === "web" && !loading && query.trim() && (
        <div key={`web-${query}`} className="iq-fade-in grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-8 space-y-4">
            {webOverview && (
              <div className="iq-card iq-result-card rounded-2xl overflow-hidden">
                <div className="iq-assistant-header flex items-center justify-between gap-2 px-4 py-2 text-white">
                  <span className="flex items-center gap-1.5 text-xs font-bold">
                    <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                    <span>Quick AI Overview</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => onCategoryChange("ai")}
                    className="rounded-full bg-white/25 hover:bg-white/35 px-3 py-0.5 text-[11px] font-bold text-white"
                  >
                    Open full AI Search
                  </button>
                </div>
                <p className="p-4 text-sm leading-relaxed text-[#0c1d52] dark:text-slate-100">{webOverview}</p>
              </div>
            )}

            {webResults.length === 0 ? (
              <p className="iq-card iq-fade-in rounded-2xl p-6 text-sm text-slate-600 dark:text-slate-300">No web results found for this query.</p>
            ) : (
              <div className="iq-stagger space-y-3.5">
                {webResults.map((r) => (
                  <article key={r.url} className="iq-card rounded-2xl p-5 space-y-1.5 hover:-translate-y-0.5 transition-all duration-200">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 min-w-0">
                        <span className="truncate font-semibold text-[#0e329f] dark:text-cyan-300">{r.domain}</span>
                        {r.publishedAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums shrink-0">{r.publishedAt}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="shrink-0">{r.source}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          user
                            ? onBookmark({ title: r.title, url: r.url, snippet: r.snippet, category: "web", sourceName: r.domain })
                            : onRequireAuth()
                        }
                        className="p-1 text-slate-400 hover:text-blue-600 dark:hover:text-cyan-400 shrink-0"
                        title="Bookmark"
                        aria-label={`Bookmark ${r.title}`}
                      >
                        <Bookmark className="h-4 w-4" />
                      </button>
                    </div>
                    <a
                      href={r.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block font-display text-lg font-bold text-[#1437c4] dark:text-sky-300 hover:underline leading-snug"
                    >
                      {r.title}
                    </a>
                    <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300">{r.snippet}</p>
                  </article>
                ))}
              </div>
            )}
          </div>

          <aside className="lg:col-span-4 space-y-4">
            {relatedSearches.length > 0 && (
              <div className="iq-card iq-result-card rounded-2xl overflow-hidden">
                <div className="iq-features-header px-4 py-2.5 text-white">
                  <h3 className="font-display text-sm font-bold">Related Searches</h3>
                </div>
                <div className="iq-stagger p-3 space-y-1.5">
                  {relatedSearches.map((rel) => (
                    <button
                      key={rel}
                      type="button"
                      onClick={() => onSearch(rel, "web")}
                      className="iq-tile w-full rounded-xl px-3.5 py-2 text-start text-xs font-bold text-[#0e329f] dark:text-sky-200 transition-colors"
                    >
                      {rel}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </aside>
        </div>
      )}

      {/* IMAGE RESULTS */}
      {category === "images" && imageResults.length > 0 && (
        <div key={`images-${query}`} className="iq-fade-in iq-stagger grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
          {imageResults.map((img, i) => (
            <button
              key={`${img.sourceUrl}-${i}`}
              type="button"
              onClick={() => setPreviewImage(img)}
              className="iq-card group overflow-hidden rounded-2xl text-start hover:-translate-y-0.5 transition-all duration-200"
            >
              <div className="aspect-[4/3] w-full overflow-hidden bg-blue-100/60 dark:bg-slate-900">
                <img
                  src={img.thumbUrl}
                  alt={img.title}
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                />
              </div>
              <div className="p-3 space-y-0.5">
                <p className="text-xs font-bold text-[#0c1d52] dark:text-white truncate">{img.title}</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  {img.provider}
                  {img.width && img.height ? ` · ${img.width}×${img.height}` : ""}
                </p>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* VIDEO RESULTS */}
      {category === "videos" && videoResults.length > 0 && (
        <div key={`videos-${query}`} className="iq-fade-in iq-stagger grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {videoResults.map((vid) => (
            <a
              key={vid.url}
              href={vid.url}
              target="_blank"
              rel="noopener noreferrer"
              className="iq-card group overflow-hidden rounded-2xl hover:-translate-y-0.5 transition-all duration-200 flex flex-col"
            >
              <div className="aspect-video bg-slate-900 overflow-hidden relative">
                {vid.thumbUrl ? (
                  <img
                    src={vid.thumbUrl}
                    alt={vid.title}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover group-hover:scale-105 transition-transform duration-300"
                  />
                ) : (
                  <div className="h-full w-full flex items-center justify-center text-slate-400">
                    <Video className="h-8 w-8" />
                  </div>
                )}
              </div>
              <div className="p-4 flex-1 flex flex-col justify-between space-y-2">
                <div className="space-y-1">
                  <h3 className="font-display text-sm font-bold text-[#0c1d52] dark:text-white line-clamp-2 group-hover:text-blue-700 dark:group-hover:text-cyan-300">
                    {vid.title}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {vid.channel}
                    {vid.publishedAt ? ` · ${vid.publishedAt}` : ""}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">{vid.description}</p>
                </div>
                <span className="text-xs font-bold text-blue-600 dark:text-cyan-400 flex items-center gap-1">
                  Watch on {vid.provider} <ExternalLink className="h-3 w-3" />
                </span>
              </div>
            </a>
          ))}
        </div>
      )}

      {/* NEWS RESULTS */}
      {category === "news" && newsResults.length > 0 && (
        <div key={`news-${newsTopic}-${query}`} className="iq-fade-in iq-stagger grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {newsResults.map((n) => (
            <article key={n.url} className="iq-card rounded-2xl overflow-hidden flex flex-col hover:-translate-y-0.5 transition-all duration-200">
              {n.imageUrl && (
                <div className="aspect-[16/9] bg-blue-100/60 dark:bg-slate-900 overflow-hidden">
                  <img
                    src={n.imageUrl}
                    alt={n.title}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                    onError={(e) => {
                      (e.currentTarget as HTMLImageElement).style.display = "none";
                    }}
                  />
                </div>
              )}
              <div className="p-5 flex-1 flex flex-col justify-between space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span className="truncate font-semibold text-[#0e329f] dark:text-cyan-300">{n.publisher}</span>
                    {n.publishedAt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums shrink-0">{n.publishedAt}</span>
                      </>
                    )}
                  </div>
                  <a
                    href={n.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block font-display text-base font-bold text-[#0c1d52] dark:text-white hover:text-blue-700 dark:hover:text-cyan-300 leading-snug"
                  >
                    {n.title}
                  </a>
                  <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300 line-clamp-3">
                    {n.snippet}
                  </p>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-blue-100 dark:border-white/10 pt-3">
                  <button
                    type="button"
                    onClick={() => void summarizeNewsArticle(n)}
                    className="flex items-center gap-1 text-xs font-bold text-violet-600 dark:text-violet-400 hover:underline"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>AI Summary</span>
                  </button>
                  <a
                    href={n.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 text-xs font-bold text-blue-600 dark:text-cyan-400 hover:underline"
                  >
                    <span>Source</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* MAPS RESULTS */}
      {category === "maps" && query.trim() && (
        <div key={`maps-${query}`} className="iq-fade-in grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-5 iq-stagger space-y-2.5 max-h-[460px] overflow-y-auto pe-1">
            {mapResults.length === 0 && !loading ? (
              <p className="iq-card iq-fade-in rounded-2xl p-5 text-sm text-slate-600 dark:text-slate-300">No matching places found.</p>
            ) : (
              mapResults.map((place) => (
                <div
                  key={place.placeId}
                  onClick={() => setSelectedPlaceId(place.placeId)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === "Enter" && setSelectedPlaceId(place.placeId)}
                  className={`cursor-pointer rounded-2xl p-4 transition-all ${
                    selectedPlaceId === place.placeId
                      ? "iq-card ring-2 ring-blue-500"
                      : "iq-card hover:brightness-105"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-display text-sm font-bold text-[#0c1d52] dark:text-white">{place.name}</h3>
                    <a
                      href={place.osmUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-xs font-bold text-blue-600 dark:text-cyan-400 shrink-0 hover:underline"
                    >
                      OSM
                    </a>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-relaxed">{place.displayName}</p>
                  <p className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-1.5 tabular-nums">
                    {place.lat.toFixed(5)}, {place.lon.toFixed(5)} · {place.type}
                  </p>
                </div>
              ))
            )}
          </div>
          <div className="lg:col-span-7">
            <Suspense
              fallback={
                <div className="iq-card flex h-[460px] items-center justify-center rounded-2xl text-sm font-medium text-[#0c2b8f] dark:text-slate-200">
                  <Loader2 className="me-2 h-5 w-5 animate-spin text-blue-600" />
                  <span>Loading interactive map...</span>
                </div>
              }
            >
              <MapResults places={mapResults} selectedId={selectedPlaceId} onSelect={setSelectedPlaceId} />
            </Suspense>
          </div>
        </div>
      )}

      {/* ACADEMIC RESULTS */}
      {category === "academic" && academicResults.length > 0 && (
        <div key={`academic-${query}`} className="iq-fade-in iq-stagger space-y-4">
          {academicResults.map((paper, idx) => (
            <article key={`${paper.url}-${idx}`} className="iq-card rounded-2xl p-5 space-y-2 hover:-translate-y-0.5 transition-all duration-200">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-[#0e329f] dark:text-cyan-300">{paper.provider}</span>
                {paper.year && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{paper.year}</span>
                  </>
                )}
                {paper.venue && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{paper.venue}</span>
                  </>
                )}
                {typeof paper.citations === "number" && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{paper.citations.toLocaleString()} citations</span>
                  </>
                )}
              </div>
              <a
                href={paper.url}
                target="_blank"
                rel="noopener noreferrer"
                className="block font-display text-lg font-bold text-[#1437c4] dark:text-sky-300 hover:underline leading-snug"
              >
                {paper.title}
              </a>
              {paper.authors.length > 0 && (
                <p className="text-xs font-semibold text-[#0c2b8f] dark:text-slate-200">{paper.authors.join(", ")}</p>
              )}
              {paper.abstract && (
                <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300 line-clamp-3">{paper.abstract}</p>
              )}
              <div className="flex flex-wrap items-center gap-4 pt-1 text-xs font-bold">
                <a href={paper.url} target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-cyan-400 hover:underline flex items-center gap-1">
                  View Publication <ExternalLink className="h-3 w-3" />
                </a>
                {paper.pdfUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      setActivePdf({
                        title: paper.title,
                        url: paper.url,
                        pdfUrl: paper.pdfUrl,
                        authors: paper.authors,
                        year: paper.year ? String(paper.year) : undefined,
                        provider: paper.venue || paper.provider,
                        description: paper.abstract,
                        category: "academic",
                      })
                    }
                    className="text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1"
                  >
                    <FileText className="h-3 w-3" /> Read & Summarize PDF
                  </button>
                )}
                {!paper.pdfUrl && (
                  <button
                    type="button"
                    onClick={() =>
                      setActivePdf({
                        title: paper.title,
                        url: paper.url,
                        authors: paper.authors,
                        year: paper.year ? String(paper.year) : undefined,
                        provider: paper.venue || paper.provider,
                        description: paper.abstract,
                        category: "academic",
                      })
                    }
                    className="text-violet-600 dark:text-violet-400 hover:underline flex items-center gap-1"
                  >
                    <Sparkles className="h-3 w-3" /> Preview / Summarize
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    user
                      ? onBookmark({ title: paper.title, url: paper.url, snippet: paper.abstract, category: "academic", sourceName: paper.venue || paper.provider })
                      : onRequireAuth()
                  }
                  className="text-slate-500 hover:text-blue-600 dark:hover:text-cyan-400 flex items-center gap-1"
                >
                  <Bookmark className="h-3 w-3" /> Bookmark
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* BOOKS & PDF RESULTS */}
      {(category === "books" || category === "pdf") && bookPdfResults.length > 0 && (
        <div key={`${category}-${query}`} className="iq-fade-in iq-stagger grid grid-cols-1 md:grid-cols-2 gap-4">
          {bookPdfResults.map((item, idx) => (
            <article key={`${item.url}-${idx}`} className="iq-card flex gap-4 rounded-2xl p-4 hover:-translate-y-0.5 transition-all duration-200">
              <div className="h-28 w-20 shrink-0 overflow-hidden rounded-xl bg-blue-100/80 dark:bg-slate-900 flex items-center justify-center">
                {item.coverUrl ? (
                  <img src={item.coverUrl} alt={item.title} loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                ) : item.format === "pdf" ? (
                  <FileText className="h-7 w-7 text-rose-500" />
                ) : (
                  <BookOpen className="h-7 w-7 text-blue-600" />
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                  {item.provider}
                  {item.year ? ` · ${item.year}` : ""}
                  {item.isbn ? ` · ISBN ${item.isbn}` : ""}
                </p>
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="block font-display text-sm font-bold text-[#0c1d52] dark:text-white hover:text-blue-700 dark:hover:text-cyan-300 line-clamp-2"
                >
                  {item.title}
                </a>
                {item.authors.length > 0 && (
                  <p className="text-xs font-medium text-[#0e329f] dark:text-sky-300 truncate">{item.authors.join(", ")}</p>
                )}
                <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{item.description}</p>
                <div className="flex flex-wrap items-center gap-3 pt-1.5 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() =>
                      setActivePdf({
                        title: item.title,
                        url: item.url,
                        pdfUrl: item.format === "pdf" ? item.url : undefined,
                        authors: item.authors,
                        year: item.year,
                        provider: item.provider,
                        description: item.description,
                        category: category === "books" ? "books" : "pdf",
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-full bg-blue-50 hover:bg-blue-100 dark:bg-blue-500/20 dark:hover:bg-blue-500/30 px-2.5 py-1 text-[11px] font-bold text-[#0e329f] dark:text-cyan-200 transition-colors"
                  >
                    {item.format === "pdf" ? (
                      <>
                        <FileText className="h-3 w-3" />
                        <span>Read & Summarize</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-3 w-3" />
                        <span>Viewer & Summary</span>
                      </>
                    )}
                  </button>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-cyan-300 inline-flex items-center gap-1"
                  >
                    <span>Source</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {/* SHOPPING RESULTS */}
      {category === "shopping" && query.trim() && !loading && (
        <div key={`shopping-${query}`} className="iq-fade-in space-y-5">
          {shoppingNeedsKey && (
            <p className="iq-card iq-result-card rounded-2xl px-4 py-3 text-xs font-medium text-[#0c2b8f] dark:text-slate-200">
              Live merchant feed prices require <span className="font-mono font-bold">SERPAPI_KEY</span>. Below are real verified retailer links discovered without inventing prices or ratings.
            </p>
          )}
          {shoppingSummary && (
            <div className="iq-card iq-result-card rounded-2xl p-5">
              <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                <Suspense fallback={<div className="text-xs text-slate-500">Formatting summary...</div>}>
                  <MarkdownContent>{shoppingSummary}</MarkdownContent>
                </Suspense>
              </div>
            </div>
          )}
          {shoppingResults.length > 0 && (
            <div className="iq-stagger grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {shoppingResults.map((p) => (
                <a
                  key={p.url}
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="iq-card rounded-2xl p-4 hover:-translate-y-0.5 transition-all duration-200 flex flex-col justify-between space-y-3"
                >
                  {p.imageUrl && (
                    <div className="aspect-[4/3] overflow-hidden rounded-xl bg-white">
                      <img src={p.imageUrl} alt={p.title} referrerPolicy="no-referrer" className="h-full w-full object-contain" />
                    </div>
                  )}
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-[#0e329f] dark:text-cyan-300">{p.merchant}</p>
                    <h3 className="font-display text-sm font-bold text-[#0c1d52] dark:text-white line-clamp-2">{p.title}</h3>
                    {p.price && <p className="text-base font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">{p.price}</p>}
                    <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">{p.description}</p>
                  </div>
                  <span className="text-xs font-bold text-blue-600 dark:text-cyan-400 flex items-center gap-1">
                    Visit merchant <ExternalLink className="h-3 w-3" />
                  </span>
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Load More & Search Feedback */}
      {category !== "ai" && (canLoadMore || (query.trim() && !loading)) && (
        <div className="flex flex-wrap items-center justify-between gap-4 pt-3">
          <div>
            {canLoadMore && (
              <button
                type="button"
                onClick={() => {
                  const next = page + 1;
                  setPage(next);
                  void loadResults(next, true);
                }}
                className="iq-signin-btn rounded-full px-6 py-2.5 text-sm font-bold text-white"
              >
                Load More Results
              </button>
            )}
          </div>
          <div className="iq-card rounded-full px-4 py-1.5 flex items-center gap-2 text-xs font-medium text-[#0c2b8f] dark:text-slate-200">
            <span>Helpful results?</span>
            <button type="button" onClick={() => void sendResultFeedback("helpful")} aria-label="Mark results helpful" className="p-1 rounded-full hover:bg-blue-100 dark:hover:bg-white/10">
              <ThumbsUp className="h-3.5 w-3.5" />
            </button>
            <button type="button" onClick={() => void sendResultFeedback("not_helpful")} aria-label="Mark results not helpful" className="p-1 rounded-full hover:bg-blue-100 dark:hover:bg-white/10">
              <ThumbsDown className="h-3.5 w-3.5" />
            </button>
            {feedbackSent && <span className="text-emerald-600 dark:text-emerald-400 font-bold">Saved</span>}
          </div>
        </div>
      )}

      {/* Image Preview Lightbox */}
      {previewImage && (
        <div className="iq-fade-in fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
          <div className="iq-card iq-result-card w-full max-w-4xl rounded-3xl overflow-hidden">
            <div className="iq-features-header flex items-start justify-between gap-4 px-5 py-3.5 text-white">
              <div className="min-w-0">
                <h3 className="font-display text-base font-bold truncate">{previewImage.title}</h3>
                <p className="text-xs text-blue-100 mt-0.5">
                  {previewImage.provider}
                  {previewImage.license ? ` · ${previewImage.license}` : ""}
                  {previewImage.author ? ` · ${previewImage.author}` : ""}
                  {previewImage.width && previewImage.height ? ` · ${previewImage.width}×${previewImage.height}` : ""}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewImage(null)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20 hover:bg-white/30"
                aria-label="Close image preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 sm:p-5 space-y-4">
              <div className="max-h-[65vh] overflow-hidden rounded-2xl bg-slate-950 flex items-center justify-center">
                <img src={previewImage.imageUrl} alt={previewImage.title} referrerPolicy="no-referrer" className="max-h-[65vh] w-auto object-contain" />
              </div>
              <div className="flex justify-end">
                <a
                  href={previewImage.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="iq-ai-btn rounded-full px-5 py-2 text-xs font-bold text-white flex items-center gap-1.5"
                >
                  Open Original Source <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* News AI Summary Modal */}
      {newsSummaryModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
          <div className="iq-card w-full max-w-2xl max-h-[85vh] overflow-y-auto rounded-3xl">
            <div className="iq-assistant-header flex items-start justify-between gap-4 px-5 py-3.5 text-white">
              <h3 className="font-display text-base font-bold">{newsSummaryModal.title}</h3>
              <button type="button" onClick={() => setNewsSummaryModal(null)} aria-label="Close summary" className="rounded-full p-1 bg-white/20 hover:bg-white/30">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5">
              {newsSummaryModal.loading ? (
                <div className="flex items-center gap-2 text-sm text-[#0c2b8f] dark:text-slate-200 py-6">
                  <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                  <span>Generating grounded summary...</span>
                </div>
              ) : (
                <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                  <Suspense fallback={<div className="text-xs text-slate-500">Formatting summary...</div>}>
                    <MarkdownContent>{newsSummaryModal.text}</MarkdownContent>
                  </Suspense>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* In-Browser PDF Viewer, Text Extractor & AI Summarizer Modal */}
      {activePdf && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
              <div className="iq-card flex items-center gap-3 rounded-2xl px-6 py-4 text-sm font-semibold text-[#0c2b8f] dark:text-white">
                <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
                <span>Loading PDF Viewer...</span>
              </div>
            </div>
          }
        >
          <PdfViewerModal
            doc={activePdf}
            language={language}
            user={user}
            onClose={() => setActivePdf(null)}
            onRequireAuth={onRequireAuth}
            onBookmark={onBookmark}
          />
        </Suspense>
      )}
    </div>
  );
}
