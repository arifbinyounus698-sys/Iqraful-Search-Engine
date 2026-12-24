import { lazy, Suspense, useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { HeroSection } from "./components/HeroSection";
import { HomeSections } from "./components/HomeSections";
import { apiFetch, setAuthToken } from "./lib/api";
import { BRAND_META } from "./lib/brand";
import { ensureLanguageFont, ensureMonoFont } from "./lib/fontLoader";
import { EN_TRANSLATIONS, getDirection, loadTranslationPack, type TranslationPack } from "./lib/i18n";
import { applyViewSeo, parseInitialRoute, syncBrowserUrl } from "./lib/seo";
import type {
  AiMode,
  AppView,
  SearchCategory,
  SupportedLanguage,
  TrendingResponse,
  UserProfile,
} from "./types/search";

const AdminView = lazy(() =>
  import("./components/AdminView").then((m) => ({ default: m.AdminView }))
);
const AllToolsView = lazy(() =>
  import("./components/AllToolsView").then((m) => ({ default: m.AllToolsView }))
);
const AnonymousChatView = lazy(() =>
  import("./components/AnonymousChatView").then((m) => ({ default: m.AnonymousChatView }))
);
const AuthModal = lazy(() =>
  import("./components/AuthModal").then((m) => ({ default: m.AuthModal }))
);
const CalculatorModal = lazy(() =>
  import("./components/CalculatorModal").then((m) => ({ default: m.CalculatorModal }))
);
const DashboardView = lazy(() =>
  import("./components/DashboardView").then((m) => ({ default: m.DashboardView }))
);
const LiveVoiceModal = lazy(() =>
  import("./components/LiveVoiceModal").then((m) => ({ default: m.LiveVoiceModal }))
);
const ResultsView = lazy(() =>
  import("./components/ResultsView").then((m) => ({ default: m.ResultsView }))
);

function ViewLoadingFallback() {
  return (
    <div className="mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-8 py-12">
      <div className="iq-card flex items-center justify-center gap-3 rounded-2xl p-8 text-sm font-semibold text-[#0c2b8f] dark:text-slate-200">
        <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-cyan-400" />
        <span>Loading...</span>
      </div>
    </div>
  );
}

type InfoSection = "about" | "privacy" | "terms" | "help";

const INFO_CONTENT: Record<InfoSection, { title: string; body: string }> = {
  about: {
    title: "About Iqraful",
    body: `${BRAND_META.name} is a global AI search engine developed by ${BRAND_META.developer}. It combines live web search, Wikimedia Commons imagery, Internet Archive video and documents, GDELT and RSS global news, OpenAlex and Crossref research, Open Library books, arXiv PDFs, interactive OpenStreetMap maps, and grounded AI synthesis across multiple languages.`,
  },
  privacy: {
    title: "Privacy",
    body: "Public search works without creating an account. API keys and Supabase service credentials stay strictly on the server. When signed in, your saved searches, bookmarks, history, and AI threads remain scoped to your account, and session tokens stay in memory only.",
  },
  terms: {
    title: "Terms of Use",
    body: "Search results link directly to their original publishers and respect source attribution and licenses. AI summaries synthesize available grounded sources and may note uncertainty when verified evidence is limited.",
  },
  help: {
    title: "Help & Tips",
    body: "Use the top pill search bar for instant web or AI search. Click the microphone for voice search, the camera for image or live camera analysis, or open All Tools for Deep Research, Fact Checking, Translation, Summarization, and more.",
  },
};

export default function App() {
  const initialRoute = parseInitialRoute();
  const [view, setView] = useState<AppView>(initialRoute.view);
  const [query, setQuery] = useState(initialRoute.query);
  const [submittedQuery, setSubmittedQuery] = useState(initialRoute.query);
  const [category, setCategory] = useState<SearchCategory>(initialRoute.category);
  const [aiMode, setAiMode] = useState<AiMode>("overview");
  const [language, setLanguage] = useState<SupportedLanguage>("en");
  const [t, setT] = useState<TranslationPack>(EN_TRANSLATIONS);
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      const saved = window.localStorage.getItem("iqraful_theme_v2");
      return saved === "dark" ? "dark" : "light";
    } catch {
      return "light";
    }
  });
  const [user, setUser] = useState<UserProfile | null>(null);
  const [authModal, setAuthModal] = useState<"login" | "register" | null>(null);
  const [trending, setTrending] = useState<TrendingResponse | null>(null);
  const [trendingLoading, setTrendingLoading] = useState(true);
  const [geminiStatus, setGeminiStatus] = useState<
    | "checking"
    | "online"
    | "unknown"
    | "rate_limited"
    | "quota_exhausted"
    | "auth_error"
    | "model_unavailable"
    | "unavailable"
    | "unconfigured"
  >("checking");
  const [toast, setToast] = useState<string | null>(null);
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [liveVoiceOpen, setLiveVoiceOpen] = useState(false);
  const [infoModal, setInfoModal] = useState<InfoSection | null>(null);
  const [visualTrigger, setVisualTrigger] = useState<{ tab: "upload" | "camera"; nonce: number } | null>(null);
  const [voiceNonce, setVoiceNonce] = useState(0);



  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3200);
  };

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") root.classList.add("dark");
    else root.classList.remove("dark");
    try {
      window.localStorage.setItem("iqraful_theme_v2", theme);
    } catch {
      // Ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("lang", language);
    root.setAttribute("dir", getDirection(language));
    ensureLanguageFont(language);
    let active = true;
    loadTranslationPack(language).then((pack) => {
      if (active) setT(pack);
    });
    return () => {
      active = false;
    };
  }, [language]);

  useEffect(() => {
    applyViewSeo(view, view === "results" ? submittedQuery : undefined);
    if (view !== "home") ensureMonoFont();
  }, [view, submittedQuery]);

  useEffect(() => {
    const onPopState = () => {
      const next = parseInitialRoute();
      setView(next.view);
      setQuery(next.query);
      setSubmittedQuery(next.query);
      setCategory(next.category);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadBackgroundData = () => {
      if (cancelled) return;
      apiFetch<TrendingResponse>("/api/trending")
        .then((data) => {
          if (!cancelled) setTrending(data);
        })
        .catch(() => {
          if (!cancelled) setTrending({ trends: [], latestNews: [] });
        })
        .finally(() => {
          if (!cancelled) setTrendingLoading(false);
        });

      apiFetch<{
        geminiConfigured?: boolean;
        geminiStatus?:
          | "online"
          | "unknown"
          | "rate_limited"
          | "quota_exhausted"
          | "auth_error"
          | "model_unavailable"
          | "unavailable"
          | "unconfigured";
      }>("/api/health")
        .then((h) => {
          if (!cancelled) {
            setGeminiStatus(
              h.geminiStatus ?? (h.geminiConfigured ? "unknown" : "unconfigured")
            );
          }
        })
        .catch(() => {
          if (!cancelled) setGeminiStatus("unavailable");
        });
    };

    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    if (typeof win.requestIdleCallback === "function") {
      const idleId = win.requestIdleCallback(loadBackgroundData, { timeout: 1200 });
      return () => {
        cancelled = true;
        win.cancelIdleCallback?.(idleId);
      };
    }

    const timer = window.setTimeout(loadBackgroundData, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  const handleNavigate = (nextView: AppView, nextCat?: SearchCategory) => {
    setView(nextView);
    if (nextCat) {
      setCategory(nextCat);
      if (nextCat === "news" && !submittedQuery) {
        setSubmittedQuery("");
      }
    }
    syncBrowserUrl(nextView, nextView === "results" ? submittedQuery : undefined, nextCat ?? category);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleSearch = (nextQuery: string, nextCat?: SearchCategory) => {
    const cat = nextCat ?? category;
    setQuery(nextQuery);
    setSubmittedQuery(nextQuery);
    setCategory(cat);
    setView("results");
    syncBrowserUrl("results", nextQuery, cat);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleBookmark = async (item: {
    title: string;
    url: string;
    snippet?: string;
    category?: string;
    sourceName?: string;
  }) => {
    try {
      await apiFetch("/api/dashboard/bookmarks", {
        method: "POST",
        body: JSON.stringify(item),
      });
      showToast("Saved to bookmarks.");
    } catch (err) {
      showToast((err as Error).message || "Could not save bookmark.");
    }
  };

  const handleSaveSearch = async (label: string, q: string, cat: SearchCategory) => {
    try {
      await apiFetch("/api/dashboard/saved", {
        method: "POST",
        body: JSON.stringify({ label, query: q, category: cat }),
      });
      showToast("Search saved to your dashboard.");
    } catch (err) {
      showToast((err as Error).message || "Could not save search.");
    }
  };

  const handleSignOut = async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Ignore
    }
    setAuthToken(null);
    setUser(null);
    showToast("Signed out.");
    if (view === "dashboard") setView("home");
  };

  return (
    <div className="iq-universe-bg min-h-screen flex flex-col text-[#0c1d52] dark:text-slate-100 transition-colors duration-200">
      <Header
        activeView={view}
        activeCategory={category}
        language={language}
        theme={theme}
        user={user}
        t={t}
        onNavigate={handleNavigate}
        onLanguageChange={setLanguage}
        onThemeToggle={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
        onOpenAuth={(mode) => setAuthModal(mode)}
        onSignOut={() => void handleSignOut()}
      />

      <main className="flex-1 flex flex-col justify-start">
        {view === "home" && (
          <>
            <HeroSection
              query={query}
              onQueryChange={setQuery}
              onSearch={handleSearch}
              onSelectCategory={(cat) => {
                setCategory(cat);
                setView("results");
                syncBrowserUrl("results", "", cat);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              onOpenTools={() => handleNavigate("tools")}
              onOpenChat={() => handleNavigate("chat")}
              language={language}
              t={t}
              externalVisualTrigger={visualTrigger}
              externalVoiceNonce={voiceNonce}
            />
            <HomeSections
              t={t}
              theme={theme}
              geminiStatus={geminiStatus}
              trending={trending}
              trendingLoading={trendingLoading}
              onQuickSearch={(q, cat) => handleSearch(q, cat)}
              onLaunchAiMode={(mode, sample) => {
                setAiMode(mode);
                handleSearch(sample ?? "", "ai");
              }}
              onOpenTools={() => handleNavigate("tools")}
              onOpenVisualSearch={(tab) => setVisualTrigger({ tab, nonce: Date.now() })}
              onTriggerVoiceSearch={() => setVoiceNonce((n) => n + 1)}
              onOpenLiveVoice={() => setLiveVoiceOpen(true)}
              onOpenCalculator={() => setCalculatorOpen(true)}
              onToggleTheme={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            />
          </>
        )}

        {view !== "home" && (
          <Suspense fallback={<ViewLoadingFallback />}>
            {view === "results" && (
              <ResultsView
                query={submittedQuery}
                category={category}
                aiMode={aiMode}
                language={language}
                t={t}
                user={user}
                onQueryChange={(val) => {
                  setQuery(val);
                  if (!val) setSubmittedQuery("");
                }}
                onSearch={handleSearch}
                onCategoryChange={(cat) => setCategory(cat)}
                onRequireAuth={() => setAuthModal("login")}
                onBookmark={(item) => void handleBookmark(item)}
                onSaveSearch={(label, q, cat) => void handleSaveSearch(label, q, cat)}
                onOpenLiveVoice={() => setLiveVoiceOpen(true)}
              />
            )}

            {view === "tools" && (
              <AllToolsView
                onLaunchAiTool={(mode, sample) => {
                  setAiMode(mode);
                  handleSearch(sample, "ai");
                }}
                onLaunchCategory={(cat, sample) => {
                  if (sample) handleSearch(sample, cat);
                  else handleNavigate("results", cat);
                }}
              />
            )}

            {view === "dashboard" && (
              <DashboardView
                user={user}
                language={language}
                theme={theme}
                onOpenAuth={(mode) => setAuthModal(mode)}
                onRunSearch={(q, cat) => handleSearch(q, cat)}
                onLanguageChange={setLanguage}
                onThemeChange={setTheme}
              />
            )}

            {view === "admin" && <AdminView />}

            {view === "chat" && (
              <AnonymousChatView
                language={language}
                onBackHome={() => handleNavigate("home")}
              />
            )}
          </Suspense>
        )}
      </main>

      <Footer t={t} onNavigate={handleNavigate} onOpenInfo={(sec) => setInfoModal(sec)} />

      {(authModal || calculatorOpen || liveVoiceOpen) && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 backdrop-blur-sm">
              <div className="iq-card flex items-center gap-3 rounded-2xl px-6 py-4 text-sm font-semibold text-[#0c2b8f] dark:text-white">
                <Loader2 className="h-5 w-5 animate-spin text-blue-600" />
                <span>Loading...</span>
              </div>
            </div>
          }
        >
          {authModal && (
            <AuthModal
              mode={authModal}
              onModeChange={(next) => setAuthModal(next)}
              onClose={() => setAuthModal(null)}
              onSuccess={(loggedUser, notice) => {
                setUser(loggedUser);
                setAuthModal(null);
                if (notice) showToast(notice);
                else showToast(`Welcome, ${loggedUser.displayName}`);
              }}
            />
          )}

          {calculatorOpen && <CalculatorModal onClose={() => setCalculatorOpen(false)} />}

          {liveVoiceOpen && (
            <LiveVoiceModal
              language={language}
              onClose={() => setLiveVoiceOpen(false)}
            />
          )}
        </Suspense>
      )}

      {infoModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm" role="dialog" aria-modal="true">
          <div className="iq-card w-full max-w-md rounded-3xl overflow-hidden">
            <div className="iq-features-header flex items-center justify-between px-5 py-3.5 text-white">
              <h2 className="font-display text-base font-bold">{INFO_CONTENT[infoModal].title}</h2>
              <button type="button" onClick={() => setInfoModal(null)} className="rounded-full p-1 hover:bg-white/20" aria-label="Close">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="p-6 text-sm leading-relaxed text-slate-700 dark:text-slate-200">
              {INFO_CONTENT[infoModal].body}
            </p>
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="iq-card fixed bottom-16 end-5 z-50 rounded-full px-4 py-2 text-xs font-bold text-[#0c2b8f] dark:text-white shadow-xl"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
