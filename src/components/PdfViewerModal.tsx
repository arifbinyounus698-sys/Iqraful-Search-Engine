import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Loader2,
  Search,
  Sparkles,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
  Check,
  AlertCircle,
} from "lucide-react";
import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiFetch } from "../lib/api";
import type { SupportedLanguage, UserProfile } from "../types/search";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfViewerDocument {
  title: string;
  url: string;
  pdfUrl?: string;
  authors?: string[];
  year?: string;
  provider?: string;
  description?: string;
  category: "academic" | "books" | "pdf";
}

type SummaryStyle = "executive" | "takeaways" | "methods" | "bullets" | "simple";

interface PdfViewerModalProps {
  doc: PdfViewerDocument;
  language: SupportedLanguage;
  user: UserProfile | null;
  onClose: () => void;
  onRequireAuth: () => void;
  onBookmark: (item: {
    title: string;
    url: string;
    snippet?: string;
    category?: string;
    sourceName?: string;
  }) => void;
}

const SUMMARY_STYLES: Array<{ id: SummaryStyle; label: string }> = [
  { id: "executive", label: "Executive" },
  { id: "takeaways", label: "Key Takeaways" },
  { id: "methods", label: "Methods" },
  { id: "bullets", label: "Bullet Brief" },
  { id: "simple", label: "Simple" },
];

const MAX_EXTRACTED_PAGES = 40;
const MAX_LOCAL_PDF_BYTES = 20 * 1024 * 1024;

function isSafeHttpUrlClient(urlStr?: string): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function renderHighlightedText(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(${escaped})`, "gi");
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark key={idx} className="rounded bg-amber-200 dark:bg-amber-400/40 px-0.5 text-slate-900 dark:text-white">
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    )
  );
}

export function PdfViewerModal({
  doc,
  language,
  user,
  onClose,
  onRequireAuth,
  onBookmark,
}: PdfViewerModalProps) {
  const targetUrl = doc.pdfUrl || doc.url;
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [resolvedUrl, setResolvedUrl] = useState<string>(targetUrl);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [pageNum, setPageNum] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [zoom, setZoom] = useState(1.15);

  const [loadingPdf, setLoadingPdf] = useState(false);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [renderLoading, setRenderLoading] = useState(false);

  const [pageTexts, setPageTexts] = useState<string[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [extractedPagesCount, setExtractedPagesCount] = useState(0);
  const [textScope, setTextScope] = useState<"all" | "page">("all");
  const [textSearch, setTextSearch] = useState("");

  const [mobileView, setMobileView] = useState<"document" | "panel">("document");
  const [sideTab, setSideTab] = useState<"summary" | "text">("summary");
  const [summaryStyle, setSummaryStyle] = useState<SummaryStyle>("executive");
  const [summary, setSummary] = useState<string | null>(null);
  const [summarySourceNote, setSummarySourceNote] = useState<string | null>(null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<"text" | "summary" | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activePdfRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const cleanupPdf = () => {
    if (renderTaskRef.current) {
      try {
        renderTaskRef.current.cancel();
      } catch {
        // Ignore cancel errors
      }
      renderTaskRef.current = null;
    }
    if (loadingTaskRef.current) {
      void loadingTaskRef.current.destroy();
      loadingTaskRef.current = null;
    }
    activePdfRef.current = null;
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
  };

  useEffect(() => {
    return () => cleanupPdf();
  }, []);

  const extractAllText = async (proxy: pdfjsLib.PDFDocumentProxy) => {
    setExtracting(true);
    const limit = Math.min(proxy.numPages, MAX_EXTRACTED_PAGES);
    const texts: string[] = [];
    try {
      for (let p = 1; p <= limit; p++) {
        if (activePdfRef.current !== proxy) return;
        const page = await proxy.getPage(p);
        const content = await page.getTextContent();
        const lines: string[] = [];
        let lastY: number | null = null;
        let currentLine = "";

        for (const item of content.items) {
          if (!("str" in item)) continue;
          const str = item.str;
          const transform = Array.isArray(item.transform) ? item.transform : [];
          const y = typeof transform[5] === "number" ? Math.round(transform[5]) : null;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 6) {
            if (currentLine.trim()) lines.push(currentLine.trim());
            currentLine = str;
          } else {
            currentLine += (currentLine && !currentLine.endsWith(" ") && !str.startsWith(" ") ? " " : "") + str;
          }
          if (y !== null) lastY = y;
        }
        if (currentLine.trim()) lines.push(currentLine.trim());
        texts.push(lines.join("\n"));
        setExtractedPagesCount(p);
      }
      if (activePdfRef.current === proxy) {
        setPageTexts(texts);
      }
    } catch {
      // Keep partial text if available
      if (activePdfRef.current === proxy && texts.length > 0) {
        setPageTexts(texts);
      }
    } finally {
      if (activePdfRef.current === proxy) {
        setExtracting(false);
      }
    }
  };

  const loadPdfFromBytes = async (bytes: ArrayBuffer, displayUrl?: string) => {
    cleanupPdf();
    setPdfError(null);
    setPageTexts([]);
    setExtractedPagesCount(0);
    setSummary(null);
    setSummaryError(null);

    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
    loadingTaskRef.current = loadingTask;
    const proxy = await loadingTask.promise;
    activePdfRef.current = proxy;
    setPdfDoc(proxy);
    setNumPages(proxy.numPages);
    setPageNum(1);
    setPageInput("1");
    if (displayUrl) setResolvedUrl(displayUrl);
    void extractAllText(proxy);
  };

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 20_000);
    const loadRemote = async () => {
      if (!isSafeHttpUrlClient(targetUrl)) {
        setPdfError("This entry does not contain a valid public PDF link. You can upload a local PDF to read and summarize it.");
        return;
      }
      setLoadingPdf(true);
      setPdfError(null);
      setLocalFileName(null);
      try {
        const res = await fetch(`/api/pdf/proxy?url=${encodeURIComponent(targetUrl)}`, {
          signal: controller.signal,
        });
        if (!res.ok) {
          let errMsg = "Unable to load PDF preview from this source.";
          try {
            const j = (await res.json()) as { error?: string };
            if (j.error) errMsg = j.error;
          } catch {
            // Keep default message
          }
          if (!cancelled) {
            setPdfError(errMsg);
          }
          return;
        }
        const resolved = res.headers.get("X-Resolved-Pdf-Url");
        const bytes = await res.arrayBuffer();
        if (cancelled) return;
        await loadPdfFromBytes(bytes, resolved && isSafeHttpUrlClient(resolved) ? resolved : targetUrl);
      } catch {
        if (!cancelled) {
          setPdfError(
            timedOut
              ? "PDF loading timed out. Open the original link or upload a local PDF copy."
              : "Network error while loading this PDF. Open the original link or upload a local PDF copy."
          );
        }
      } finally {
        clearTimeout(timer);
        if (!cancelled) setLoadingPdf(false);
      }
    };
    void loadRemote();
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetUrl]);

  // Render active page onto HiDPI canvas
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;

    const renderPage = async () => {
      setRenderLoading(true);
      try {
        if (renderTaskRef.current) {
          try {
            renderTaskRef.current.cancel();
          } catch {
            // Ignore
          }
          renderTaskRef.current = null;
        }
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled || !canvasRef.current) return;
        const viewport = page.getViewport({ scale: zoom });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const task = page.render({ canvasContext: ctx, canvas, viewport });
        renderTaskRef.current = task;
        await task.promise;
      } catch {
        // Ignore cancellation
      } finally {
        if (!cancelled) setRenderLoading(false);
      }
    };

    void renderPage();
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, pageNum, zoom]);

  const handleLocalFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      setPdfError("Please choose a valid .pdf file.");
      return;
    }
    if (file.size > MAX_LOCAL_PDF_BYTES) {
      setPdfError("Please choose a local PDF smaller than 20 MB.");
      return;
    }
    setLoadingPdf(true);
    setPdfError(null);
    setLocalFileName(file.name);
    setMobileView("document");
    try {
      const bytes = await file.arrayBuffer();
      const blobUrl = URL.createObjectURL(file);
      await loadPdfFromBytes(bytes, blobUrl);
      objectUrlRef.current = blobUrl;
    } catch {
      setPdfError("Could not read this PDF file. It may be corrupted or password-protected.");
    } finally {
      setLoadingPdf(false);
    }
  };

  const fullExtractedText = useMemo(() => {
    return pageTexts
      .map((txt, idx) => (txt.trim() ? `--- Page ${idx + 1} ---\n${txt}` : ""))
      .filter(Boolean)
      .join("\n\n");
  }, [pageTexts]);

  const displayedText = useMemo(() => {
    if (textScope === "page") {
      return pageTexts[pageNum - 1] ?? "";
    }
    return fullExtractedText;
  }, [textScope, pageTexts, pageNum, fullExtractedText]);

  const matchCount = useMemo(() => {
    const q = textSearch.trim();
    if (!q || !displayedText) return 0;
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = displayedText.match(new RegExp(escaped, "gi"));
    return m ? m.length : 0;
  }, [textSearch, displayedText]);

  const wordCount = useMemo(() => {
    const trimmed = displayedText.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [displayedText]);

  const copyToClipboard = async (value: string, key: "text" | "summary") => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000);
    } catch {
      // Ignore clipboard permission errors
    }
  };

  const downloadTextFile = () => {
    if (!displayedText.trim()) return;
    const blob = new Blob([displayedText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const safeTitle = doc.title.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 50) || "document";
    a.href = url;
    a.download = `${safeTitle}_extracted.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const runSummary = async (styleOverride?: SummaryStyle) => {
    const activeStyle = styleOverride ?? summaryStyle;
    const sourceText =
      fullExtractedText.trim().length >= 80
        ? fullExtractedText.trim()
        : (doc.description ?? "").trim();

    if (sourceText.length < 40) {
      setSummaryError("Extract text from a loaded PDF (or upload a local PDF) before generating a summary.");
      return;
    }

    setSummaryLoading(true);
    setSummaryError(null);
    setSummary(null);
    setSideTab("summary");
    setMobileView("panel");

    try {
      const usingFullPdf = fullExtractedText.trim().length >= 80;
      const res = await apiFetch<{ summary: string }>("/api/ai/summarize-document", {
        method: "POST",
        body: JSON.stringify({
          title: localFileName || doc.title,
          text: sourceText.slice(0, 28_000),
          authors: doc.authors?.slice(0, 10),
          year: doc.year,
          sourceUrl: !localFileName && isSafeHttpUrlClient(resolvedUrl) ? resolvedUrl : undefined,
          style: activeStyle,
          language,
        }),
      });
      setSummary(res.summary);
      setSummarySourceNote(
        usingFullPdf
          ? `Based on extracted text from ${extractedPagesCount || pageTexts.length} page${(extractedPagesCount || pageTexts.length) === 1 ? "" : "s"}${numPages > MAX_EXTRACTED_PAGES ? ` (first ${MAX_EXTRACTED_PAGES} of ${numPages})` : ""}.`
          : "Based on the published abstract/description (full PDF text was unavailable)."
      );
    } catch (err) {
      setSummaryError((err as Error).message || "Unable to generate AI summary right now.");
    } finally {
      setSummaryLoading(false);
    }
  };

  const goToPage = (next: number) => {
    if (!numPages) return;
    const clamped = Math.max(1, Math.min(numPages, next));
    setPageNum(clamped);
    setPageInput(String(clamped));
  };

  const safeExternalUrl = isSafeHttpUrlClient(resolvedUrl) && !localFileName ? resolvedUrl : doc.url;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-2 sm:p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`PDF Viewer: ${doc.title}`}
    >
      <div className="iq-card w-full max-w-[1400px] h-[94vh] rounded-3xl overflow-hidden flex flex-col">
        {/* Header Bar */}
        <div className="iq-assistant-header flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-3 text-white shrink-0">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/20">
              <FileText className="h-5 w-5 text-white" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-sm sm:text-base font-bold truncate">
                {localFileName ? `${localFileName}` : doc.title}
              </h2>
              <p className="text-[11px] text-white/85 truncate">
                {localFileName
                  ? "Local PDF (processed directly in your browser)"
                  : [doc.provider, doc.year, doc.authors?.slice(0, 3).join(", ")].filter(Boolean).join(" · ") || "Document Reader"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(e) => {
                void handleLocalFile(e.target.files?.[0]);
                e.currentTarget.value = "";
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-full bg-white/20 hover:bg-white/30 px-3 py-1.5 text-xs font-bold text-white transition-colors"
              title="Open a local PDF file"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Open Local PDF</span>
            </button>

            <button
              type="button"
              onClick={() =>
                user
                  ? onBookmark({
                      title: doc.title,
                      url: isSafeHttpUrlClient(doc.url) ? doc.url : targetUrl,
                      snippet: doc.description?.slice(0, 240),
                      category: doc.category,
                      sourceName: doc.provider,
                    })
                  : onRequireAuth()
              }
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 hover:bg-white/30 text-white"
              aria-label="Bookmark document"
              title="Bookmark document"
            >
              <Bookmark className="h-4 w-4" />
            </button>

            {isSafeHttpUrlClient(safeExternalUrl) && (
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 hover:bg-white/30 text-white"
                aria-label="Open original document"
                title="Open original document"
              >
                <ExternalLink className="h-4 w-4" />
              </a>
            )}

            <button
              type="button"
              onClick={onClose}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-white/25 hover:bg-white/35 text-white"
              aria-label="Close PDF viewer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Mobile View Toggle */}
        <div className="flex lg:hidden border-b border-blue-100 dark:border-white/10 bg-white/70 dark:bg-slate-900/70 p-1.5 gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setMobileView("document")}
            className={`flex-1 rounded-full py-1.5 text-xs font-bold ${
              mobileView === "document" ? "iq-ai-btn text-white" : "text-[#0c2b8f] dark:text-slate-200"
            }`}
          >
            Document View
          </button>
          <button
            type="button"
            onClick={() => setMobileView("panel")}
            className={`flex-1 rounded-full py-1.5 text-xs font-bold ${
              mobileView === "panel" ? "iq-ai-btn text-white" : "text-[#0c2b8f] dark:text-slate-200"
            }`}
          >
            AI Summary & Text
          </button>
        </div>

        {/* Split Workspace */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12">
          {/* LEFT: Interactive PDF Canvas Pane */}
          <div
            className={`lg:col-span-7 flex flex-col min-h-0 border-e border-blue-100 dark:border-white/10 bg-slate-100/80 dark:bg-slate-950/70 ${
              mobileView === "document" ? "flex" : "hidden lg:flex"
            }`}
          >
            {/* PDF Toolbar */}
            {pdfDoc && (
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-blue-100 dark:border-white/10 bg-white/85 dark:bg-slate-900/85 shrink-0">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={pageNum <= 1}
                    onClick={() => goToPage(pageNum - 1)}
                    aria-label="Previous page"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 hover:bg-blue-100 dark:bg-white/10 dark:hover:bg-white/20 text-[#0c2b8f] dark:text-white disabled:opacity-40"
                  >
                    <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
                  </button>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const n = Number(pageInput);
                      if (!Number.isNaN(n)) goToPage(n);
                    }}
                    className="flex items-center gap-1 text-xs font-bold text-[#0c1d52] dark:text-slate-100"
                  >
                    <input
                      type="number"
                      min={1}
                      max={numPages}
                      value={pageInput}
                      onChange={(e) => setPageInput(e.target.value)}
                      onBlur={() => {
                        const n = Number(pageInput);
                        if (!Number.isNaN(n)) goToPage(n);
                        else setPageInput(String(pageNum));
                      }}
                      aria-label="Page number"
                      className="w-12 rounded-lg border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-800 px-2 py-1 text-center text-xs tabular-nums focus:outline-none focus:border-blue-500"
                    />
                    <span className="text-slate-500 dark:text-slate-400 tabular-nums">/ {numPages}</span>
                  </form>
                  <button
                    type="button"
                    disabled={pageNum >= numPages}
                    onClick={() => goToPage(pageNum + 1)}
                    aria-label="Next page"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 hover:bg-blue-100 dark:bg-white/10 dark:hover:bg-white/20 text-[#0c2b8f] dark:text-white disabled:opacity-40"
                  >
                    <ChevronRight className="h-4 w-4 rtl:rotate-180" />
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.max(0.6, Math.round((z - 0.15) * 100) / 100))}
                    aria-label="Zoom out"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 hover:bg-blue-100 dark:bg-white/10 dark:hover:bg-white/20 text-[#0c2b8f] dark:text-white"
                  >
                    <ZoomOut className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom(1.15)}
                    className="rounded-full bg-blue-50 dark:bg-white/10 px-2.5 py-1 text-xs font-bold text-[#0c2b8f] dark:text-slate-100 tabular-nums"
                    title="Reset zoom"
                  >
                    {Math.round(zoom * 100)}%
                  </button>
                  <button
                    type="button"
                    onClick={() => setZoom((z) => Math.min(2.4, Math.round((z + 0.15) * 100) / 100))}
                    aria-label="Zoom in"
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 hover:bg-blue-100 dark:bg-white/10 dark:hover:bg-white/20 text-[#0c2b8f] dark:text-white"
                  >
                    <ZoomIn className="h-4 w-4" />
                  </button>
                  {isSafeHttpUrlClient(resolvedUrl) && !localFileName && (
                    <a
                      href={resolvedUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      download
                      aria-label="Download PDF"
                      title="Open / Download PDF"
                      className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-50 hover:bg-blue-100 dark:bg-white/10 dark:hover:bg-white/20 text-[#0c2b8f] dark:text-white"
                    >
                      <Download className="h-4 w-4" />
                    </a>
                  )}
                </div>
              </div>
            )}

            {/* Canvas Viewport */}
            <div className="flex-1 overflow-auto p-4 sm:p-6 flex items-start justify-center relative">
              {loadingPdf && (
                <div className="my-auto flex flex-col items-center gap-3 text-center max-w-sm">
                  <Loader2 className="h-8 w-8 animate-spin text-blue-600 dark:text-cyan-400" />
                  <p className="text-sm font-bold text-[#0c2b8f] dark:text-white">Loading document...</p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Fetching and verifying PDF for in-browser reading and text extraction.
                  </p>
                </div>
              )}

              {!loadingPdf && pdfError && (
                <div className="my-auto max-w-md iq-card rounded-2xl p-6 text-center space-y-4">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-100 dark:bg-amber-500/20 text-amber-600 dark:text-amber-300">
                    <AlertCircle className="h-6 w-6" />
                  </div>
                  <div className="space-y-1.5">
                    <h3 className="font-display text-base font-bold text-[#0c1d52] dark:text-white">
                      Direct PDF Preview Unavailable
                    </h3>
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{pdfError}</p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="iq-ai-btn rounded-full px-4 py-2 text-xs font-bold text-white flex items-center gap-1.5"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      <span>Upload Local PDF</span>
                    </button>
                    {isSafeHttpUrlClient(doc.url) && (
                      <a
                        href={doc.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="iq-signin-btn rounded-full px-4 py-2 text-xs font-bold text-white flex items-center gap-1.5"
                      >
                        <span>Open Original</span>
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                  {doc.description && doc.description.trim().length >= 40 && (
                    <button
                      type="button"
                      onClick={() => void runSummary()}
                      className="text-xs font-bold text-violet-700 dark:text-violet-300 hover:underline inline-flex items-center gap-1"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>Summarize published abstract instead</span>
                    </button>
                  )}
                </div>
              )}

              {!loadingPdf && !pdfError && pdfDoc && (
                <div className="relative shadow-2xl rounded-lg overflow-hidden bg-white">
                  {renderLoading && (
                    <div className="absolute inset-0 bg-white/60 flex items-center justify-center z-10">
                      <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
                    </div>
                  )}
                  <canvas ref={canvasRef} className="block max-w-full" />
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: AI Summary & Extracted Text Side Panel */}
          <div
            className={`lg:col-span-5 flex flex-col min-h-0 bg-white/75 dark:bg-[#0b1433]/85 ${
              mobileView === "panel" ? "flex" : "hidden lg:flex"
            }`}
          >
            {/* Panel Tabs */}
            <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-blue-100 dark:border-white/10 shrink-0">
              <div className="flex items-center gap-1 rounded-full bg-blue-100/80 dark:bg-white/10 p-1">
                <button
                  type="button"
                  onClick={() => setSideTab("summary")}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition-all ${
                    sideTab === "summary"
                      ? "iq-ai-btn text-white shadow-sm"
                      : "text-[#0c2b8f] dark:text-slate-200"
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>AI Summary</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSideTab("text")}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold transition-all ${
                    sideTab === "text"
                      ? "iq-ai-btn text-white shadow-sm"
                      : "text-[#0c2b8f] dark:text-slate-200"
                  }`}
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>Extracted Text</span>
                </button>
              </div>

              {extracting && (
                <span className="flex items-center gap-1 text-[11px] font-semibold text-blue-700 dark:text-cyan-300 tabular-nums shrink-0">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>Extracting p.{extractedPagesCount}</span>
                </span>
              )}
            </div>

            {/* AI SUMMARY TAB */}
            {sideTab === "summary" && (
              <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4">
                <div className="space-y-2">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Summary Style
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {SUMMARY_STYLES.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => {
                          setSummaryStyle(s.id);
                          if (summary && !summaryLoading) {
                            void runSummary(s.id);
                          }
                        }}
                        className={`rounded-full px-3 py-1.5 text-xs font-bold transition-all ${
                          summaryStyle === s.id
                            ? "iq-signin-btn text-white shadow-sm"
                            : "iq-tile text-[#0c2b8f] dark:text-slate-200"
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={summaryLoading || extracting}
                  onClick={() => void runSummary()}
                  className="iq-ai-btn flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-bold text-white disabled:opacity-60"
                >
                  {summaryLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Generating AI Summary...</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4" />
                      <span>
                        {fullExtractedText.trim().length >= 80
                          ? "Summarize Extracted PDF Text"
                          : "Summarize Abstract / Overview"}
                      </span>
                    </>
                  )}
                </button>

                {summaryError && (
                  <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50/95 dark:bg-rose-950/50 p-4 text-xs font-medium text-rose-700 dark:text-rose-200 leading-relaxed">
                    {summaryError}
                  </div>
                )}

                {summary && (
                  <div className="iq-tile rounded-2xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2 border-b border-blue-200/70 dark:border-white/10 pb-2">
                      <span className="text-[11px] font-bold text-[#0e329f] dark:text-cyan-300">
                        {summarySourceNote || "Document Summary"}
                      </span>
                      <button
                        type="button"
                        onClick={() => void copyToClipboard(summary, "summary")}
                        className="flex items-center gap-1 rounded-full bg-white/80 dark:bg-white/10 px-2.5 py-1 text-[11px] font-bold text-[#0c2b8f] dark:text-slate-100 hover:bg-white"
                      >
                        {copiedKey === "summary" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedKey === "summary" ? "Copied" : "Copy"}</span>
                      </button>
                    </div>
                    <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{summary}</ReactMarkdown>
                    </div>
                  </div>
                )}

                {!summary && !summaryLoading && !summaryError && (
                  <div className="iq-tile rounded-2xl p-4 space-y-2 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    <p className="font-bold text-[#0c2b8f] dark:text-white">How it works</p>
                    <p>
                      Iqraful extracts text directly from the PDF in your browser
                      {numPages > 0 ? ` (${Math.min(numPages, MAX_EXTRACTED_PAGES)} of ${numPages} pages queued)` : ""}, then synthesizes a grounded summary strictly from that text in your selected language.
                    </p>
                    {extractedPagesCount > 0 && (
                      <p className="font-semibold text-emerald-700 dark:text-emerald-300 tabular-nums">
                        Ready: {extractedPagesCount} page{extractedPagesCount === 1 ? "" : "s"} extracted ({fullExtractedText.trim().split(/\s+/).length.toLocaleString()} words).
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* EXTRACTED TEXT TAB */}
            {sideTab === "text" && (
              <div className="flex-1 flex flex-col min-h-0">
                <div className="p-3.5 border-b border-blue-100 dark:border-white/10 space-y-2.5 shrink-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 rounded-full bg-blue-50 dark:bg-white/10 p-0.5 text-[11px] font-bold">
                      <button
                        type="button"
                        onClick={() => setTextScope("all")}
                        className={`rounded-full px-2.5 py-1 ${
                          textScope === "all" ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm" : "text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        All ({pageTexts.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setTextScope("page")}
                        className={`rounded-full px-2.5 py-1 ${
                          textScope === "page" ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm" : "text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        Page {pageNum}
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!displayedText.trim()}
                        onClick={() => void copyToClipboard(displayedText, "text")}
                        className="iq-tile flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold text-[#0c2b8f] dark:text-slate-100 disabled:opacity-40"
                      >
                        {copiedKey === "text" ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                        <span>{copiedKey === "text" ? "Copied" : "Copy"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!displayedText.trim()}
                        onClick={downloadTextFile}
                        className="iq-tile flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold text-[#0c2b8f] dark:text-slate-100 disabled:opacity-40"
                      >
                        <Download className="h-3 w-3" />
                        <span>.txt</span>
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-3 py-1.5">
                    <Search className="h-3.5 w-3.5 text-blue-600 dark:text-cyan-400 shrink-0" />
                    <input
                      type="text"
                      value={textSearch}
                      onChange={(e) => setTextSearch(e.target.value)}
                      placeholder="Find in extracted text..."
                      aria-label="Search extracted text"
                      className="flex-1 min-w-0 bg-transparent text-xs text-[#0c1d52] dark:text-white focus:outline-none"
                    />
                    {textSearch.trim() && (
                      <span className="text-[11px] font-bold text-blue-700 dark:text-cyan-300 tabular-nums shrink-0">
                        {matchCount} match{matchCount === 1 ? "" : "es"}
                      </span>
                    )}
                  </div>

                  <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {wordCount.toLocaleString()} words · {displayedText.length.toLocaleString()} characters
                    {numPages > MAX_EXTRACTED_PAGES ? ` · Extracted first ${MAX_EXTRACTED_PAGES} of ${numPages} pages` : ""}
                  </p>
                </div>

                <div className="flex-1 overflow-y-auto p-4">
                  {extracting && pageTexts.length === 0 ? (
                    <div className="flex items-center gap-2 text-xs text-[#0c2b8f] dark:text-slate-200 py-8 justify-center">
                      <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
                      <span>Extracting readable text...</span>
                    </div>
                  ) : displayedText.trim() ? (
                    <pre className="whitespace-pre-wrap break-words font-sans text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                      {renderHighlightedText(displayedText, textSearch)}
                    </pre>
                  ) : (
                    <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-8">
                      No selectable text was found in this view. Scanned image-only PDFs may require OCR or opening the original page.
                    </p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
