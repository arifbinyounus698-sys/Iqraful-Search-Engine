import { useEffect, useState } from "react";
import {
  Bookmark,
  Clock,
  ExternalLink,
  Loader2,
  MessageSquare,
  Search,
  Settings,
  Trash2,
  User as UserIcon,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import { LANGUAGES } from "../lib/i18n";
import type {
  AiConversationItem,
  AiMode,
  BookmarkItem,
  SavedSearchItem,
  SearchCategory,
  SearchHistoryItem,
  SupportedLanguage,
  UserPreferences,
  UserProfile,
} from "../types/search";

interface DashboardViewProps {
  user: UserProfile | null;
  language: SupportedLanguage;
  theme: "dark" | "light";
  onOpenAuth: (mode: "login" | "register") => void;
  onRunSearch: (query: string, category: SearchCategory) => void;
  onLanguageChange: (lang: SupportedLanguage) => void;
  onThemeChange: (theme: "dark" | "light") => void;
}

type DashTab = "profile" | "history" | "saved" | "bookmarks" | "conversations" | "settings";

export function DashboardView({
  user,
  language,
  theme,
  onOpenAuth,
  onRunSearch,
  onLanguageChange,
  onThemeChange,
}: DashboardViewProps) {
  const [tab, setTab] = useState<DashTab>("history");
  const [loading, setLoading] = useState(false);
  const [storageMode, setStorageMode] = useState<string>("preview");
  const [history, setHistory] = useState<SearchHistoryItem[]>([]);
  const [savedSearches, setSavedSearches] = useState<SavedSearchItem[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [conversations, setConversations] = useState<AiConversationItem[]>([]);
  const [displayName, setDisplayName] = useState(user?.displayName ?? "");
  const [safeSearch, setSafeSearch] = useState(true);
  const [defaultAiMode, setDefaultAiMode] = useState<AiMode>("overview");
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [dashError, setDashError] = useState<string | null>(null);

  const loadDashboard = async () => {
    if (!user) return;
    setLoading(true);
    try {
      const res = await apiFetch<{
        storageMode: string;
        history: SearchHistoryItem[];
        savedSearches: SavedSearchItem[];
        bookmarks: BookmarkItem[];
        conversations: AiConversationItem[];
        preferences: UserPreferences;
      }>("/api/dashboard");
      setStorageMode(res.storageMode);
      setHistory(res.history ?? []);
      setSavedSearches(res.savedSearches ?? []);
      setBookmarks(res.bookmarks ?? []);
      setConversations(res.conversations ?? []);
      setSafeSearch(Boolean(res.preferences?.safeSearch ?? true));
      setDefaultAiMode(res.preferences?.defaultAiMode ?? "overview");
      setDisplayName(user.displayName);
    } catch (err) {
      setDashError((err as Error).message || "Unable to load dashboard data.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDashboard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  if (!user) {
    return (
      <div className="mx-auto max-w-lg px-4 py-16">
        <div className="iq-card rounded-3xl overflow-hidden text-center">
          <div className="iq-assistant-header py-4 px-6 text-white">
            <h1 className="font-display text-xl font-bold">Your Iqraful Dashboard</h1>
          </div>
          <div className="p-8 space-y-5">
            <img
              src="/assets/aistudio/iqraful-avatar.webp"
              alt="Iqraful AI Assistant"
              width={80}
              height={80}
              loading="lazy"
              decoding="async"
              className="mx-auto h-20 w-20 rounded-full object-cover ring-2 ring-cyan-300 shadow-lg"
            />
            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              Public search is always open without an account. Sign in to save searches, manage bookmarks, review AI research conversations, and sync preferences.
            </p>
            <div className="flex items-center justify-center gap-3">
              <button type="button" onClick={() => onOpenAuth("login")} className="iq-signin-btn rounded-full px-6 py-2.5 text-sm font-bold text-white">
                Sign In
              </button>
              <button type="button" onClick={() => onOpenAuth("register")} className="iq-create-btn rounded-full px-6 py-2.5 text-sm font-bold text-white">
                Create Account
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const tabs: Array<{ id: DashTab; label: string; icon: typeof Clock }> = [
    { id: "history", label: "History", icon: Clock },
    { id: "saved", label: "Saved", icon: Search },
    { id: "bookmarks", label: "Bookmarks", icon: Bookmark },
    { id: "conversations", label: "AI Threads", icon: MessageSquare },
    { id: "profile", label: "Profile", icon: UserIcon },
    { id: "settings", label: "Settings", icon: Settings },
  ];

  const handleSavePrefs = async () => {
    setSaveNotice(null);
    setDashError(null);
    try {
      await apiFetch("/api/dashboard/preferences", {
        method: "PUT",
        body: JSON.stringify({
          displayName: displayName.trim() || undefined,
          theme,
          language,
          safeSearch,
          defaultAiMode,
        }),
      });
      setSaveNotice("Preferences updated.");
    } catch (err) {
      setDashError((err as Error).message || "Unable to save preferences.");
    }
  };

  return (
    <div className="mx-auto max-w-[1320px] px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="iq-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#0c2b8f] dark:text-white">
            Welcome, <span className="iq-gradient-text">{user.displayName}</span>
          </h1>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300 mt-1">
            {user.email} · {storageMode === "supabase" ? "Connected to Supabase PostgreSQL" : "Local Preview Store (configure Supabase env vars for cloud sync)"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1 rounded-full bg-blue-100/80 dark:bg-white/10 p-1">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold whitespace-nowrap transition-all ${
                tab === id
                  ? "iq-ai-btn text-white shadow-sm"
                  : "text-[#0c2b8f] dark:text-slate-200 hover:bg-white/60 dark:hover:bg-white/10"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      {dashError && (
        <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50/95 dark:bg-rose-950/50 p-4 text-xs font-medium text-rose-700 dark:text-rose-200">
          {dashError}
        </div>
      )}

      {loading && (
        <div className="iq-card rounded-2xl p-5 flex items-center gap-2 text-sm text-[#0c2b8f] dark:text-slate-200">
          <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
          <span>Loading your workspace...</span>
        </div>
      )}

      {!loading && tab === "history" && (
        <div className="iq-card rounded-2xl overflow-hidden">
          <div className="iq-features-header flex items-center justify-between px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">Search History ({history.length})</h2>
            {history.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  await apiFetch("/api/dashboard/history", { method: "DELETE" });
                  setHistory([]);
                }}
                className="flex items-center gap-1.5 rounded-full bg-white/20 hover:bg-white/30 px-3 py-1 text-xs font-bold"
              >
                <Trash2 className="h-3.5 w-3.5" /> Clear History
              </button>
            )}
          </div>
          <div className="p-4">
            {history.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300 p-2">No recorded searches yet.</p>
            ) : (
              <div className="divide-y divide-blue-100 dark:divide-white/10">
                {history.map((h) => (
                  <button
                    key={h.id}
                    type="button"
                    onClick={() => onRunSearch(h.query, h.category)}
                    className="w-full flex items-center justify-between gap-4 px-3 py-3 text-start hover:bg-blue-50/70 dark:hover:bg-white/5 rounded-xl transition-colors"
                  >
                    <p className="text-sm font-bold text-[#0c1d52] dark:text-white truncate">{h.query}</p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                      {h.category.toUpperCase()} · {new Date(h.createdAt).toLocaleString()}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {!loading && tab === "saved" && (
        <div className="iq-card rounded-2xl overflow-hidden">
          <div className="iq-features-header px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">Saved Searches ({savedSearches.length})</h2>
          </div>
          <div className="p-5">
            {savedSearches.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">Save any search from the results page to keep it here.</p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {savedSearches.map((s) => (
                  <div key={s.id} className="iq-tile flex items-center justify-between gap-3 rounded-xl p-4">
                    <button type="button" onClick={() => onRunSearch(s.query, s.category)} className="text-start min-w-0">
                      <p className="text-sm font-bold text-[#0c1d52] dark:text-white truncate hover:text-blue-600">{s.label}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">{s.category.toUpperCase()}</p>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/dashboard/saved/${s.id}`, { method: "DELETE" });
                        setSavedSearches((prev) => prev.filter((item) => item.id !== s.id));
                      }}
                      className="p-1.5 text-slate-400 hover:text-rose-500"
                      aria-label="Delete saved search"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {!loading && tab === "bookmarks" && (
        <div className="iq-card rounded-2xl overflow-hidden">
          <div className="iq-assistant-header px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">Bookmarks ({bookmarks.length})</h2>
          </div>
          <div className="p-5 space-y-3">
            {bookmarks.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">Bookmark any web result, paper, or citation to access it quickly.</p>
            ) : (
              bookmarks.map((b) => (
                <div key={b.id} className="iq-tile flex items-start justify-between gap-4 rounded-xl p-4">
                  <div className="min-w-0 flex-1 space-y-1">
                    <a
                      href={b.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-sm font-bold text-blue-700 dark:text-cyan-300 hover:underline"
                    >
                      <span className="truncate">{b.title}</span>
                      <ExternalLink className="h-3 w-3 shrink-0" />
                    </a>
                    <p className="text-xs text-slate-500 dark:text-slate-400">{b.sourceName || b.url}</p>
                    {b.snippet && <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">{b.snippet}</p>}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiFetch(`/api/dashboard/bookmarks/${b.id}`, { method: "DELETE" });
                      setBookmarks((prev) => prev.filter((item) => item.id !== b.id));
                    }}
                    className="p-1.5 text-slate-400 hover:text-rose-500"
                    aria-label="Remove bookmark"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {!loading && tab === "conversations" && (
        <div className="iq-card rounded-2xl overflow-hidden">
          <div className="iq-assistant-header px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">AI Research Threads ({conversations.length})</h2>
          </div>
          <div className="p-5 space-y-3">
            {conversations.length === 0 ? (
              <p className="text-sm text-slate-600 dark:text-slate-300">Your AI Search threads will automatically appear here.</p>
            ) : (
              conversations.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onRunSearch(c.title, "ai")}
                  className="iq-tile w-full text-start rounded-xl p-4"
                >
                  <p className="text-sm font-bold text-[#0c1d52] dark:text-white truncate">{c.title}</p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Mode: {c.mode} · {c.messages.length} messages · {new Date(c.updatedAt).toLocaleDateString()}
                  </p>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {!loading && tab === "profile" && (
        <div className="max-w-lg iq-card rounded-2xl overflow-hidden">
          <div className="iq-features-header px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">Profile Details</h2>
          </div>
          <div className="p-6 space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-bold text-[#0c2b8f] dark:text-slate-200" htmlFor="dash-name">Display Name</label>
              <input
                id="dash-name"
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white"
              />
            </div>
            <div className="text-xs font-medium text-slate-600 dark:text-slate-300 space-y-1">
              <p>Email: {user.email}</p>
              <p>Role: {user.role}</p>
              <p>Joined: {new Date(user.createdAt).toLocaleDateString()}</p>
            </div>
            <button type="button" onClick={() => void handleSavePrefs()} className="iq-ai-btn rounded-full px-6 py-2.5 text-sm font-bold text-white">
              Save Profile
            </button>
            {saveNotice && <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400">{saveNotice}</p>}
          </div>
        </div>
      )}

      {!loading && tab === "settings" && (
        <div className="max-w-lg iq-card rounded-2xl overflow-hidden">
          <div className="iq-features-header px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">Preferences</h2>
          </div>
          <div className="p-6 space-y-5">
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#0c2b8f] dark:text-slate-200">Interface Language</label>
              <select
                value={language}
                onChange={(e) => onLanguageChange(e.target.value as SupportedLanguage)}
                className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code}>{l.native} ({l.label})</option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#0c2b8f] dark:text-slate-200">Theme</label>
              <div className="flex gap-2">
                {(["light", "dark"] as const).map((th) => (
                  <button
                    key={th}
                    type="button"
                    onClick={() => onThemeChange(th)}
                    className={`flex-1 rounded-full py-2 text-sm font-bold capitalize ${
                      theme === th ? "iq-ai-btn text-white" : "iq-tile text-[#0c2b8f] dark:text-slate-200"
                    }`}
                  >
                    {th}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-bold text-[#0c2b8f] dark:text-slate-200">Default AI Research Mode</label>
              <select
                value={defaultAiMode}
                onChange={(e) => setDefaultAiMode(e.target.value as AiMode)}
                className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white"
              >
                <option value="overview">AI Overview</option>
                <option value="deep">Deep Research</option>
                <option value="summarize">Summarize</option>
                <option value="factcheck">Fact Check</option>
                <option value="compare">Compare</option>
              </select>
            </div>

            <label className="flex items-center gap-2.5 text-sm font-medium text-[#0c1d52] dark:text-slate-200">
              <input type="checkbox" checked={safeSearch} onChange={(e) => setSafeSearch(e.target.checked)} className="rounded accent-blue-600" />
              <span>Enable Safe Search filtering where supported</span>
            </label>

            <button type="button" onClick={() => void handleSavePrefs()} className="iq-ai-btn rounded-full px-6 py-2.5 text-sm font-bold text-white">
              Save Preferences
            </button>
            {saveNotice && <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400">{saveNotice}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
