import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Camera,
  Loader2,
  Mic,
  MicOff,
  Search,
  Sparkles,
  Upload,
  X,
  ExternalLink,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import { getSpeechLang, type TranslationPack } from "../lib/i18n";
import type { Citation, SearchCategory, SupportedLanguage } from "../types/search";

const MarkdownContent = lazy(() =>
  import("./MarkdownContent").then((m) => ({ default: m.MarkdownContent }))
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

  // Image / Camera Visual Search modal
  const [visualOpen, setVisualOpen] = useState(false);
  const [visualTab, setVisualTab] = useState<"upload" | "camera">("upload");
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [visualMime, setVisualMime] = useState<"image/jpeg" | "image/png" | "image/webp">("image/jpeg");
  const [visualPrompt, setVisualPrompt] = useState("");
  const [visualLoading, setVisualLoading] = useState(false);
  const [visualError, setVisualError] = useState<string | null>(null);
  const [visualResult, setVisualResult] = useState<{ answer: string; citations: Citation[] } | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (externalVisualTrigger && externalVisualTrigger.nonce > 0) {
      setVisualTab(externalVisualTrigger.tab);
      setVisualError(null);
      setVisualResult(null);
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

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (!visualOpen || visualTab !== "camera") {
      stopCamera();
    }
    return () => stopCamera();
  }, [visualOpen, visualTab]);

  const startCamera = async () => {
    setVisualError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setVisualError("Your browser does not support camera access. Please upload an image instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch {
      setVisualError("Camera permission was denied or no camera was detected.");
    }
  };

  const captureFromCamera = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(video.videoWidth || 640, 1280);
    canvas.height = Math.round((canvas.width / (video.videoWidth || 640)) * (video.videoHeight || 480));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    setPreviewDataUrl(dataUrl);
    setVisualMime("image/jpeg");
    stopCamera();
  };

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setVisualError("Please choose a JPEG, PNG, or WebP image.");
      return;
    }
    if (file.size > 3_500_000) {
      setVisualError("Please choose an image smaller than 3.5 MB.");
      return;
    }
    setVisualError(null);
    setVisualResult(null);
    setVisualMime(file.type as "image/jpeg" | "image/png" | "image/webp");
    const reader = new FileReader();
    reader.onload = () => setPreviewDataUrl(String(reader.result));
    reader.readAsDataURL(file);
  };

  const runVisualAnalysis = async () => {
    if (!previewDataUrl) return;
    setVisualLoading(true);
    setVisualError(null);
    setVisualResult(null);
    try {
      const base64 = previewDataUrl.split(",")[1] ?? "";
      const res = await apiFetch<{ answer: string; citations: Citation[] }>("/api/ai/vision", {
        method: "POST",
        body: JSON.stringify({
          imageBase64: base64,
          mimeType: visualMime,
          prompt: visualPrompt.trim() || undefined,
          language,
        }),
      });
      setVisualResult(res);
    } catch (err) {
      setVisualError((err as Error).message || "Visual analysis failed.");
    } finally {
      setVisualLoading(false);
    }
  };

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
              setVisualError(null);
              setVisualResult(null);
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

      {/* Image & Camera Visual Search Modal */}
      {visualOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="Visual and Camera Search"
        >
          <div className="iq-card w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl">
            <div className="iq-assistant-header flex items-center justify-between gap-4 px-6 py-4 text-white">
              <div>
                <h2 className="font-display text-lg font-bold">{t.visualSearch}</h2>
                <p className="text-xs text-white/90">
                  Upload an image or capture from your camera for grounded AI visual identification.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  setVisualOpen(false);
                }}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20 hover:bg-white/30"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-5 sm:p-6 space-y-4">
              <div className="flex items-center gap-1 rounded-full bg-blue-100/80 dark:bg-white/10 p-1 w-fit">
                <button
                  type="button"
                  onClick={() => setVisualTab("upload")}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    visualTab === "upload"
                      ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm"
                      : "text-[#0c2b8f] dark:text-slate-300"
                  }`}
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Upload Image</span>
                </button>
                <button
                  type="button"
                  onClick={() => setVisualTab("camera")}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                    visualTab === "camera"
                      ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm"
                      : "text-[#0c2b8f] dark:text-slate-300"
                  }`}
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>Camera Capture</span>
                </button>
              </div>

              {visualTab === "upload" ? (
                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={(e) => handleFileChange(e.target.files?.[0])}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="iq-tile flex w-full flex-col items-center justify-center rounded-2xl border-dashed py-8 px-4 text-center"
                  >
                    <Upload className="h-6 w-6 text-blue-600 dark:text-cyan-400 mb-2" />
                    <span className="text-sm font-semibold text-[#0c1d52] dark:text-white">
                      Click to select a JPEG, PNG, or WebP image
                    </span>
                    <span className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      Maximum file size: 3.5 MB
                    </span>
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="overflow-hidden rounded-2xl bg-slate-950 aspect-video flex items-center justify-center">
                    <video ref={videoRef} playsInline muted className={`h-full w-full object-cover ${cameraActive ? "block" : "hidden"}`} />
                    {!cameraActive && (
                      <button
                        type="button"
                        onClick={startCamera}
                        className="iq-ai-btn rounded-full px-5 py-2.5 text-sm font-bold text-white"
                      >
                        Enable Camera
                      </button>
                    )}
                  </div>
                  {cameraActive && (
                    <button
                      type="button"
                      onClick={captureFromCamera}
                      className="iq-ai-btn w-full rounded-full py-2.5 text-sm font-bold text-white"
                    >
                      Capture Photo
                    </button>
                  )}
                </div>
              )}

              {previewDataUrl && (
                <div className="space-y-3">
                  <div className="overflow-hidden rounded-2xl border border-blue-200 dark:border-white/15 max-h-64 bg-slate-950 flex items-center justify-center">
                    <img
                      src={previewDataUrl}
                      alt="Selected for visual search"
                      className="max-h-64 w-auto object-contain"
                    />
                  </div>
                  <input
                    type="text"
                    value={visualPrompt}
                    onChange={(e) => setVisualPrompt(e.target.value)}
                    placeholder="Optional question about this image (e.g., What landmark or plant is this?)"
                    className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:border-blue-500"
                  />
                  <button
                    type="button"
                    disabled={visualLoading}
                    onClick={runVisualAnalysis}
                    className="iq-ai-btn flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-bold text-white disabled:opacity-60"
                  >
                    {visualLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                    <span>{visualLoading ? "Analyzing Image..." : "Analyze & Search Web"}</span>
                  </button>
                </div>
              )}

              {visualError && (
                <p className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
                  {visualError}
                </p>
              )}

              {visualResult && (
                <div className="iq-tile rounded-2xl p-4 space-y-4">
                  <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                    <Suspense fallback={<div className="text-xs text-slate-500">Formatting response...</div>}>
                      <MarkdownContent>{visualResult.answer}</MarkdownContent>
                    </Suspense>
                  </div>
                  {visualResult.citations.length > 0 && (
                    <div className="border-t border-blue-200/80 dark:border-white/10 pt-3">
                      <p className="text-xs font-bold text-[#0c2b8f] dark:text-cyan-300 mb-2">
                        Verified Web Sources
                      </p>
                      <div className="flex flex-col gap-1.5">
                        {visualResult.citations.map((c) => (
                          <a
                            key={c.url}
                            href={c.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between gap-2 text-xs font-medium text-blue-700 dark:text-cyan-400 hover:underline"
                          >
                            <span className="truncate">{c.title}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
