import { useState } from "react";
import {
  ArrowRight,
  AudioLines,
  BookOpen,
  Bot,
  Calculator,
  Camera,
  FileText,
  Flame,
  Languages,
  MapPin,
  Mic,
  Moon,
  ScanSearch,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Star,
  Sun,
} from "lucide-react";
import type { TranslationPack } from "../lib/i18n";
import type { AiMode, SearchCategory, TrendingResponse } from "../types/search";

interface HomeSectionsProps {
  t: TranslationPack;
  theme: "dark" | "light";
  geminiStatus:
    | "checking"
    | "online"
    | "unknown"
    | "rate_limited"
    | "quota_exhausted"
    | "auth_error"
    | "model_unavailable"
    | "unavailable"
    | "unconfigured";
  trending: TrendingResponse | null;
  trendingLoading: boolean;
  onQuickSearch: (query: string, category: SearchCategory) => void;
  onLaunchAiMode: (mode: AiMode, sample?: string) => void;
  onOpenTools: () => void;
  onOpenVisualSearch: (tab: "upload" | "camera") => void;
  onTriggerVoiceSearch: () => void;
  onOpenLiveVoice: () => void;
  onOpenCalculator: () => void;
  onToggleTheme: () => void;
}

const RANK_COLORS = [
  "bg-gradient-to-br from-rose-500 to-red-600",
  "bg-gradient-to-br from-sky-500 to-blue-600",
  "bg-gradient-to-br from-emerald-500 to-green-600",
  "bg-gradient-to-br from-violet-500 to-purple-600",
  "bg-gradient-to-br from-amber-400 to-orange-500",
];

const THUMB_GRADIENTS = [
  "from-blue-600 via-indigo-600 to-cyan-500",
  "from-indigo-700 via-purple-600 to-pink-500",
  "from-emerald-500 via-teal-500 to-sky-500",
  "from-violet-600 via-blue-600 to-sky-400",
  "from-amber-400 via-orange-500 to-rose-500",
];

const TOP_SEARCHES: Array<{ title: string; subtitle: string; category: SearchCategory }> = [
  { title: "Artificial Intelligence 2026", subtitle: "Latest breakthroughs & models", category: "ai" },
  { title: "Space Exploration", subtitle: "Missions to the Moon and Mars", category: "web" },
  { title: "Climate Change Research", subtitle: "Open-access environmental studies", category: "academic" },
  { title: "Digital Education", subtitle: "Books and learning resources", category: "books" },
  { title: "Renewable Energy Reports", subtitle: "Scientific PDFs & policy data", category: "pdf" },
];

export function HomeSections({
  t,
  theme,
  geminiStatus,
  trending,
  trendingLoading,
  onQuickSearch,
  onLaunchAiMode,
  onOpenTools,
  onOpenVisualSearch,
  onTriggerVoiceSearch,
  onOpenLiveVoice,
  onOpenCalculator,
  onToggleTheme,
}: HomeSectionsProps) {
  const [assistantInput, setAssistantInput] = useState("");
  const [trendTab, setTrendTab] = useState<"trending" | "top" | "news">("trending");

  const submitAssistant = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = assistantInput.trim();
    if (!cleaned) return;
    setAssistantInput("");
    onQuickSearch(cleaned, "ai");
  };

  const hasLiveTrends = (trending?.trends ?? []).length > 0;
  // Build 5 clean live rows based on active tab
  const rows = (() => {
    if (trendTab === "news") {
      return (trending?.latestNews ?? []).slice(0, 5).map((n) => ({
        title: n.title,
        subtitle: `${n.publisher}${n.publishedAt ? ` · ${n.publishedAt}` : ""}`,
        category: "news" as SearchCategory,
        query: n.title,
        imageUrl: n.imageUrl,
        isLive: true,
      }));
    }
    if (trendTab === "top") {
      return TOP_SEARCHES.map((s) => ({
        title: s.title,
        subtitle: s.subtitle,
        category: s.category,
        query: s.title,
        imageUrl: undefined as string | undefined,
        isLive: false,
      }));
    }
    const live = trending?.trends ?? [];
    if (live.length > 0) {
      return live.slice(0, 5).map((item) => ({
        title: item.title,
        subtitle: item.subtitle,
        category: "web" as SearchCategory,
        query: item.title,
        imageUrl: undefined as string | undefined,
        isLive: true,
      }));
    }
    return TOP_SEARCHES.map((s) => ({
      title: s.title,
      subtitle: `${s.subtitle} · Featured topic`,
      category: s.category,
      query: s.title,
      imageUrl: undefined as string | undefined,
      isLive: false,
    }));
  })();

  const powerFeatures: Array<{
    label: string;
    icon: typeof Search;
    iconColor: string;
    onClick: () => void;
  }> = [
    { label: "Deep Research", icon: Search, iconColor: "text-blue-600 dark:text-cyan-400", onClick: () => onLaunchAiMode("deep", "Global outlook for renewable energy and AI") },
    { label: "Fact Checking", icon: ShieldCheck, iconColor: "text-emerald-600 dark:text-emerald-400", onClick: () => onLaunchAiMode("factcheck", "Fact check: Do solar panels work on cloudy days?") },
    { label: "Reverse Image", icon: ScanSearch, iconColor: "text-blue-600 dark:text-sky-400", onClick: () => onOpenVisualSearch("upload") },
    { label: "AI Agent", icon: Bot, iconColor: "text-violet-600 dark:text-violet-400", onClick: () => onLaunchAiMode("overview", "Plan a structured 7-day learning roadmap for web engineering") },
    { label: "Translation", icon: Languages, iconColor: "text-orange-500 dark:text-amber-400", onClick: () => onLaunchAiMode("translate", "Translate 'Search Beyond Boundaries' into Bengali, Arabic, Hindi, and Urdu") },
    { label: "Voice Search", icon: Mic, iconColor: "text-indigo-600 dark:text-indigo-400", onClick: onTriggerVoiceSearch },
    { label: "Summarize", icon: FileText, iconColor: "text-rose-500 dark:text-rose-400", onClick: () => onLaunchAiMode("summarize", "Summarize the key scientific goals of the James Webb Space Telescope") },
    { label: "Camera Search", icon: Camera, iconColor: "text-emerald-600 dark:text-teal-400", onClick: () => onOpenVisualSearch("camera") },
    { label: "Maps", icon: MapPin, iconColor: "text-rose-600 dark:text-rose-400", onClick: () => onQuickSearch("Dhaka Bangladesh", "maps") },
    { label: "Books", icon: BookOpen, iconColor: "text-blue-600 dark:text-blue-400", onClick: () => onQuickSearch("World History", "books") },
    { label: "Calculator", icon: Calculator, iconColor: "text-indigo-600 dark:text-indigo-300", onClick: onOpenCalculator },
    { label: theme === "dark" ? "Light Mode" : "Dark Mode", icon: theme === "dark" ? Sun : Moon, iconColor: theme === "dark" ? "text-amber-400" : "text-indigo-900", onClick: onToggleTheme },
  ];

  return (
    <div className="iq-below-fold mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-8 pb-10 pt-1">
      {/* SIGNATURE 3-COLUMN BENTO ROW (Matches Reference Image) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* CARD 1: Iqraful AI Assistant */}
        <section className="iq-card lg:col-span-4 rounded-2xl overflow-hidden flex flex-col">
          <div className="iq-assistant-header flex items-center justify-between gap-3 px-4 py-2.5 text-white">
            <div className="flex items-center gap-2 min-w-0">
              <Sparkles className="h-4.5 w-4.5 text-amber-300 shrink-0" />
              <h2 className="font-display text-[15px] font-bold truncate">
                {t.sections.assistantTitle}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={onOpenLiveVoice}
                className="inline-flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-0.5 text-[11px] font-bold text-[#0e329f] hover:bg-white shadow-sm transition-colors cursor-pointer"
                title="Start real-time voice conversation (gemini-4-live)"
              >
                <AudioLines className="h-3.5 w-3.5 text-fuchsia-600" />
                <span>Live Voice</span>
              </button>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white/25 px-2.5 py-0.5 text-[11px] font-semibold text-white shrink-0">
                <span
                  className={`h-2 w-2 rounded-full ${
                    geminiStatus === "online"
                      ? "bg-emerald-300"
                      : geminiStatus === "unknown" || geminiStatus === "checking"
                        ? "bg-sky-200"
                        : geminiStatus === "auth_error"
                          ? "bg-rose-300"
                          : "bg-amber-300"
                  }`}
                />
                <span>
                  {geminiStatus === "online"
                    ? "Online"
                    : geminiStatus === "unknown" || geminiStatus === "checking"
                      ? "Ready"
                      : geminiStatus === "rate_limited"
                        ? "Rate Limit"
                        : geminiStatus === "quota_exhausted"
                          ? "Quota Limit"
                          : geminiStatus === "auth_error"
                            ? "Auth Error"
                            : geminiStatus === "model_unavailable"
                              ? "Model Issue"
                              : geminiStatus === "unavailable"
                                ? "Unavailable"
                                : "Key Needed"}
                </span>
              </span>
            </div>
          </div>

          <div className="p-4 flex-1 flex flex-col justify-between gap-3.5">
            <div className="flex items-center gap-3.5">
              <img
                src="/assets/aistudio/iqraful-avatar.webp"
                alt="Iqraful AI Assistant"
                width={78}
                height={78}
                loading="lazy"
                decoding="async"
                className="h-[78px] w-[78px] shrink-0 rounded-full object-cover ring-2 ring-cyan-300/70 shadow-lg bg-sky-100"
              />
              <div className="min-w-0">
                <h3 className="font-display text-lg font-extrabold text-[#0c1d52] dark:text-white">
                  Hello!
                </h3>
                <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                  I'm Iqraful, your AI search assistant. Ask me anything — I'll find grounded answers from trusted sources around the world.
                </p>
              </div>
            </div>

            {/* 2×2 Quick Prompt Pills */}
            <div className="grid grid-cols-2 gap-2">
              {[
                { label: "Latest AI news?", q: "Latest AI technology news", cat: "news" as SearchCategory },
                { label: "Best places to visit?", q: "Best historical places to visit in the world", cat: "ai" as SearchCategory },
                { label: "Science updates?", q: "Major science discoveries this year", cat: "ai" as SearchCategory },
                { label: "How to learn coding?", q: "How to learn programming step by step for beginners", cat: "ai" as SearchCategory },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => onQuickSearch(item.q, item.cat)}
                  className="iq-tile flex items-center justify-between gap-1.5 rounded-full px-3 py-2 text-start text-[11px] font-bold text-[#0e329f] dark:text-sky-200 transition-all"
                >
                  <span className="truncate">{item.label}</span>
                  <ArrowRight className="h-3 w-3 shrink-0 opacity-75 rtl:rotate-180" />
                </button>
              ))}
            </div>

            {/* Bottom Interactive AI Input */}
            <form
              onSubmit={submitAssistant}
              className="flex items-center gap-2 rounded-full border border-blue-200/90 dark:border-blue-400/25 bg-blue-50/75 dark:bg-slate-900/75 ps-3 pe-1.5 py-1"
            >
              <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
              <input
                type="text"
                value={assistantInput}
                onChange={(e) => setAssistantInput(e.target.value)}
                placeholder="Ask a question..."
                aria-label="Ask Iqraful AI Assistant"
                className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm font-medium text-[#0c1d52] placeholder:text-slate-500 dark:text-white dark:placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="submit"
                aria-label="Send question"
                className="iq-ai-btn flex h-8 w-8 items-center justify-center rounded-full text-white shrink-0"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          </div>
        </section>

        {/* CARD 2: Trending Now (with Live Tabs: Trending Now / Top Searches / Latest News) */}
        <section className="iq-card lg:col-span-4 rounded-2xl overflow-hidden flex flex-col">
          <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2 border-b border-blue-100/90 dark:border-white/10">
            <div className="flex items-center gap-3 overflow-x-auto no-scrollbar">
              <button
                type="button"
                onClick={() => setTrendTab("trending")}
                className={`flex items-center gap-1 pb-1.5 text-xs font-bold whitespace-nowrap border-b-2 transition-colors ${
                  trendTab === "trending"
                    ? "border-blue-600 text-[#0e329f] dark:border-cyan-400 dark:text-cyan-300"
                    : "border-transparent text-slate-600 hover:text-[#0c1d52] dark:text-slate-400"
                }`}
              >
                <Flame className="h-4 w-4 text-rose-500 fill-rose-500/20" />
                <span>{t.sections.trendingNow}</span>
              </button>
              <button
                type="button"
                onClick={() => setTrendTab("top")}
                className={`pb-1.5 text-xs font-bold whitespace-nowrap border-b-2 transition-colors ${
                  trendTab === "top"
                    ? "border-blue-600 text-[#0e329f] dark:border-cyan-400 dark:text-cyan-300"
                    : "border-transparent text-slate-600 hover:text-[#0c1d52] dark:text-slate-400"
                }`}
              >
                Top Searches
              </button>
              <button
                type="button"
                onClick={() => setTrendTab("news")}
                className={`pb-1.5 text-xs font-bold whitespace-nowrap border-b-2 transition-colors ${
                  trendTab === "news"
                    ? "border-blue-600 text-[#0e329f] dark:border-cyan-400 dark:text-cyan-300"
                    : "border-transparent text-slate-600 hover:text-[#0c1d52] dark:text-slate-400"
                }`}
              >
                {t.sections.latestNews}
              </button>
            </div>
            <button
              type="button"
              onClick={() => onQuickSearch("", "news")}
              className="rounded-full border border-blue-200 dark:border-white/20 bg-blue-50/90 dark:bg-white/10 px-2.5 py-1 text-[11px] font-bold text-[#0e329f] dark:text-cyan-200 hover:bg-blue-100 whitespace-nowrap shrink-0 flex items-center gap-1"
            >
              <span>View All</span>
              <ArrowRight className="h-3 w-3 rtl:rotate-180" />
            </button>
          </div>

          <div className="p-3 flex-1 divide-y divide-blue-100/80 dark:divide-white/10">
            {trendingLoading && trendTab !== "top" ? (
              Array.from({ length: 5 }).map((_, i) => (
                <div key={i} className="h-12 my-1 rounded-xl bg-blue-100/60 dark:bg-white/10 animate-pulse" />
              ))
            ) : (
              rows.map((row, idx) => (
                <button
                  key={`${row.title}-${idx}`}
                  type="button"
                  onClick={() => onQuickSearch(row.query, row.category)}
                  className="group flex w-full items-center gap-3 py-2.5 px-1.5 text-start hover:bg-blue-50/70 dark:hover:bg-white/[0.06] rounded-xl transition-colors"
                >
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white shadow-sm tabular-nums ${RANK_COLORS[idx] ?? RANK_COLORS[0]}`}
                  >
                    {idx + 1}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="text-[13px] font-bold text-[#0c1d52] dark:text-white truncate group-hover:text-blue-700 dark:group-hover:text-cyan-300">
                        {row.title}
                      </p>
                      {idx === 0 && trendTab === "trending" && hasLiveTrends && row.isLive && (
                        <span className="shrink-0 rounded-full bg-rose-100 dark:bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-bold text-rose-600 dark:text-rose-300">
                          Hot
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                      {row.subtitle}
                    </p>
                  </div>
                  <div className={`h-9 w-16 shrink-0 overflow-hidden rounded-lg bg-gradient-to-br ${THUMB_GRADIENTS[idx % THUMB_GRADIENTS.length]} flex items-center justify-center shadow-sm`}>
                    {row.imageUrl ? (
                      <img
                        src={row.imageUrl}
                        alt=""
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover"
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.display = "none";
                        }}
                      />
                    ) : (
                      <Sparkles className="h-4 w-4 text-white/85" />
                    )}
                  </div>
                </button>
              ))
            )}
          </div>
        </section>

        {/* CARD 3: Powerful Features (4×3 Grid matching reference!) */}
        <section className="iq-card lg:col-span-4 rounded-2xl overflow-hidden flex flex-col">
          <div className="iq-features-header flex items-center justify-between gap-2 px-4 py-2.5 text-white">
            <div className="flex items-center gap-2 min-w-0">
              <Star className="h-4.5 w-4.5 text-amber-300 fill-amber-300 shrink-0" />
              <h2 className="font-display text-[15px] font-bold truncate">
                Powerful Features
              </h2>
            </div>
            <button
              type="button"
              onClick={onOpenTools}
              className="inline-flex items-center gap-1 rounded-full bg-white/95 px-2.5 py-0.5 text-[11px] font-bold text-blue-700 hover:bg-white transition-colors whitespace-nowrap shrink-0"
            >
              <span>Explore All</span>
              <ArrowRight className="h-3 w-3 rtl:rotate-180" />
            </button>
          </div>

          <div className="p-3.5 grid grid-cols-3 sm:grid-cols-4 gap-2 flex-1 content-center">
            {powerFeatures.map(({ label, icon: Icon, iconColor, onClick }) => (
              <button
                key={label}
                type="button"
                onClick={onClick}
                className="iq-tile flex flex-col items-center justify-center gap-1.5 rounded-xl px-1.5 py-3 text-center transition-all hover:-translate-y-0.5"
              >
                <Icon className={`h-5 w-5 ${iconColor}`} />
                <span className="text-[11px] font-bold leading-tight text-[#0c1d52] dark:text-slate-100">
                  {label}
                </span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
