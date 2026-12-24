import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { AdminView } from "./components/AdminView";
import { AllToolsView } from "./components/AllToolsView";
import { AnonymousChatView } from "./components/AnonymousChatView";
import { AuthModal } from "./components/AuthModal";
import { CalculatorModal } from "./components/CalculatorModal";
import { DashboardView } from "./components/DashboardView";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { HeroSection } from "./components/HeroSection";
import { HomeSections } from "./components/HomeSections";
import { LiveVoiceModal } from "./components/LiveVoiceModal";
import { ResultsView } from "./components/ResultsView";
import { apiFetch, setAuthToken } from "./lib/api";
import { BRAND_META } from "./lib/brand";
import { getDirection, TRANSLATIONS } from "./lib/i18n";
import { applyViewSeo, parseInitialRoute, syncBrowserUrl } from "./lib/seo";
import type {
  AiMode,
  AppView,
  SearchCategory,
  SupportedLanguage,
  TrendingResponse,
  UserProfile,
} from "./types/search";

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
  const [geminiStatus, setGeminiStatus] = useState<"online" | "quota_limited" | "unconfigured">("online");
  const [toast, setToast] = useState<string | null>(null);
  const [calculatorOpen, setCalculatorOpen] = useState(false);
  const [liveVoiceOpen, setLiveVoiceOpen] = useState(false);
  const [infoModal, setInfoModal] = useState<InfoSection | null>(null);
  const [visualTrigger, setVisualTrigger] = useState<{ tab: "upload" | "camera"; nonce: number } | null>(null);
  const [voiceNonce, setVoiceNonce] = useState(0);

  const t = TRANSLATIONS[language];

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
  }, [language]);

  useEffect(() => {
    applyViewSeo(view, view === "results" ? submittedQuery : undefined);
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
    setTrendingLoading(true);
    apiFetch<TrendingResponse>("/api/trending")
      .then((data) => setTrending(data))
      .catch(() => setTrending({ trends: [], latestNews: [] }))
      .finally(() => setTrendingLoading(false));

    apiFetch<{ geminiConfigured?: boolean; geminiStatus?: "online" | "quota_limited" | "unconfigured" }>("/api/health")
      .then((h) =>
        setGeminiStatus(
          h.geminiStatus ?? (h.geminiConfigured ? "online" : "unconfigured")
        )
      )
      .catch(() => setGeminiStatus("unconfigured"));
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
      </main>

      <Footer t={t} onNavigate={handleNavigate} onOpenInfo={(sec) => setInfoModal(sec)} />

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
