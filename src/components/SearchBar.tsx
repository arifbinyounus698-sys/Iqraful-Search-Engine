import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Camera,
  Mic,
  MicOff,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import { ensureFontForText } from "../lib/fontLoader";
import { getSpeechLang, type TranslationPack } from "../lib/i18n";
import type { SearchCategory, SupportedLanguage } from "../types/search";

const VisualSearchModal = lazy(() =>
  import("./VisualSearchModal").then((m) => ({ default: m.VisualSearchModal }))
);

interface SearchBarProps {
  query: string;
  onQueryChange: (q: string) => void;
  onSearch: (q: string, category?: SearchCategory) => void;
  language: SupportedLanguage;
  t: TranslationPack;
  compact?: boolean;
  defaultCategory?: SearchCategory;
  externalVisualTrigger?: { tab: "upload" | "camera"; nonce: number } | null;
  externalVoiceNonce?: number;
}

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
}

export function SearchBar({
  query,
  onQueryChange,
  onSearch,
  language,
  t,
  compact = false,
  defaultCategory = "web",
  externalVisualTrigger = null,
  externalVoiceNonce = 0,
}: SearchBarProps) {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);

  // Lazy Image / Camera Visual Search modal state
  const [visualOpen, setVisualOpen] = useState(false);
  const [visualTab, setVisualTab] = useState<"upload" | "camera">("upload");
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (externalVisualTrigger && externalVisualTrigger.nonce > 0) {
      setVisualTab(externalVisualTrigger.tab);
      setVisualOpen(true);
    }
  }, [externalVisualTrigger]);

  useEffect(() => {
    if (externalVoiceNonce > 0) {
      handleVoiceSearch();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalVoiceNonce]);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener("mousedown", onOutside);
    return () => document.removeEventListener("mousedown", onOutside);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (q) ensureFontForText(q);
    if (q.length < 2 || !showSuggestions) {
      setSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await apiFetch<{ suggestions: string[] }>(
          `/api/search/suggest?q=${encodeURIComponent(q)}&lang=${language}`
        );
        setSuggestions(res.suggestions ?? []);
      } catch {
        setSuggestions([]);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [query, language, showSuggestions]);

  const handleVoiceSearch = () => {
    setVoiceNotice(null);
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceNotice("Voice search is not supported in this browser. Try Chrome, Edge, or Safari.");
      return;
    }
    try {
      const rec = new SpeechRec();
      const hasBn = /[\u0980-\u09FF]/.test(query);
      rec.lang = hasBn ? "bn-BD" : getSpeechLang(language);
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      setListening(true);
      rec.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript?.normalize("NFC").trim();
        if (transcript) {
          ensureFontForText(transcript);
          onQueryChange(transcript);
          setListening(false);
          onSearch(transcript, defaultCategory);
        }
      };
      rec.onerror = (ev) => {
        setListening(false);
        if (ev.error === "not-allowed") {
          setVoiceNotice("Microphone permission denied. Please allow microphone access to use voice search.");
        } else {
          setVoiceNotice("Could not capture speech. Please try again.");
        }
      };
      rec.onend = () => setListening(false);
      rec.start();
    } catch {
      setListening(false);
      setVoiceNotice("Unable to start voice recognition.");
    }
  };

  const submitForm = (e: React.FormEvent, targetCategory?: SearchCategory) => {
    e.preventDefault();
    const cleaned = query.trim();
    if (!cleaned) return;
    setShowSuggestions(false);
    onSearch(cleaned, targetCategory ?? defaultCategory);
  };

  return (
    <div className="relative w-full" ref={wrapperRef}>
      <form
        onSubmit={(e) => submitForm(e)}
        className={`iq-search-shell flex items-center gap-2 rounded-full transition-shadow ${
          compact ? "ps-4 pe-1.5 py-1.5" : "ps-5 pe-1.5 py-1.5 sm:py-2"
        }`}
      >
        <Search className={`shrink-0 text-[#1d4ed8] dark:text-cyan-400 ${compact ? "h-4.5 w-4.5" : "h-5 w-5"}`} />
        <input
          type="search"
          value={query}
          onFocus={() => setShowSuggestions(true)}
          onChange={(e) => {
            onQueryChange(e.target.value);
            setShowSuggestions(true);
          }}
          placeholder={language === "en" ? "Search anything... (Ask anything!)" : t.searchPlaceholder}
          aria-label="Search Iqraful"
          className={`flex-1 min-w-0 bg-transparent text-[#0c1d52] placeholder:text-slate-500 dark:text-white dark:placeholder:text-slate-400 focus:outline-none font-medium ${
            compact ? "text-sm" : "text-sm sm:text-[15px]"
          }`}
        />
        {query && (
          <button
            type="button"
            onClick={() => {
              onQueryChange("");
              setSuggestions([]);
            }}
            className="rounded-full p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white shrink-0"
            aria-label="Clear search"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleVoiceSearch}
            title={t.voiceSearch}
            aria-label={t.voiceSearch}
            className={`flex h-9 w-9 items-center justify-center rounded-full transition-colors ${
              listening
                ? "bg-rose-500 text-white"
                : "text-[#1d4ed8] hover:bg-blue-100 dark:text-cyan-300 dark:hover:bg-white/10"
            }`}
          >
            {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={() => {
              setVisualTab("upload");
              setVisualOpen(true);
            }}
            title={t.visualSearch}
            aria-label={t.visualSearch}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#1d4ed8] hover:bg-blue-100 dark:text-violet-300 dark:hover:bg-white/10 transition-colors"
          >
            <Camera className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={(e) => submitForm(e, "ai")}
            className={`iq-ai-btn flex items-center gap-1.5 rounded-full font-bold text-white transition-all whitespace-nowrap shrink-0 ${
              compact ? "h-9 px-4 text-xs" : "h-10 sm:h-11 px-4 sm:px-6 text-xs sm:text-sm"
            }`}
          >
            <Sparkles className="h-4 w-4" />
            <span>{t.aiSearchBtn}</span>
          </button>
        </div>
      </form>

      {voiceNotice && (
        <p className="mt-2 text-center text-xs font-medium text-rose-700 dark:text-rose-300">{voiceNotice}</p>
      )}

      {/* Live Autocomplete Suggestions */}
      {showSuggestions && suggestions.length > 0 && (
        <div
          role="listbox"
          className="iq-card absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-2xl"
        >
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => {
                onQueryChange(suggestion);
                setShowSuggestions(false);
                onSearch(suggestion, defaultCategory);
              }}
              className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-sm text-[#0c1d52] hover:bg-blue-50 dark:text-slate-100 dark:hover:bg-white/10 transition-colors"
            >
              <Search className="h-3.5 w-3.5 shrink-0 text-blue-500" />
              <span className="truncate font-medium">{suggestion}</span>
            </button>
          ))}
        </div>
      )}

      {/* Lazy-loaded Image & Camera Visual Search Modal */}
      {visualOpen && (
        <Suspense fallback={null}>
          <VisualSearchModal
            initialTab={visualTab}
            language={language}
            t={t}
            onClose={() => setVisualOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
