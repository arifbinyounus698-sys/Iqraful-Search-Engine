import { ArrowUp, Heart, Globe, Mail, Shield, BookOpen } from "lucide-react";
import { BRAND_META } from "../lib/brand";
import type { TranslationPack } from "../lib/i18n";
import type { AppView, SearchCategory } from "../types/search";
import { IaLogo } from "./IaLogo";

interface FooterProps {
  t: TranslationPack;
  onNavigate: (view: AppView, category?: SearchCategory) => void;
  onOpenInfo?: (section: "about" | "privacy" | "terms" | "help") => void;
}

export function Footer({ onNavigate, onOpenInfo }: FooterProps) {
  return (
    <footer className="iq-footer-navy text-white">
      <div className="mx-auto max-w-[1440px] px-4 sm:px-6 lg:px-8 py-3 flex flex-col md:flex-row items-center justify-between gap-3">
        {/* Left: IA Logo + Iqraful | Heart + Developed: Arif Bin Younus */}
        <div className="flex flex-wrap items-center justify-center md:justify-start gap-3">
          <button
            type="button"
            onClick={() => onNavigate("home")}
            className="flex items-center gap-1.5 shrink-0"
          >
            <IaLogo className="h-7 w-9" />
            <span className="font-display text-lg font-extrabold tracking-tight text-white">
              {BRAND_META.name}
            </span>
          </button>
          <span aria-hidden="true" className="hidden sm:inline h-4 w-px bg-cyan-400/35" />
          <p className="flex items-center gap-1.5 text-xs sm:text-[13px] font-medium text-blue-100">
            <Heart className="h-3.5 w-3.5 text-rose-500 fill-rose-500 shrink-0" />
            <span>
              Developed: <strong className="text-white font-bold">{BRAND_META.developer}</strong>
            </span>
          </p>
        </div>

        {/* Center Tagline */}
        <div className="hidden xl:flex items-center gap-3 flex-1 max-w-md justify-center">
          <span className="h-px flex-1 bg-gradient-to-r from-transparent to-cyan-400/70" />
          <span className="font-display text-xs italic font-semibold text-cyan-100 whitespace-nowrap">
            {BRAND_META.footerTagline}
          </span>
          <span className="h-px flex-1 bg-gradient-to-l from-transparent to-cyan-400/70" />
        </div>

        {/* Right: Links + Action Icons + Scroll Top */}
        <div className="flex items-center gap-3 flex-wrap justify-center">
          <nav className="flex items-center gap-2.5 text-xs font-medium text-blue-100" aria-label="Footer links">
            {(["about", "privacy", "terms", "help"] as const).map((sec, idx) => (
              <span key={sec} className="flex items-center gap-2.5">
                {idx > 0 && <span aria-hidden="true" className="text-cyan-400/40">|</span>}
                <button
                  type="button"
                  onClick={() => (onOpenInfo ? onOpenInfo(sec) : onNavigate("tools"))}
                  className="capitalize hover:text-cyan-300 transition-colors"
                >
                  {sec}
                </button>
              </span>
            ))}
          </nav>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onNavigate("results", "web")}
              aria-label="Global Web Search"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600/80 hover:bg-blue-500 text-white transition-colors"
            >
              <Globe className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate("results", "books")}
              aria-label="Books Library"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-600/80 hover:bg-indigo-500 text-white transition-colors"
            >
              <BookOpen className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate("admin")}
              aria-label="Admin Control Center"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-violet-600/80 hover:bg-violet-500 text-white transition-colors"
            >
              <Shield className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => (onOpenInfo ? onOpenInfo("help") : onNavigate("tools"))}
              aria-label="Help & Contact"
              className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/90 hover:bg-sky-400 text-white transition-colors"
            >
              <Mail className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
            aria-label="Scroll to top"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-gradient-to-br from-sky-400 to-blue-600 border border-white/50 text-white shadow-lg hover:brightness-110 transition-all"
          >
            <ArrowUp className="h-4 w-4" />
          </button>
        </div>
      </div>
    </footer>
  );
}
