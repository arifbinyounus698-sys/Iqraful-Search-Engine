import { useState, useRef, useEffect } from "react";
import {
  ChevronDown,
  Globe,
  Home,
  Menu,
  Moon,
  Sun,
  X,
  BookOpen,
  FileText,
  GraduationCap,
  ShoppingBag,
  LayoutDashboard,
  Shield,
  LogOut,
  User as UserIcon,
  UserPlus,
  MapPin,
} from "lucide-react";
import { BRAND_META } from "../lib/brand";
import { LANGUAGES, type TranslationPack } from "../lib/i18n";
import type { AppView, SearchCategory, SupportedLanguage, UserProfile } from "../types/search";
import { IaLogo } from "./IaLogo";

interface HeaderProps {
  activeView: AppView;
  activeCategory: SearchCategory;
  language: SupportedLanguage;
  theme: "dark" | "light";
  user: UserProfile | null;
  t: TranslationPack;
  onNavigate: (view: AppView, category?: SearchCategory) => void;
  onLanguageChange: (lang: SupportedLanguage) => void;
  onThemeToggle: () => void;
  onOpenAuth: (mode: "login" | "register") => void;
  onSignOut: () => void;
}

export function Header({
  activeView,
  activeCategory,
  language,
  theme,
  user,
  t,
  onNavigate,
  onLanguageChange,
  onThemeToggle,
  onOpenAuth,
  onSignOut,
}: HeaderProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const langRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
      if (langRef.current && !langRef.current.contains(e.target as Node)) setLangOpen(false);
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const currentLang = LANGUAGES.find((l) => l.code === language) ?? LANGUAGES[0];

  const isNavActive = (view: AppView, category?: SearchCategory) => {
    if (view === "home") return activeView === "home";
    if (view === "tools") return activeView === "tools";
    return activeView === "results" && activeCategory === category;
  };

  const navBtnClass = (active: boolean) =>
    `flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-semibold whitespace-nowrap shrink-0 transition-all ${
      active
        ? "bg-blue-100/95 text-[#1742d8] shadow-sm dark:bg-blue-500/25 dark:text-cyan-200"
        : "text-[#16275e] hover:bg-blue-50/90 hover:text-[#1742d8] dark:text-slate-200 dark:hover:bg-white/10 dark:hover:text-white"
    }`;

  return (
    <header className="sticky top-0 z-40">
      <div className="mx-auto flex h-[68px] max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        {/* Left: Official IA Orbital Logo + Iqraful Wordmark */}
        <button
          type="button"
          onClick={() => onNavigate("home")}
          className="flex items-center gap-1.5 shrink-0 whitespace-nowrap focus-visible:rounded-lg"
          aria-label="Iqraful Home"
        >
          <IaLogo className="h-10 w-[52px] drop-shadow-md" />
          <span className="font-display text-[24px] font-extrabold tracking-tight iq-wordmark-blue">
            {BRAND_META.name}
          </span>
        </button>

        {/* Center: Frosted White Glass Navigation Pill (matches reference bar) */}
        <nav
          className="iq-nav-pill hidden lg:flex items-center gap-0.5 rounded-full px-2 py-1"
          aria-label="Primary Navigation"
        >
          <button
            type="button"
            onClick={() => onNavigate("home")}
            className={navBtnClass(isNavActive("home"))}
          >
            <Home className="h-3.5 w-3.5" />
            <span>{t.nav.home}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("tools")}
            className={navBtnClass(isNavActive("tools"))}
          >
            <span>{t.nav.allTools}</span>
            <ChevronDown className="h-3 w-3 opacity-70" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate("results", "ai")}
            className={navBtnClass(isNavActive("results", "ai"))}
          >
            <span>{t.nav.aiSearch}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("results", "images")}
            className={navBtnClass(isNavActive("results", "images"))}
          >
            <span>{t.nav.images}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("results", "videos")}
            className={navBtnClass(isNavActive("results", "videos"))}
          >
            <span>{t.nav.videos}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("results", "news")}
            className={navBtnClass(isNavActive("results", "news"))}
          >
            <span>{t.nav.news}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate("results", "maps")}
            className={navBtnClass(isNavActive("results", "maps"))}
          >
            <MapPin className="h-3.5 w-3.5 text-blue-600 dark:text-cyan-400" />
            <span>{t.nav.maps}</span>
          </button>

          {/* More Dropdown */}
          <div className="relative" ref={moreRef}>
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className={navBtnClass(
                activeView === "dashboard" ||
                  activeView === "admin" ||
                  (activeView === "results" && ["academic", "books", "pdf", "shopping"].includes(activeCategory))
              )}
              aria-expanded={moreOpen}
            >
              <span>{t.nav.more}</span>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>
            {moreOpen && (
              <div className="iq-card absolute end-0 mt-2.5 w-52 rounded-2xl p-1.5 z-50">
                {[
                  { label: t.categories.academic, icon: GraduationCap, cat: "academic" as SearchCategory, color: "text-indigo-600 dark:text-indigo-400" },
                  { label: t.categories.books, icon: BookOpen, cat: "books" as SearchCategory, color: "text-blue-600 dark:text-blue-400" },
                  { label: t.categories.pdf, icon: FileText, cat: "pdf" as SearchCategory, color: "text-rose-600 dark:text-rose-400" },
                  { label: t.categories.shopping, icon: ShoppingBag, cat: "shopping" as SearchCategory, color: "text-amber-600 dark:text-amber-400" },
                ].map(({ label, icon: Icon, cat, color }) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false);
                      onNavigate("results", cat);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm font-medium text-[#0c1d52] hover:bg-blue-50 dark:text-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                  >
                    <Icon className={`h-4 w-4 ${color}`} />
                    <span>{label}</span>
                  </button>
                ))}
                <div className="my-1.5 h-px bg-blue-100 dark:bg-white/10" />
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onNavigate("dashboard");
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm font-medium text-[#0c1d52] hover:bg-blue-50 dark:text-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                >
                  <LayoutDashboard className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                  <span>{t.nav.dashboard}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onNavigate("admin");
                  }}
                  className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-start text-sm font-medium text-[#0c1d52] hover:bg-blue-50 dark:text-slate-100 dark:hover:bg-white/10 whitespace-nowrap"
                >
                  <Shield className="h-4 w-4 text-pink-600 dark:text-pink-400" />
                  <span>{t.nav.admin}</span>
                </button>
              </div>
            )}
          </div>
        </nav>

        {/* Right Controls: Moon/Sun, Globe EN, Sign In, Create Account */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onThemeToggle}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/30 hover:bg-white/50 dark:bg-white/10 dark:hover:bg-white/20 text-[#0c2b8f] dark:text-amber-300 backdrop-blur-md border border-white/40 dark:border-white/15 transition-colors shrink-0"
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Light Mode" : "Dark Mode"}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4 fill-current" />}
          </button>

          {/* Language Selector */}
          <div className="relative hidden sm:block" ref={langRef}>
            <button
              type="button"
              onClick={() => setLangOpen((v) => !v)}
              className="flex h-9 items-center gap-1.5 rounded-full bg-white/30 hover:bg-white/50 dark:bg-white/10 dark:hover:bg-white/20 border border-white/45 dark:border-white/15 backdrop-blur-md px-3 text-xs font-bold text-[#0c2b8f] dark:text-white whitespace-nowrap shrink-0 transition-colors"
              aria-label="Select Language"
            >
              <Globe className="h-4 w-4" />
              <span>{currentLang.code.toUpperCase()}</span>
              <ChevronDown className="h-3 w-3 opacity-80" />
            </button>
            {langOpen && (
              <div className="iq-card absolute end-0 mt-2 w-44 rounded-2xl p-1.5 z-50">
                {LANGUAGES.map((lang) => (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() => {
                      onLanguageChange(lang.code);
                      setLangOpen(false);
                    }}
                    className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-sm whitespace-nowrap ${
                      lang.code === language
                        ? "bg-blue-100 text-blue-700 dark:bg-blue-500/25 dark:text-cyan-200 font-semibold"
                        : "text-[#0c1d52] hover:bg-blue-50 dark:text-slate-200 dark:hover:bg-white/10"
                    }`}
                  >
                    <span>{lang.native}</span>
                    <span className="text-xs opacity-65">{lang.code.toUpperCase()}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Auth Buttons (Desktop) */}
          <div className="hidden md:flex items-center gap-2 shrink-0">
            {user ? (
              <>
                <button
                  type="button"
                  onClick={() => onNavigate("dashboard")}
                  className="iq-signin-btn flex h-9 items-center gap-1.5 rounded-full border border-white/50 px-3.5 text-xs font-semibold text-white whitespace-nowrap"
                >
                  <UserIcon className="h-3.5 w-3.5" />
                  <span className="max-w-[110px] truncate">{user.displayName}</span>
                </button>
                <button
                  type="button"
                  onClick={onSignOut}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-white/35 hover:bg-rose-500 hover:text-white dark:bg-white/10 text-[#0c2b8f] dark:text-white border border-white/45 transition-colors"
                  aria-label={t.nav.signOut}
                  title={t.nav.signOut}
                >
                  <LogOut className="h-4 w-4" />
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => onOpenAuth("login")}
                  className="iq-signin-btn flex h-9 items-center gap-1.5 rounded-full border border-white/55 px-4 text-xs font-semibold text-white hover:brightness-110 transition-all whitespace-nowrap shrink-0"
                >
                  <UserIcon className="h-3.5 w-3.5" />
                  <span>{t.nav.signIn}</span>
                </button>
                <button
                  type="button"
                  onClick={() => onOpenAuth("register")}
                  className="iq-create-btn flex h-9 items-center gap-1.5 rounded-full border border-white/55 px-4 text-xs font-semibold text-white hover:brightness-110 transition-all whitespace-nowrap shrink-0"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>{t.nav.createAccount}</span>
                </button>
              </>
            )}
          </div>

          {/* Mobile Drawer Trigger */}
          <button
            type="button"
            onClick={() => setMobileOpen((v) => !v)}
            className="flex lg:hidden h-9 w-9 items-center justify-center rounded-full bg-white/60 dark:bg-white/10 border border-white/70 dark:border-white/15 text-[#0c2b8f] dark:text-white shrink-0"
            aria-label="Toggle Menu"
          >
            {mobileOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Mobile Navigation Sheet */}
      {mobileOpen && (
        <div className="lg:hidden mx-3 mb-2 iq-card rounded-2xl p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {[
              { label: t.nav.home, view: "home" as AppView },
              { label: t.nav.allTools, view: "tools" as AppView },
              { label: t.nav.aiSearch, view: "results" as AppView, cat: "ai" as SearchCategory },
              { label: t.nav.images, view: "results" as AppView, cat: "images" as SearchCategory },
              { label: t.nav.videos, view: "results" as AppView, cat: "videos" as SearchCategory },
              { label: t.nav.news, view: "results" as AppView, cat: "news" as SearchCategory },
              { label: t.nav.maps, view: "results" as AppView, cat: "maps" as SearchCategory },
              { label: t.categories.academic, view: "results" as AppView, cat: "academic" as SearchCategory },
              { label: t.categories.books, view: "results" as AppView, cat: "books" as SearchCategory },
              { label: t.categories.pdf, view: "results" as AppView, cat: "pdf" as SearchCategory },
              { label: t.categories.shopping, view: "results" as AppView, cat: "shopping" as SearchCategory },
              { label: t.nav.dashboard, view: "dashboard" as AppView },
              { label: t.nav.admin, view: "admin" as AppView },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onNavigate(item.view, item.cat);
                }}
                className={`rounded-xl px-3 py-2 text-start text-sm font-semibold ${
                  isNavActive(item.view, item.cat)
                    ? "bg-blue-100 text-blue-700 dark:bg-blue-500/25 dark:text-cyan-200"
                    : "text-[#0c1d52] hover:bg-blue-50 dark:text-slate-200 dark:hover:bg-white/10"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 border-t border-blue-100 dark:border-white/10 pt-3">
            {LANGUAGES.map((lang) => (
              <button
                key={lang.code}
                type="button"
                onClick={() => onLanguageChange(lang.code)}
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  lang.code === language
                    ? "iq-ai-btn text-white"
                    : "bg-blue-50 text-[#0c2b8f] dark:bg-white/10 dark:text-slate-200"
                }`}
              >
                {lang.native}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 border-t border-blue-100 dark:border-white/10 pt-3">
            {user ? (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onSignOut();
                }}
                className="w-full rounded-full border border-blue-200 dark:border-white/20 py-2.5 text-sm font-semibold text-[#0c1d52] dark:text-white"
              >
                {t.nav.signOut} ({user.displayName})
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onOpenAuth("login");
                  }}
                  className="iq-signin-btn flex-1 rounded-full py-2.5 text-sm font-semibold text-white"
                >
                  {t.nav.signIn}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    onOpenAuth("register");
                  }}
                  className="iq-create-btn flex-1 rounded-full py-2.5 text-sm font-semibold text-white"
                >
                  {t.nav.createAccount}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </header>
  );
}
