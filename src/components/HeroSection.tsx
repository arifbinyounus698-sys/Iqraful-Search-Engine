import {
  ArrowRight,
  BookOpen,
  FileText,
  Globe,
  GraduationCap,
  Image as ImageIcon,
  LayoutGrid,
  MapPin,
  MessageCircle,
  Newspaper,
  ShoppingBag,
  Sparkles,
  Video,
} from "lucide-react";
import { BRAND_META } from "../lib/brand";
import type { TranslationPack } from "../lib/i18n";
import type { SearchCategory, SupportedLanguage } from "../types/search";
import { IaLogo } from "./IaLogo";
import { SearchBar } from "./SearchBar";

interface HeroSectionProps {
  query: string;
  onQueryChange: (q: string) => void;
  onSearch: (q: string, category?: SearchCategory) => void;
  onSelectCategory: (cat: SearchCategory) => void;
  onOpenTools: () => void;
  onOpenChat: () => void;
  language: SupportedLanguage;
  t: TranslationPack;
  externalVisualTrigger?: { tab: "upload" | "camera"; nonce: number } | null;
  externalVoiceNonce?: number;
}

const CATEGORY_STRIP: Array<{
  id: SearchCategory | "more";
  labelKey?: SearchCategory;
  fallbackLabel?: string;
  icon: typeof Globe;
  color: string;
  bg: string;
}> = [
  { id: "web", fallbackLabel: "Web Search", icon: Globe, color: "text-white", bg: "bg-gradient-to-br from-sky-400 to-blue-600" },
  { id: "images", labelKey: "images", icon: ImageIcon, color: "text-white", bg: "bg-gradient-to-br from-violet-500 to-blue-600" },
  { id: "videos", labelKey: "videos", icon: Video, color: "text-white", bg: "bg-gradient-to-br from-rose-500 to-red-600" },
  { id: "news", labelKey: "news", icon: Newspaper, color: "text-white", bg: "bg-gradient-to-br from-blue-500 to-indigo-600" },
  { id: "maps", labelKey: "maps", icon: MapPin, color: "text-white", bg: "bg-gradient-to-br from-rose-400 to-red-500" },
  { id: "books", labelKey: "books", icon: BookOpen, color: "text-white", bg: "bg-gradient-to-br from-blue-400 to-blue-700" },
  { id: "pdf", labelKey: "pdf", icon: FileText, color: "text-white", bg: "bg-gradient-to-br from-red-500 to-rose-700" },
  { id: "shopping", labelKey: "shopping", icon: ShoppingBag, color: "text-white", bg: "bg-gradient-to-br from-amber-400 to-orange-500" },
  { id: "academic", labelKey: "academic", icon: GraduationCap, color: "text-white", bg: "bg-gradient-to-br from-indigo-500 to-purple-700" },
  { id: "more", fallbackLabel: "More", icon: LayoutGrid, color: "text-white", bg: "bg-gradient-to-br from-violet-500 to-fuchsia-600" },
];

export function HeroSection({
  query,
  onQueryChange,
  onSearch,
  onSelectCategory,
  onOpenTools,
  onOpenChat,
  language,
  t,
  externalVisualTrigger,
  externalVoiceNonce,
}: HeroSectionProps) {
  return (
    <section className="relative overflow-hidden">
      {/* Subtle sweeping aurora ribbon waves matching the approved reference */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-[56%] -z-0 h-32">
        <div className="iq-aurora-wave-left absolute -left-24 top-0 h-28 w-[58%] rounded-[50%] -rotate-3 opacity-55 dark:opacity-40" />
        <div className="iq-aurora-wave-right absolute -right-24 top-2 h-28 w-[58%] rounded-[50%] rotate-3 opacity-60 dark:opacity-40" />
      </div>

      {/* Left 3D Smiling AI Robot Mascot (desktop & tablet landscape) */}
      <div
        aria-hidden="true"
        className="iq-float iq-hero-robot-art pointer-events-none hidden lg:block absolute left-0 xl:left-[1.5%] top-[6px] w-[300px] xl:w-[360px] h-[310px] xl:h-[345px] z-[1] select-none opacity-95 dark:opacity-90"
      />

      {/* Right Glowing Digital Earth with Orbital Rings (desktop & tablet landscape) */}
      <div
        aria-hidden="true"
        className="iq-hero-earth-art pointer-events-none hidden lg:block absolute right-0 xl:right-[1%] top-[6px] w-[320px] xl:w-[390px] h-[310px] xl:h-[345px] z-[1] select-none opacity-95 dark:opacity-92"
      />

      {/* Center Hero Composition */}
      <div className="relative z-10 mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-8 pt-4 sm:pt-6 pb-6">
        <div className="mx-auto max-w-[780px] text-center flex flex-col items-center">
          {/* Centered Brand Lockup: Official IA Orbital Logo + Iqraful */}
          <div className="flex items-center justify-center gap-2 sm:gap-3">
            <IaLogo className="h-[62px] w-[82px] sm:h-[82px] sm:w-[108px] drop-shadow-[0_10px_22px_rgba(37,99,235,0.28)]" />
            <span className="font-display text-[42px] sm:text-[62px] font-extrabold leading-none tracking-tight iq-wordmark-blue drop-shadow-sm">
              {BRAND_META.name}
            </span>
          </div>

          {/* Primary Headline: Royal Blue + Vivid Magenta-Pink */}
          <h1 className="mt-1 font-display text-[clamp(1.9rem,3.6vw,2.75rem)] font-extrabold leading-tight tracking-tight [text-wrap:balance]">
            <span className="text-[#0c35c9] dark:text-sky-200">
              {t.tagline.split(" ").slice(0, 2).join(" ")}
            </span>{" "}
            <span className="iq-gradient-text">
              {t.tagline.split(" ").slice(2).join(" ")}
            </span>
          </h1>

          {/* Subtitle flanked by sleek gradient rules */}
          <div className="mt-1.5 flex items-center justify-center gap-3 w-full max-w-lg">
            <span className="h-[1.5px] flex-1 bg-gradient-to-r from-transparent to-blue-600/60 dark:to-cyan-400/60" />
            <p className="text-xs sm:text-[15px] font-bold text-[#0c2675] dark:text-slate-100 whitespace-nowrap">
              {t.secondaryTagline}
            </p>
            <span className="h-[1.5px] flex-1 bg-gradient-to-l from-transparent to-blue-600/60 dark:to-cyan-400/60" />
          </div>

          {/* Centered White Pill Search Bar */}
          <div className="mt-5 w-full max-w-[690px]">
            <SearchBar
              query={query}
              onQueryChange={onQueryChange}
              onSearch={onSearch}
              language={language}
              t={t}
              externalVisualTrigger={externalVisualTrigger}
              externalVoiceNonce={externalVoiceNonce}
            />
          </div>

          {/* Compact CTA row directly below search bar: existing Try AI Search + new Anonymous Chat */}
          <div className="mt-3.5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => onSearch(query.trim() || "What are the major AI and science breakthroughs this year?", "ai")}
              className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-[#1e1b6e] via-[#311f91] to-[#1a3394] border border-cyan-300/35 px-4 sm:px-5 py-1.5 text-xs font-semibold text-white shadow-lg shadow-indigo-950/30 hover:brightness-115 transition-all"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-300" />
              <span>Try AI Search — Get direct answers with sources</span>
              <ArrowRight className="h-3.5 w-3.5 text-cyan-300 rtl:rotate-180" />
            </button>

            <button
              type="button"
              onClick={onOpenChat}
              className="group inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-[#2563eb] via-[#7c3aed] to-[#db2777] border border-white/45 px-4 sm:px-5 py-1.5 text-xs font-bold text-white shadow-lg shadow-fuchsia-950/30 hover:brightness-110 transition-all cursor-pointer"
            >
              <span className="flex items-center -space-x-1">
                <MessageCircle className="h-3.5 w-3.5 text-cyan-200" />
                <Globe className="h-3.5 w-3.5 text-white" />
              </span>
              <span>Anonymous Chat</span>
              <span className="hidden sm:inline text-white/85 font-medium">— Talk to People Around the World</span>
              <ArrowRight className="h-3.5 w-3.5 text-cyan-200 transition-transform group-hover:translate-x-0.5 rtl:rotate-180" />
            </button>
          </div>
        </div>

        {/* Floating White Glass 10-Category Icon Strip (exact reference row) */}
        <div className="iq-card mt-7 rounded-2xl p-2 sm:p-2.5">
          <div className="grid grid-cols-5 lg:grid-cols-10 gap-1.5">
            {CATEGORY_STRIP.map(({ id, labelKey, fallbackLabel, icon: Icon, color, bg }) => {
              const label =
                id === "web"
                  ? language === "en"
                    ? "Web Search"
                    : t.categories.web
                  : labelKey
                    ? t.categories[labelKey]
                    : fallbackLabel ?? id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    if (id === "more") onOpenTools();
                    else onSelectCategory(id);
                  }}
                  className="group flex flex-col items-center justify-center gap-1.5 rounded-xl bg-white/75 hover:bg-blue-50/95 dark:bg-white/[0.04] dark:hover:bg-white/10 py-2.5 px-1 transition-all border border-transparent hover:border-blue-200/80 dark:hover:border-cyan-400/30"
                >
                  <span
                    className={`flex h-9 w-9 items-center justify-center rounded-xl ${bg} shadow-md transition-transform group-hover:scale-105`}
                  >
                    <Icon className={`h-5 w-5 ${color}`} />
                  </span>
                  <span className="text-[11px] sm:text-xs font-bold text-[#0c1d52] dark:text-slate-100 leading-tight text-center whitespace-nowrap">
                    {label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
